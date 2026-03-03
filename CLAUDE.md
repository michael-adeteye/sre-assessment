# SRE Assessment - MTN / ITStack Limited

## Project Goal
Implement production-grade observability on a Kubernetes cluster using:
- OpenTelemetry Collector (Gateway + DaemonSet topology)
- Elastic Stack (Elasticsearch, Kibana, APM Server)
- Google Online Boutique (11 microservices sample app)

## Current Environment
- OS: Windows + Git Bash + WSL2
- Kubernetes: minikube v1.29.0, 3 nodes, profile=sre-assessment
- Docker: v28.4.0, 9.7GB RAM, 4 CPUs
- Helm: v4.1.0
- kubectl: v1.34.1

## Cluster Status
- 3 nodes running: sre-assessment (control-plane), sre-assessment-m02, sre-assessment-m03
- Profile name: sre-assessment

## Assessment Sections
1. Section 1 (40%): OTel Collector deployment + multi-language instrumentation (Node.js, Python, C#)
2. Section 2 (30%): Real User Monitoring (Elastic RUM) + Kibana dashboards
3. Section 3 (30%): Infrastructure monitoring (VM, Redis, NGINX, PostgreSQL)

## Services to Instrument
- paymentservice (Node.js)
- recommendationservice (Python)
- cartservice (C#) with Redis

## Stack Decisions
- OTel Collector: Gateway (Deployment) + Agent (DaemonSet) topology
- RUM: @elastic/apm-rum (not OTel Web SDK)
- Infra: Fleet-managed Elastic Agent
- Sampling: 100% errors, 100% slow >500ms, 10% normal traffic

## Repository Structure
sre-assessment/
├── otel-collector/
│   ├── values-agent.yaml
│   ├── values-gateway.yaml
│   └── sampling-policy.yaml
├── instrumentation/
│   ├── frontend/
│   ├── cartservice/
│   └── paymentservice/
├── rum/
├── dashboards/
│   ├── service-health.ndjson
│   ├── rum-performance.ndjson
│   └── business-transactions.ndjson
├── infrastructure/
│   ├── elastic-agent-policies/
│   ├── postgres-integration/
│   ├── redis-integration/
│   ├── nginx-integration/
│   └── alerting-rules/
├── docs/
│   └── DECISIONS.md
└── README.md

## Current Progress
- [x] Docker configured (9.7GB RAM, 4 CPUs)
- [x] minikube 3-node cluster running (profile: sre-assessment)
- [x] helm + kubectl installed
- [ ] Online Boutique deployed
- [ ] Elastic Stack deployed
- [ ] OTel Collector deployed
- [ ] Services instrumented
- [ ] Dashboards built

## Key Commands
# Switch to correct minikube profile
minikube profile sre-assessment

# Check nodes
kubectl get nodes

# Check all pods
kubectl get pods -A

## Notes
- Always use --profile=sre-assessment with minikube commands
- kubectl context is already set to sre-assessment cluster
- Git Bash is the primary terminal
