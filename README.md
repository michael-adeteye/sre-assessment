# SRE Assessment — MTN / ITStack Limited

Production-grade observability on Kubernetes using OpenTelemetry + Elastic Stack.

## Stack

| Component | Technology | Version |
|-----------|-----------|---------|
| App | Google Online Boutique (11 microservices) | v0.10.4 |
| Observability backend | Elasticsearch + Kibana + APM Server (ECK) | 8.17.0 |
| Trace collection | OpenTelemetry Collector (Gateway + DaemonSet) | 0.96.0 |
| RUM | @elastic/apm-rum | 5.16.0 |
| Infra monitoring | Elastic Agent (standalone DaemonSet) | 8.17.0 |

## Cluster

- minikube 3-node cluster, profile: `sre-assessment`
- Nodes: `sre-assessment` (control-plane), `sre-assessment-m02`, `sre-assessment-m03`

---

## Assessment Sections

- **Section 1** (40%): OTel Collector + multi-language instrumentation (C#, Node.js, Python)
- **Section 2** (30%): Real User Monitoring (Elastic RUM) + Kibana dashboards
- **Section 3** (30%): Infrastructure monitoring (System, Redis, NGINX, PostgreSQL)

---

## Repository Structure

```
sre-assessment/
├── otel-collector/
│   ├── values-agent.yaml          # DaemonSet OTel Collector (Helm values)
│   ├── values-gateway.yaml        # Gateway OTel Collector (Helm values)
│   └── sampling-policy.yaml       # Tail-based sampling: 100% errors/slow, 10% normal
├── instrumentation/
│   ├── frontend/                  # RUM script injection (ConfigMap + patch)
│   ├── cartservice/               # C# OTel SDK instrumentation
│   └── paymentservice/            # Node.js OTel SDK instrumentation
├── rum/
│   ├── apm-rum-init.js            # Elastic APM RUM browser agent
│   ├── frontend-rum-configmap.yaml
│   ├── frontend-patch.yaml        # SubPath mount into distroless container
│   └── apm-server-nodeport.yaml
├── dashboards/
│   ├── service-health.ndjson      # APM: TPS, error rate, p95 latency
│   ├── rum-performance.ndjson     # RUM: page load, user interactions, device split
│   └── business-transactions.ndjson  # Custom spans: cart, payment, recommendations
├── infrastructure/
│   ├── elastic-agent-policies/
│   │   ├── agent-config.yaml      # Standalone agent config (template/docs)
│   │   └── elastic-agent-daemonset.yaml  # Full K8s manifests (NS, SA, RBAC, DS)
│   ├── redis-integration/
│   │   └── redis-agent-input.yaml
│   ├── postgres-integration/
│   │   └── postgres-agent-input.yaml
│   ├── nginx-integration/
│   │   └── nginx-agent-input.yaml
│   └── alerting-rules/
│       └── kibana-alerts.yaml     # CPU >80%, Memory >85%, Redis >200MB
└── docs/
    └── DECISIONS.md               # Architecture Decision Records (ADR-001 to ADR-008)
```

---

## Deployment Order

### Prerequisites

```bash
# Confirm cluster is running
minikube profile sre-assessment
kubectl get nodes

# Expected: 3 nodes Ready
```

### 1. Online Boutique

```bash
kubectl create namespace boutique
helm repo add oci://us-docker.pkg.dev/google-samples/charts/onlineboutique
helm install boutique oci://us-docker.pkg.dev/google-samples/charts/onlineboutique \
  --namespace boutique
kubectl get pods -n boutique
```

### 2. Elastic Stack (ECK)

```bash
# Install ECK operator
helm repo add elastic https://helm.elastic.co
helm install elastic-operator elastic/eck-operator -n elastic-system --create-namespace

# Deploy Elasticsearch + Kibana + APM Server via ECK CRDs
kubectl apply -f infrastructure/elastic-stack/  # (ECK manifests)

# Wait for green status
kubectl get elasticsearch -n elastic-system
kubectl get kibana -n elastic-system
kubectl get apmserver -n elastic-system
```

### 3. OTel Collector

```bash
helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts

# DaemonSet agent (collects from each node)
helm install otel-agent open-telemetry/opentelemetry-collector \
  -f otel-collector/values-agent.yaml -n otel-system --create-namespace

# Gateway (central aggregation + tail sampling)
helm install otel-gateway open-telemetry/opentelemetry-collector \
  -f otel-collector/values-gateway.yaml -n otel-system
```

### 4. Service Instrumentation

```bash
# C# cartservice
kubectl apply -f instrumentation/cartservice/

# Node.js paymentservice
kubectl apply -f instrumentation/paymentservice/

# Python recommendationservice (env vars patch)
kubectl patch deployment recommendationservice -n boutique --patch-file \
  instrumentation/recommendationservice/patch.yaml
```

### 5. RUM (Real User Monitoring)

```bash
kubectl apply -f rum/frontend-rum-configmap.yaml
kubectl patch deployment frontend -n boutique --patch-file rum/frontend-patch.yaml

# Verify script is served
kubectl port-forward svc/frontend 8080:80 -n boutique &
curl -s http://localhost:8080/static/apm-rum-init.js | head -5
```

### 6. Elastic Agent (Infrastructure Monitoring)

```bash
# Get Elasticsearch password
ES_PASS=$(kubectl get secret elasticsearch-es-elastic-user -n elastic-system \
  -o jsonpath='{.data.elastic}' | base64 -d)

# Update secret in daemonset manifest, then apply
kubectl apply -f infrastructure/elastic-agent-policies/elastic-agent-daemonset.yaml

# Watch pods come up
kubectl get pods -n elastic-infra -w
```

### 7. Kibana Dashboards

```bash
# Import all three dashboards
KIBANA_PASS=$(kubectl get secret kibana-kb-elastic-user -n elastic-system \
  -o jsonpath='{.data.elastic}' | base64 -d)

for f in dashboards/*.ndjson; do
  curl -sk -u "elastic:${KIBANA_PASS}" \
    -X POST "https://localhost:5601/api/saved_objects/_import?overwrite=true" \
    -H "kbn-xsrf: true" \
    --form file=@"$f"
  echo
done
```

---

## Port-Forwards (Development Access)

Open these in separate terminals or background them with `&`:

```bash
# Kibana UI — https://localhost:5601
kubectl port-forward svc/kibana-kb-http 5601:5601 -n elastic-system

# APM Server — needed for RUM browser → backend (https://localhost:8200)
kubectl port-forward svc/apm-server-apm-http 8200:8200 -n elastic-system

# Boutique frontend — http://localhost:8080
kubectl port-forward svc/frontend 8080:80 -n boutique

# Elasticsearch direct access (optional) — https://localhost:9200
kubectl port-forward svc/elasticsearch-es-http 9200:9200 -n elastic-system
```

Kibana credentials:
```bash
kubectl get secret elasticsearch-es-elastic-user -n elastic-system \
  -o jsonpath='{.data.elastic}' | base64 -d
# Username: elastic
```

---

## Verification

### Traces flowing

```bash
# Check APM indices exist
curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/traces-apm*?h=index,docs.count&s=docs.count:desc"
```

### Infrastructure metrics flowing

```bash
curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/.ds-metrics-system*,.ds-metrics-redis*?h=index,docs.count&s=index" | sort
```

### RUM data flowing

```bash
curl -sk -u "elastic:${ES_PASS}" \
  "https://localhost:9200/_cat/indices/traces-apm*?h=index,docs.count" | grep rum
```

### Elastic Agent status

```bash
kubectl logs -n elastic-infra daemonset/elastic-agent --tail=20 | grep -E "Connected|Error|WARN"
```

### Dashboards

Open Kibana → Analytics → Dashboards:
- **Boutique - Service Health**: TPS, error rate, p95 latency per service
- **Boutique - RUM Performance**: page-load p50/p95, device breakdown, user interactions
- **Boutique - Business Transactions**: custom spans for cart, payment, recommendations

---

## Alerting Rules

Three rules configured in Kibana (Stack Management → Rules):

| Rule | Condition | Severity |
|------|-----------|----------|
| Node CPU > 80% | `system.cpu.total.norm.pct > 0.80` over 5m | Warning |
| Node Memory > 85% | `system.memory.actual.used.pct > 0.85` over 5m | Warning |
| Redis memory > 200MB | `redis.info.memory.used.value > 209715200` over 5m | Warning |

---

## Architecture Decision Log

See [docs/DECISIONS.md](docs/DECISIONS.md) for ADR-001 through ADR-008.

Key decisions:
- **ADR-001**: Two-tier OTel topology (DaemonSet agent + Gateway) for tail-based sampling
- **ADR-002**: 100% errors/slow traces, 10% normal traffic sampling
- **ADR-003**: Elastic RUM over OTel Web SDK for native Kibana integration
- **ADR-005**: Standalone Elastic Agent (no Fleet Server) for lab simplicity
- **ADR-007**: `ssl.verification_mode: none` for ECK self-signed cert in lab
- **ADR-008**: API-first dashboard creation then NDJSON export
