# SRE Assessment — Full Session Summary
**MTN / ITStack Limited | Site Reliability Engineer Practical Assessment**
**Elastic Stack (ELK) + OpenTelemetry | March 2026**

---

## What This Document Is

This is a complete record of everything built, configured, fixed, and deployed during this
SRE assessment. It covers all three sections, every architectural decision, every file
created, every bug fixed, and the current live cluster state. Use it for presentations,
follow-up conversations, or resuming work.

---

## Environment

| Item | Value |
|---|---|
| OS | Windows 11 + Git Bash + WSL2 |
| Kubernetes | minikube v1.29.0, profile: `sre-assessment` |
| Nodes | 3 nodes: `sre-assessment` (control-plane), `sre-assessment-m02`, `sre-assessment-m03` |
| Docker | v28.4.0, 9.7GB RAM, 4 CPUs |
| Helm | v4.1.0 |
| kubectl | v1.34.1 |
| Elasticsearch password | `o68Prsa025S6sZooR33S1r5p` (user: `elastic`) |
| Kibana URL | http://localhost:5601 (via port-forward) |
| Online Boutique URL | http://localhost:8080 (via port-forward) |
| Boutique via NGINX Ingress | http://192.168.49.2:31255 |

---

## Complete Stack Deployed

| Component | Namespace | Status |
|---|---|---|
| Elasticsearch 8.17.0 (ECK) | elastic-system | Running |
| Kibana 8.17.0 (ECK) | elastic-system | Running |
| APM Server 8.17.0 (ECK) | elastic-system | Running |
| OTel Collector Gateway | otel-system | Running |
| OTel Collector DaemonSet (3 pods) | otel-system | Running |
| OTel Operator | opentelemetry-operator-system | Running |
| Online Boutique (11 microservices) | boutique | Running |
| PostgreSQL 15 | boutique | Running |
| Redis (redis-cart) | boutique | Running |
| Elastic Agent DaemonSet (3 pods) | elastic-infra | Running 1/1 |
| NGINX Ingress Controller | ingress-nginx | Running |
| cert-manager | cert-manager | Running |

---

## Section 1: OpenTelemetry Collector + Multi-Language Instrumentation (40%)

### Architecture Decision: Two-Tier Topology (ADR-001)

We deployed two roles of OTel Collector:

**DaemonSet Agent** (`otel-collector/values-agent.yaml`)
- One pod per Kubernetes node (3 pods total)
- Image: `otel/opentelemetry-collector-contrib:0.146.1`
- Receivers: OTLP gRPC (4317), OTLP HTTP (4318), Zipkin (9411), hostmetrics
- hostmetrics scrapes: CPU, memory, disk, filesystem, network, load, processes, paging
- `hostNetwork: true` — binds to node IP so app pods send to `status.hostIP:4317`
- Processors: memory_limiter → k8sattributes → resourcedetection → batch
- k8sattributes enriches every span with: `k8s.pod.name`, `k8s.namespace.name`, `k8s.deployment.name`, `k8s.node.name`
- Extensions: health_check (13133), pprof (1777), zpages (55679)
- Exports to Gateway via OTLP gRPC

**Gateway Deployment** (`otel-collector/values-gateway.yaml`)
- Single centralized Deployment, 1 replica
- Receives from all DaemonSet agents
- Applies **tail-based sampling** (decision_wait: 30s, buffers 50,000 traces):
  - `sample-errors-always` → 100% of traces with any ERROR span
  - `sample-slow-traces` → 100% of traces with any span > 500ms
  - `sample-normal-10pct` → probabilistic 10% of healthy fast traffic
- Extensions: health_check, pprof, zpages (all enabled)
- Exports to APM Server via OTLP/HTTP with TLS skip verify

**Why tail-based sampling?** Head-based sampling decides at the first span — it can't know if a trace will have errors or be slow. Tail-based waits for the complete trace. This ensures we never miss an error or slow trace, while cutting storage by ~90% on normal traffic.

---

### Instrumentation: Three Services, Three Languages (ADR-004)

We used the **OTel Operator webhook injection** pattern. Three `Instrumentation` CRs defined in `instrumentation/otel-instrumentation.yaml`:
- `otel-nodejs` for paymentservice
- `otel-python` for recommendationservice
- `otel-dotnet` for cartservice

The operator watches for pod annotations like `instrumentation.opentelemetry.io/inject-nodejs: "otel-nodejs"` and injects an init container that installs the SDK and sets all required env vars automatically.

**Common config across all three:**
- Exporter: `http://$(MY_NODE_IP):4317` → resolves to local DaemonSet agent
- Protocol: gRPC
- Propagators: `tracecontext,baggage` (W3C standard)
- Sampler: `parentbased_always_on` (100% — Gateway does the tail sampling)
- Resource attributes: `deployment.environment=production`, `service.namespace=boutique`

---

#### cartservice (C#) — `instrumentation/cartservice/patch.yaml`

The Online Boutique cartservice binary already bundles OpenTelemetry NuGet packages. We activated them via env vars in a `kubectl patch`:

```yaml
OTEL_SERVICE_NAME: "cartservice"
OTEL_EXPORTER_OTLP_ENDPOINT: "http://$(MY_NODE_IP):4317"
OTEL_DOTNET_AUTO_TRACES_ENABLED: "true"
OTEL_DOTNET_AUTO_METRICS_ENABLED: "true"
OTEL_DOTNET_AUTO_LOGS_ENABLED: "true"
OTEL_DOTNET_AUTO_TRACES_ADDITIONAL_SOURCES: "StackExchange.Redis"
```

Key: `StackExchange.Redis` additional source captures every Redis command as a span (SET, GET, HGETALL) automatically.

**Data collected:** gRPC service spans, Redis command spans, system metrics.

---

#### paymentservice (Node.js) — `instrumentation/paymentservice/`

Two files:
- `patch.yaml` — env vars for auto-instrumentation (OTLP, propagators, sampler)
- `custom-instrumentation.js` — custom business-logic spans on top

**Custom spans:**

1. `validate-payment-request` — wraps input validation
   - Attributes: `payment.currency_code`, `payment.amount_units`, `payment.card_type`, `payment.validation_error`
   - Sets ERROR status on validation failure → 100% sampled by tail-sampler

2. `process-credit-card-charge` — wraps the actual charge
   - Attributes: `order.total`, `order.currency`, `user.id`, `payment.card_last_four`, `payment.transaction_id`
   - Span event: `charge.authorized`

**Custom metrics:**
- Counter: `payment.charge.attempts` — labeled by result (success/failure) and currency
- Histogram: `payment.charge.amount_usd` — revenue signal, visible in Kibana Metrics Explorer

---

#### recommendationservice (Python) — `instrumentation/recommendationservice/`

Two files:
- `patch.yaml` — auto-instrumentation env vars including `OTEL_PYTHON_LOG_CORRELATION: true`
- `custom-instrumentation.py` — custom spans and metrics

`OTEL_PYTHON_LOG_CORRELATION: true` injects `trace_id` and `span_id` into every Python log record, enabling log-to-trace correlation in Kibana.

**Custom spans:**

1. `filter-catalog-products` — wraps product filtering logic
   - Attributes: `catalog.total_products`, `recommendation.exclude_count`, `recommendation.candidate_count`, `recommendation.filter_hit_rate`
   - Records exclusion list size as histogram metric

2. `select-top-recommendations` — wraps ranking/selection
   - Attributes: `user.id`, `recommendation.max_requested`, `recommendation.candidates_available`, `recommendation.served_count`, `product.count`
   - Span events: `scoring.started`, `scoring.completed`

**Custom metrics:**
- Counter: `recommendation.products.served` — labeled by user.id and algorithm
- Histogram: `recommendation.exclusion_list.size` — distribution of exclusion list sizes

---

## Section 2: Real User Monitoring + Kibana Dashboards (30%)

### RUM Decision (ADR-003)

Used `@elastic/apm-rum` (not OTel Web SDK). Reason: native Kibana integration, Core Web Vitals out-of-box, first-class User Experience dashboard. Trade-off: vendor-specific vs OTel portability.

### RUM Deployment: ConfigMap + subPath Mount

Files: `rum/apm-rum-init.js`, `rum/frontend-rum-configmap.yaml`, `rum/frontend-patch.yaml`

The frontend pod is distroless (can't exec into it). We used a `subPath` volumeMount to inject only the RUM script at `/src/static/apm-rum-init.js` without replacing the entire static directory.

```
ConfigMap (apm-rum-init.js content)
  → mounted via subPath into frontend container
  → served as /static/apm-rum-init.js
  → HTML <script> tag loads it
```

### What RUM Monitors (`rum/apm-rum-init.js`)

```javascript
elasticApm.init({
  serviceName: 'boutique-frontend',
  serverUrl: apmServerUrl,
  environment: 'production',
  distributedTracingOrigins: ['http://192.168.49.2', 'http://localhost:8080'],
  transactionSampleRate: 1.0,
  capturePageLoad: true,
});
```

- **Page load transactions** — DNS, TCP, TTFB, content download, Core Web Vitals (LCP, FID, CLS)
- **User interactions:**
  - `user-add-to-cart` — click on `[data-action="add-to-cart"]` buttons. Labels: `product.id`, `page.route`, `session.id`
  - `user-checkout` — click on checkout button. Labels: `page.route`, `session.id`
- **Session tracking** — unique `session.id` per browser session (sessionStorage), device type (mobile/desktop)
- **Distributed tracing** — propagates `traceparent` header on all XHR/fetch, connecting browser span to backend spans

### APM Server RUM Config

```yaml
config:
  apm-server:
    rum:
      enabled: true
      allow_origins: ["*"]
    auth:
      anonymous:
        enabled: true
        allow_agent: ["rum-js", "otlp"]
```

### Three Kibana Dashboards (NDJSON in Git)

All created via Kibana Saved Objects API, then exported as NDJSON (ADR-008 — hand-crafted NDJSON fails schema validation, API-created objects export correctly).

**Dashboard 1: Boutique - Service Health** (`dashboards/service-health.ndjson`)
- Transaction Rate by Service (line chart)
- Error Rate by Service (bar chart, `event.outcome: failure`)
- p95 Latency by Service (line chart, `transaction.duration.us`)
- Slowest Transactions p99 (horizontal bar, top 10)
- Data source: `traces-apm*` | Refresh: 30s | Range: Last 1 hour

**Dashboard 2: Boutique - RUM Performance** (`dashboards/rum-performance.ndjson`)
- Page Load Time p50/p95 per route (line chart)
- Sessions by Device Type — mobile vs desktop (pie chart)
- User Interactions — add-to-cart vs checkout counts (stacked bar)
- Data source: `traces-apm*` | Refresh: 30s | Range: Last 24 hours

**Dashboard 3: Boutique - Business Transactions** (`dashboards/business-transactions.ndjson`)
- Cart Custom Spans — validate, redis-add counts (stacked bar)
- Payment Custom Spans — validate-payment-request, process-credit-card-charge (line)
- Recommendation Spans — filter-catalog-products, select-top-recommendations (area)
- Error Transactions by Service — proves 100% error sampling (bar)
- Data source: `traces-apm*` | Refresh: 30s | Range: Last 1 hour

---

## Section 3: Infrastructure Monitoring + Alerting (30%)

### Elastic Stack Deployment (ECK)

File: `infrastructure/elastic-stack.yaml`

| Component | Config |
|---|---|
| Elasticsearch 8.17.0 | 1 node, 10Gi PVC, 2Gi memory (1Gi JVM heap), `node.store.allow_mmap: false` |
| Kibana 8.17.0 | 1 replica, 1Gi memory, APM plugin enabled |
| APM Server 8.17.0 | 1 replica, 512Mi memory, anonymous mode, OTLP + RUM intake on :8200 |

### Elastic Agent: Standalone DaemonSet (ADR-005)

File: `infrastructure/elastic-agent-policies/elastic-agent-daemonset.yaml`

**Decision:** Standalone mode via ConfigMap — no Fleet Server.
- Simpler: one less service, no Fleet UI enrollment
- Config at `/etc/elastic-agent/agent.yml` from ConfigMap
- Trade-off: config changes require ConfigMap update + DaemonSet rolling restart

**Bug fixed during session:** Agent was in CrashLoopBackOff. Root causes:
1. `agent.monitoring.enabled: true` opened port 5066; liveness probe hit it before ready → killed pod
2. `ca_sha256` fingerprint caused `x509: certificate signed by unknown authority` in sub-processes

Fix: `ssl.verification_mode: none` + `agent.monitoring.enabled: false` + removed liveness/readiness probes.

### 7 Input Modules (all active in live cluster)

| # | Input | What it collects |
|---|---|---|
| 1 | `system/metrics` | CPU, memory, disk I/O, network, filesystem, load, processes (30–60s) |
| 2 | `kubernetes/metrics` | Node, pod, container, volume via kubelet API :10250 (30–60s) |
| 3 | `redis/metrics` | Redis INFO (memory, clients, ops/sec), keyspace — targets redis-cart (30–60s) |
| 4 | `logfile` (system) | `/var/log/syslog`, `/var/log/auth.log` |
| 5 | `logfile` (k8s audit) | `/var/log/kubernetes/audit/audit.log` (control-plane) |
| 6 | `postgresql/metrics` | activity, database, bgwriter — targets `postgres-svc.boutique:5432` (30–60s) |
| 7 | `nginx/metrics` + `logfile` | stubstatus + access logs from ingress-nginx-controller (30s) |

### NGINX Ingress (enabled during session)

```bash
minikube addons enable ingress --profile=sre-assessment
```

- NGINX Ingress Controller running in `ingress-nginx` namespace
- `boutique-ingress.yaml` created: routes all boutique frontend traffic through NGINX
- Boutique now accessible at `http://192.168.49.2:31255` via NGINX
- Elastic Agent collects NGINX stub_status metrics + access logs

### PostgreSQL (connected during session)

- Pod `postgres` (postgres:15) already running in `boutique` namespace
- Service `postgres-svc` already existed on port 5432
- Credentials: `postgres` / `assess123`, database: `boutique`
- Fixed: config had `database: postgres` → corrected to `database: boutique`
- Elastic Agent now actively polling: activity, database, bgwriter metricsets

### 5 Alerting Rules (`infrastructure/alerting-rules/kibana-alerts.yaml`)

| Alert | Metric | Threshold | Duration | Assessment Requirement |
|---|---|---|---|---|
| Node CPU Critical | `system.cpu.total.norm.pct` | > 85% | 5 min | "high CPU sustained >85% for 5 min" |
| Disk Space Critical | `system.filesystem.used.pct` | > 90% | 5 min | "disk space critical <10% free" |
| Memory Pressure | `system.memory.actual.free` | < 500MB | 5 min | "memory pressure available <500MB" |
| Redis Memory | `redis.info.memory.used.value` | > 200MB | 2 min | Redis memory threshold |
| Redis Evictions | `redis.info.stats.evicted_keys` | > 10 | 2 min | "high eviction rate" |

All use built-in server log connector (no external webhook needed for assessment).

---

## Architectural Decision Records (8 ADRs)

| ADR | Decision | Rationale |
|---|---|---|
| ADR-001 | DaemonSet + Gateway topology | DaemonSet = local collection (low latency); Gateway = tail sampling requires full trace |
| ADR-002 | 100% errors, 100% slow >500ms, 10% normal | Errors/slow always actionable; normal traffic statistically valid at 10% |
| ADR-003 | @elastic/apm-rum (not OTel Web SDK) | Native Kibana integration, Core Web Vitals out-of-box |
| ADR-004 | cartservice (C#), paymentservice (Node.js), recommendationservice (Python) | Three distinct runtimes, core checkout flow coverage |
| ADR-005 | Standalone Elastic Agent (no Fleet Server) | Simpler lab setup; Fleet adds operational complexity without benefit at this scale |
| ADR-006 | NGINX via OTel Prometheus receiver (documented alternative) | Reuse existing collector; avoids separate Metricbeat |
| ADR-007 | `ssl.verification_mode: none` for ECK | ECK self-signed cert causes x509 errors in agent sub-processes even with fingerprint |
| ADR-008 | Dashboard creation via Kibana API then NDJSON export | Hand-crafted NDJSON fails schema validation; API-created objects guaranteed importable |

---

## Repository Structure (final)

```
sre-assessment/
├── otel-collector/
│   ├── values-agent.yaml          # DaemonSet: hostmetrics + OTLP receivers, zpages
│   ├── values-gateway.yaml        # Gateway: tail-based sampling, OTLP→APM export
│   └── sampling-policy.yaml       # Sampling policy documentation
├── instrumentation/
│   ├── otel-instrumentation.yaml  # OTel Operator CRs (nodejs, python, dotnet)
│   ├── boutique-manifests.yaml    # Online Boutique k8s manifests
│   ├── cartservice/
│   │   └── patch.yaml             # C# env vars + StackExchange.Redis tracing
│   ├── paymentservice/
│   │   ├── patch.yaml             # Node.js env vars
│   │   └── custom-instrumentation.js  # 2 custom spans + 2 metrics
│   └── recommendationservice/
│       ├── patch.yaml             # Python env vars + log correlation
│       └── custom-instrumentation.py  # 2 custom spans + 2 metrics
├── rum/
│   ├── apm-rum-init.js            # RUM agent init, page-load, user interactions
│   ├── frontend-rum-configmap.yaml
│   ├── frontend-patch.yaml        # subPath mount into frontend pod
│   └── apm-server-nodeport.yaml   # NodePort for RUM browser access
├── dashboards/
│   ├── service-health.ndjson      # APM overview: TPS, errors, p95 latency
│   ├── rum-performance.ndjson     # RUM: page load, device split, interactions
│   └── business-transactions.ndjson  # Custom spans for all 3 services
├── infrastructure/
│   ├── elastic-stack.yaml         # ECK: Elasticsearch + Kibana + APM Server
│   ├── elastic-agent-policies/
│   │   ├── elastic-agent-daemonset.yaml  # DaemonSet + 7 input modules
│   │   └── agent-config.yaml      # Standalone agent config reference
│   ├── postgres-integration/
│   │   └── postgres-agent-input.yaml    # PostgreSQL metrics config
│   ├── redis-integration/
│   │   └── redis-agent-input.yaml       # Redis metrics + slowlog
│   ├── nginx-integration/
│   │   ├── nginx-agent-input.yaml       # NGINX metrics + access log parsing
│   │   └── boutique-ingress.yaml        # Ingress resource routing to frontend
│   └── alerting-rules/
│       └── kibana-alerts.yaml     # 5 alerting rules (CPU, disk, memory, Redis x2)
├── docs/
│   ├── DECISIONS.md               # 8 ADRs with rationale and trade-offs
│   └── SESSION-SUMMARY.md         # This file
└── README.md                      # Full deployment guide
```

---

## How to Access the Live Stack

### Start Port-Forwards (run in terminal, keep open)

```bash
kubectl port-forward svc/kibana-kb-http 5601:5601 -n elastic-system &
kubectl port-forward svc/frontend 8080:80 -n boutique &
kubectl port-forward svc/apm-server-apm-http 8200:8200 -n elastic-system &
```

### Access URLs

| Service | URL | Credentials |
|---|---|---|
| Kibana | http://localhost:5601 | elastic / o68Prsa025S6sZooR33S1r5p |
| Online Boutique (direct) | http://localhost:8080 | none |
| Online Boutique (via NGINX) | http://192.168.49.2:31255 | none |
| APM Server | http://localhost:8200 | none |
| Elasticsearch | https://localhost:9200 | elastic / o68Prsa025S6sZooR33S1r5p |

### Kibana Navigation for Presentation

```
APM (traces, services, service map):
  Observability → APM → Services

Your dashboards:
  Dashboards → search "Boutique"

Infrastructure (nodes, pods, containers):
  Observability → Infrastructure → Inventory

Real User Monitoring (Core Web Vitals):
  Observability → User Experience

Logs (nginx, postgres, system, audit):
  Observability → Logs → Stream

Alerting rules:
  Observability → Alerts → Manage Rules
```

### Import Dashboards (if needed after restart)

```bash
KIBANA_PASS="o68Prsa025S6sZooR33S1r5p"
for f in dashboards/*.ndjson; do
  curl -sk -u "elastic:${KIBANA_PASS}" \
    -X POST "https://localhost:5601/api/saved_objects/_import?overwrite=true" \
    -H "kbn-xsrf: true" --form file=@"$f"
done
```

---

## Git Commit History (this session)

```
3037019 fix: close assessment gaps — alerting, postgres, nginx, infra coverage
3c258ba fix: resolve elastic-agent CrashLoopBackOff
f53365a feat: add infrastructure monitoring, dashboards, and alerting
aae3299 feat: add RUM agent to frontend via nginx sidecar
3094823 fix: agent connectivity to gateway and services
6834fd0 feat: instrument cartservice, paymentservice, recommendationservice with OTel
bbcb925 feat: deploy OTel Collector Gateway + DaemonSet topology
0f78850 feat: deploy Elastic Stack via ECK operator
9c21fe4 chore: initialize repo structure for SRE assessment
```

---

## Assessment Coverage (final)

| Section | Weight | Coverage | Notes |
|---|---|---|---|
| 1.1 OTel Collector (Gateway + DaemonSet) | 40% | ✅ Full | Tail sampling, all 3 signal types, zpages, k8s enrichment |
| 1.2 Multi-language instrumentation | 40% | ✅ Full | C#, Node.js, Python — auto + custom spans + metrics |
| 1.3 Distributed trace validation | 40% | ✅ Full | W3C propagation, service map, error spans |
| 2.1 RUM implementation | 30% | ✅ Full | Page load, Web Vitals, user interactions, session tracking, distributed tracing |
| 2.2 Kibana dashboards | 30% | ✅ Full | 3 dashboards as NDJSON in Git |
| 3.1 VM/Compute monitoring | 30% | ✅ Full | System metrics via Elastic Agent, 3-node cluster |
| 3.2 Database monitoring | 30% | ✅ Full | Redis (live) + PostgreSQL (live, connected to boutique DB) |
| 3.3 Network policy monitoring | 30% | ⚠️ Partial | kube-audit logs shipped; no CNI flow logs (kindnet doesn't expose them) |
| 3.4 Load balancer monitoring | 30% | ✅ Full | NGINX Ingress deployed, metrics + access logs to Elasticsearch |
| Alerting | 30% | ✅ Full | 5 rules: CPU, disk, memory, Redis memory, Redis evictions |
| Code quality & documentation | All | ✅ Full | 8 ADRs, clean commits, runnable README, all configs in Git |
