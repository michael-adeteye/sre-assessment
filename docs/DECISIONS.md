# Architectural Decision Log

## ADR-001: OTel Collector Topology — Gateway + DaemonSet

**Decision**: Deploy two tiers of OTel Collector:
- **DaemonSet (Agent)**: one pod per node, collects hostmetrics + receives OTLP from local app pods
- **Gateway (Deployment)**: central aggregation point, applies tail-based sampling, enriches with k8s attributes, exports to Elastic APM

**Rationale**: DaemonSet agents minimize network hops for app telemetry (local to node). Gateway centralises tail-based sampling which requires seeing the full trace before making a sampling decision — impossible at the agent level.

**Trade-off**: Two-tier adds operational complexity but is required for tail-based sampling and centralized resource enrichment.

---

## ADR-002: Sampling Strategy

**Decision**:
- 100% of error traces (always sample)
- 100% of slow traces (latency > 500ms)
- 10% of normal/successful traces

**Rationale**: Errors and slow requests are the signals most likely to need investigation. Normal traffic at 10% reduces storage costs while maintaining statistical validity for throughput/latency percentiles.

**Implementation**: Tail-based sampling processor at the Gateway collector.

---

## ADR-003: RUM Agent — @elastic/apm-rum vs OTel Web SDK

**Decision**: Use `@elastic/apm-rum` (Elastic's native RUM agent).

**Rationale**: The Elastic RUM agent has first-class support for Kibana's User Experience dashboard and Core Web Vitals out of the box. The OTel Web SDK requires additional configuration to map metrics to the same Kibana indices. For this assessment, native integration gives better dashboard coverage faster.

**Trade-off**: Vendor-specific SDK vs OTel standard. In a real multi-backend environment, OTel Web SDK would be preferred.

---

## ADR-004: Instrumented Services Selection

**Decision**: Instrument cartservice (C#), paymentservice (Node.js), recommendationservice (Python).

**Rationale**: These three cover three distinct language runtimes and are core to the checkout flow, giving end-to-end trace coverage for the primary user journey (add to cart → recommend → pay).

---

## ADR-005: Infrastructure Monitoring — Standalone Elastic Agent (not Fleet)

**Decision**: Use Elastic Agent in **standalone mode** (config via ConfigMap, no Fleet Server) deployed as a DaemonSet.

**Rationale**: Fleet requires a Fleet Server component which adds operational complexity (extra deployment, additional port-forwards, Fleet UI enrollment). In a lab environment with a pre-existing ECK stack, standalone mode delivers equivalent metric coverage with fewer moving parts. The trade-off (no central policy management) is acceptable for a single-cluster assessment.

**Implementation**:
- Config mounted at `/usr/share/elastic-agent/elastic-agent.yml` via ConfigMap subPath (8.x default path)
- Internal agent monitoring disabled (`agent.monitoring.enabled: false`) to avoid hardcoded `http://elasticsearch:9200` bootstrap conflict
- ExternalName Service `elasticsearch` created in `elastic-infra` namespace for DNS resolution fallback

**Trade-off**: Agent upgrades and config changes require re-applying the ConfigMap and rolling the DaemonSet. Fleet would handle this centrally.

---

## ADR-006: NGINX Ingress Monitoring via Prometheus Receiver

**Decision**: Use OTel Collector Prometheus receiver to scrape NGINX Ingress `/metrics` endpoint, export via OTLP to Elastic APM.

**Rationale**: NGINX Ingress Controller already exposes Prometheus metrics. Reusing the OTel Collector (already deployed) avoids a separate Metricbeat deployment and keeps the collection pipeline unified.

---

## ADR-007: TLS Verification — `verification_mode: none` in Lab

**Decision**: Elastic Agent connects to ECK Elasticsearch with `ssl.verification_mode: none` rather than `ca_sha256` fingerprint.

**Rationale**: The `ca_sha256` fingerprint works for the main output beat but ECK's self-signed cert causes `x509: certificate signed by unknown authority` errors in the internal beats components that Elastic Agent spawns. In a production environment the ECK CA cert would be mounted as a volume and referenced via `ssl.ca_trusted_fingerprint`. For this lab the risk is acceptable (cluster-internal traffic only).

**Trade-off**: No certificate validation — mitm possible on the cluster network. Acceptable in a closed lab; unacceptable in production.

---

## ADR-008: Kibana Dashboard Creation — API-first then NDJSON Export

**Decision**: Create Kibana saved objects (index-patterns, Lens visualizations, dashboards) via the Kibana Saved Objects REST API, then export as NDJSON using `POST /api/saved_objects/_export`.

**Rationale**: Hand-crafting NDJSON files fails because Kibana 8.x enforces strict dynamic mapping on saved object indices. Objects created via the API are auto-migrated to the correct schema version; the resulting export is guaranteed importable. Three dashboards produced: Service Health, RUM Performance, Business Transactions.
