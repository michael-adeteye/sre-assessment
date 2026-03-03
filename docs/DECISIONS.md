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

## ADR-005: Infrastructure Monitoring — Fleet-managed Elastic Agent

**Decision**: Use Fleet-managed Elastic Agent (preferred) over standalone Metricbeat/Filebeat.

**Rationale**: Fleet provides centralised policy management, automatic agent upgrades, and pre-built integrations for System, PostgreSQL, Redis, and NGINX. Simpler to operate at scale.

**Trade-off**: Requires Kibana Fleet UI to be configured first. Metricbeat/Filebeat would work without Kibana but requires per-host YAML management.

---

## ADR-006: NGINX Ingress Monitoring via Prometheus Receiver

**Decision**: Use OTel Collector Prometheus receiver to scrape NGINX Ingress `/metrics` endpoint, export via OTLP to Elastic APM.

**Rationale**: NGINX Ingress Controller already exposes Prometheus metrics. Reusing the OTel Collector (already deployed) avoids a separate Metricbeat deployment and keeps the collection pipeline unified.
