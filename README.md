# SRE Assessment — MTN / ITStack Limited

Production-grade observability on Kubernetes using OpenTelemetry + Elastic Stack.

## Stack
- **App**: Google Online Boutique (11 microservices)
- **Observability Backend**: Elasticsearch + Kibana + Elastic APM Server
- **Collection**: OpenTelemetry Collector (Gateway + DaemonSet topology)
- **RUM**: @elastic/apm-rum
- **Infra Monitoring**: Fleet-managed Elastic Agent

## Cluster
- minikube 3-node cluster (profile: sre-assessment)
- Nodes: sre-assessment (control-plane), sre-assessment-m02, sre-assessment-m03

## Setup Order
1. Deploy Online Boutique
2. Deploy Elastic Stack
3. Deploy OTel Collector
4. Instrument services (cartservice, paymentservice, recommendationservice)
5. Add RUM to frontend
6. Deploy Elastic Agent (infra monitoring)
7. Configure integrations (PostgreSQL, Redis, NGINX)
8. Import Kibana dashboards

## Sections
- **Section 1** (40%): OTel Collector + multi-language instrumentation
- **Section 2** (30%): Real User Monitoring + Kibana dashboards
- **Section 3** (30%): Infrastructure monitoring (VM, Redis, NGINX, PostgreSQL)

## Key Commands
```bash
# Check cluster
kubectl get nodes

# Check all pods
kubectl get pods -A

# Access Kibana (after deploy)
kubectl port-forward svc/kibana-kb-http 5601:5601 -n elastic-system

# Access Online Boutique frontend
kubectl port-forward svc/frontend 8080:80 -n boutique
```

## Architecture Decision Log
See [docs/DECISIONS.md](docs/DECISIONS.md)
