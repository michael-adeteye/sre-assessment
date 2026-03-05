# SRE Assessment — MTN / ITStack Limited

Production-grade observability on a 3-node minikube Kubernetes cluster using OpenTelemetry + Elastic Stack.

## Stack

| Component | Technology | Version |
|-----------|-----------|---------|
| Application | Google Online Boutique (11 microservices) | v0.10.4 |
| Observability backend | Elasticsearch + Kibana + APM Server (ECK) | 8.17.0 |
| Trace collection | OpenTelemetry Collector (Gateway + DaemonSet) | 0.96.0 |
| Auto-instrumentation | OTel Operator + Instrumentation CRD | latest |
| RUM | @elastic/apm-rum | 5.16.0 |
| Infrastructure monitoring | Elastic Agent standalone DaemonSet | 8.17.0 |
| Ingress | NGINX Ingress Controller (minikube addon) | — |

## Cluster

- minikube 3-node cluster, profile: `sre-assessment`
- Nodes: `sre-assessment` (control-plane), `sre-assessment-m02`, `sre-assessment-m03`
- Namespaces: `boutique`, `elastic-infra`, `otel-system`, `ingress-nginx`

---

## Assessment Coverage

| Section | Weight | Coverage |
|---------|--------|----------|
| Section 1 — Distributed Tracing | 40% | OTel Collector two-tier topology, tail-based sampling, custom spans + metrics in C#/Node.js/Python |
| Section 2 — Real User Monitoring | 30% | Elastic RUM agent injected via ConfigMap subPath, 3 Kibana dashboards exported as NDJSON |
| Section 3 — Infrastructure Monitoring | 30% | Elastic Agent DaemonSet: system, Redis, PostgreSQL, NGINX metrics + 8 Kibana alert rules |

---

## Repository Structure

```
sre-assessment/
├── otel-collector/
│   ├── values-agent.yaml            # DaemonSet OTel Collector — hostmetrics + OTLP receiver
│   ├── values-gateway.yaml          # Gateway OTel Collector — tail sampling + Elastic export
│   └── sampling-policy.yaml         # 100% errors/slow (>500ms), 10% normal traces
├── instrumentation/
│   ├── frontend/                    # RUM script injection (ConfigMap + deployment patch)
│   ├── cartservice/                 # C# OTel SDK — custom spans + metrics
│   ├── paymentservice/              # Node.js OTel SDK — custom spans + metrics
│   └── recommendationservice/       # Python OTel SDK — custom spans + metrics
├── rum/
│   ├── apm-rum-init.js              # Elastic APM RUM browser agent init script
│   ├── frontend-rum-configmap.yaml  # ConfigMap serving the RUM script
│   ├── frontend-patch.yaml          # SubPath mount into distroless frontend container
│   └── apm-server-nodeport.yaml     # NodePort to expose APM Server for RUM
├── dashboards/
│   ├── service-health.ndjson        # APM: TPS, error rate, p95 latency per service
│   ├── rum-performance.ndjson       # RUM: page load, Core Web Vitals, device split
│   └── business-transactions.ndjson # Custom spans: cart add, payment, recommendations
├── infrastructure/
│   ├── elastic-agent-policies/
│   │   ├── agent-config.yaml        # Standalone agent config reference
│   │   └── elastic-agent-daemonset.yaml  # Full K8s manifests: NS, SA, RBAC, DaemonSet + ConfigMap
│   ├── redis-integration/
│   │   └── redis-agent-input.yaml   # Redis metricset input for Elastic Agent
│   ├── postgres-integration/
│   │   └── postgres-agent-input.yaml  # PostgreSQL activity + database + bgwriter inputs
│   ├── nginx-integration/
│   │   ├── boutique-ingress.yaml    # NGINX Ingress routing boutique frontend traffic
│   │   └── nginx-agent-input.yaml   # NGINX stubstatus metrics + access log inputs
│   └── alerting-rules/
│       └── kibana-alerts.yaml       # 8 Kibana alert rules (CPU, disk, memory, Redis, PostgreSQL, NGINX)
└── docs/
    └── DECISIONS.md                 # Architecture Decision Records (ADR-001 to ADR-008)
```

---

## Deployment Order

### Prerequisites

```bash
# Start cluster
minikube start -p sre-assessment --nodes=3 --cpus=4 --memory=8192

# Confirm nodes ready
kubectl get nodes
# Expected: 3 nodes Ready

# Enable NGINX ingress addon
minikube addons enable ingress -p sre-assessment
```

### 1. Online Boutique

```bash
kubectl create namespace boutique
helm install boutique oci://us-docker.pkg.dev/google-samples/charts/onlineboutique \
  --namespace boutique
kubectl get pods -n boutique -w
```

### 2. Elastic Stack (ECK)

```bash
# Install ECK operator
helm repo add elastic https://helm.elastic.co
helm install elastic-operator elastic/eck-operator -n elastic-system --create-namespace

# Deploy Elasticsearch + Kibana + APM Server
kubectl create namespace elastic-infra
kubectl apply -f infrastructure/elastic-stack/

# Wait for green
kubectl get elasticsearch,kibana,apmserver -n elastic-infra
```

### 3. OTel Collector

```bash
helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts

# DaemonSet agent (per-node hostmetrics + OTLP receiver)
helm install otel-agent open-telemetry/opentelemetry-collector \
  -f otel-collector/values-agent.yaml -n otel-system --create-namespace

# Gateway (central aggregation + tail-based sampling + Elastic export)
helm install otel-gateway open-telemetry/opentelemetry-collector \
  -f otel-collector/values-gateway.yaml -n otel-system
```

### 4. Service Instrumentation

```bash
# C# cartservice
kubectl apply -f instrumentation/cartservice/

# Node.js paymentservice
kubectl apply -f instrumentation/paymentservice/

# Python recommendationservice
kubectl patch deployment recommendationservice -n boutique \
  --patch-file instrumentation/recommendationservice/patch.yaml
```

### 5. RUM (Real User Monitoring)

```bash
kubectl apply -f rum/frontend-rum-configmap.yaml
kubectl apply -f rum/apm-server-nodeport.yaml
kubectl patch deployment frontend -n boutique --patch-file rum/frontend-patch.yaml

# Verify RUM script is served
kubectl port-forward svc/frontend 8080:80 -n boutique &
curl -s http://localhost:8080/static/apm-rum-init.js | head -3
```

### 6. Elastic Agent (Infrastructure Monitoring)

```bash
# Get Elasticsearch password
ES_PASS=$(kubectl get secret elasticsearch-es-elastic-user -n elastic-infra \
  -o jsonpath='{.data.elastic}' | base64 -d)

# Patch the password into the daemonset manifest Secret, then apply
kubectl apply -f infrastructure/elastic-agent-policies/elastic-agent-daemonset.yaml

# Watch pods come up (should be Running within ~60s)
kubectl get pods -n elastic-infra -w
```

### 7. NGINX Ingress

```bash
kubectl apply -f infrastructure/nginx-integration/boutique-ingress.yaml

# Get ingress IP and add to /etc/hosts
minikube ip -p sre-assessment
# Add: <IP>  boutique.local
```

### 8. Kibana Dashboards

```bash
# Port-forward Kibana
kubectl port-forward svc/kibana-kb-http 5601:5601 -n elastic-infra &

KIBANA_PASS=$(kubectl get secret elasticsearch-es-elastic-user -n elastic-infra \
  -o jsonpath='{.data.elastic}' | base64 -d)

# Import all three dashboards
for f in dashboards/*.ndjson; do
  curl -sk -u "elastic:${KIBANA_PASS}" \
    -X POST "https://localhost:5601/api/saved_objects/_import?overwrite=true" \
    -H "kbn-xsrf: true" \
    --form file=@"$f"
  echo " ← $f"
done
```

---

## Port-Forwards (Local Access)

Open each in a separate terminal:

```bash
# Kibana UI — https://localhost:5601
kubectl port-forward svc/kibana-kb-http 5601:5601 -n elastic-infra

# APM Server — required for RUM browser agent
kubectl port-forward svc/apm-server-apm-http 8200:8200 -n elastic-infra

# Boutique frontend — http://localhost:8080
kubectl port-forward svc/frontend 8080:80 -n boutique

# Elasticsearch direct (optional)
kubectl port-forward svc/elasticsearch-es-http 9200:9200 -n elastic-infra
```

Kibana credentials:
```bash
kubectl get secret elasticsearch-es-elastic-user -n elastic-infra \
  -o jsonpath='{.data.elastic}' | base64 -d
# Username: elastic
```

---

## Verification

### Traces flowing into Elastic APM

```bash
ES_PASS=$(kubectl get secret elasticsearch-es-elastic-user -n elastic-infra \
  -o jsonpath='{.data.elastic}' | base64 -d)

curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/traces-apm*?h=index,docs.count&s=docs.count:desc"
```

### Infrastructure metrics flowing

```bash
curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/.ds-metrics-system*,.ds-metrics-redis*,.ds-metrics-postgresql*,.ds-metrics-nginx*?h=index,docs.count&s=index"
```

### RUM data flowing

```bash
curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/traces-apm*?h=index,docs.count" | grep rum
```

### Elastic Agent health

```bash
kubectl logs -n elastic-infra daemonset/elastic-agent --tail=30 | grep -E "Connected|Error|WARN|INFO"
```

### OTel Collector health (zpages)

```bash
# Gateway zpages
kubectl port-forward -n otel-system svc/otel-gateway-opentelemetry-collector 55679:55679 &
# Open: http://localhost:55679/debug/tracez
```

---

## Kibana Dashboards

Navigate to **Kibana → Analytics → Dashboards** after importing:

| Dashboard | Contents |
|-----------|----------|
| **Boutique - Service Health** | Requests/sec, error rate, p95 latency per service |
| **Boutique - RUM Performance** | Page-load p50/p95, Core Web Vitals, device/browser breakdown |
| **Boutique - Business Transactions** | Custom spans: cart operations, payment charges, recommendations |

APM traces: **Kibana → Observability → APM → Services**

---

## Alerting Rules

Eight rules in `infrastructure/alerting-rules/kibana-alerts.yaml`.
Import via **Kibana → Stack Management → Rules and Connectors**.

| # | Rule | Condition | Impact |
|---|------|-----------|--------|
| 1 | Node CPU Critical | `system.cpu.total.norm.pct > 85%` for 5m | Pod evictions, degraded response times |
| 2 | Disk Space Critical | `system.filesystem.used.pct > 90%` for 5m | ES write failures, log loss |
| 3 | Memory Pressure | `system.memory.actual.free < 500MB` for 5m | OOM kills, pod crashes |
| 4 | Redis Memory High | `redis.info.memory.used.value > 200MB` for 2m | Cart data eviction risk |
| 5 | Redis Eviction Rate | `redis.info.stats.evicted_keys > 10` per 2m | Active cart data loss |
| 6 | PostgreSQL Connections | `postgresql.activity.count > 80` for 2m | FATAL: too many clients |
| 7 | PostgreSQL Cache Hit | `postgresql.database.blocks.hit_ratio < 95%` for 10m | Slow queries from disk reads |
| 8 | NGINX 5xx Rate | `nginx (http-5xx tag) > 5/min` for 2m | Upstream service failures |

---

## Architecture Decision Log

See [docs/DECISIONS.md](docs/DECISIONS.md) for full ADR-001 through ADR-008.

| ADR | Decision |
|-----|----------|
| ADR-001 | Two-tier OTel topology: DaemonSet agent + Gateway deployment |
| ADR-002 | Tail-based sampling: 100% errors/slow (>500ms), 10% normal |
| ADR-003 | Elastic RUM agent over OTel Web SDK (native Kibana UX dashboard) |
| ADR-004 | Instrument cartservice (C#), paymentservice (Node.js), recommendationservice (Python) |
| ADR-005 | Standalone Elastic Agent — no Fleet Server (lab simplicity) |
| ADR-006 | NGINX metrics via OTel Prometheus receiver (reuse existing collector) |
| ADR-007 | `ssl.verification_mode: none` for ECK self-signed cert in lab |
| ADR-008 | API-first Kibana dashboard creation, then NDJSON export |
