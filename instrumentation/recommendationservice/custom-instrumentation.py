# recommendationservice — Custom OTel Instrumentation
# File: recommendation_server.py (additions)
#
# These additions go into the ListRecommendations gRPC handler.
# Auto-instrumentation handles the gRPC server span automatically.
# We add 2 custom spans + 1 custom metric on top.

from opentelemetry import trace, metrics
from opentelemetry.trace import SpanKind, Status, StatusCode

# ── Tracer ────────────────────────────────────────────────────────────────────
tracer = trace.get_tracer("recommendationservice", "v0.10.4")

# ── Meter ─────────────────────────────────────────────────────────────────────
meter = metrics.get_meter("recommendationservice", "v0.10.4")

# Custom metric: counter of recommendation requests by product count result
# Visible in Kibana → Observability → Metrics Explorer as:
#   recommendation.products.served
recommendation_counter = meter.create_counter(
    name="recommendation.products.served",
    unit="{product}",
    description="Number of product recommendations served",
)

# Custom metric: histogram of how many products were in the request's exclusion list
exclusion_list_size = meter.create_histogram(
    name="recommendation.exclusion_list.size",
    unit="{product}",
    description="Size of the product exclusion list per recommendation request",
)


# ── Custom Span 1: filter-catalog-products ────────────────────────────────────
# Wraps the logic that filters the full product catalog down to candidates.
# Gives visibility into how long catalog filtering takes and the hit rate.
def filter_catalog_products(product_ids: list, exclude_ids: list) -> list:
    with tracer.start_as_current_span(
        "filter-catalog-products",
        kind=SpanKind.INTERNAL,
    ) as span:
        # Business context attributes
        span.set_attribute("catalog.total_products", len(product_ids))
        span.set_attribute("recommendation.exclude_count", len(exclude_ids))

        # Record exclusion list size as a metric (distribution over time)
        exclusion_list_size.record(
            len(exclude_ids),
            {"service.name": "recommendationservice"},
        )

        filtered = [p for p in product_ids if p not in exclude_ids]

        span.set_attribute("recommendation.candidate_count", len(filtered))
        span.set_attribute("recommendation.filter_hit_rate",
                           round(1 - len(filtered) / max(len(product_ids), 1), 3))

        return filtered


# ── Custom Span 2: select-top-recommendations ────────────────────────────────
# Wraps the scoring/ranking logic that picks the final N recommendations.
# Span events mark key milestones in the selection algorithm.
def select_top_recommendations(candidates: list, max_responses: int, user_id: str) -> list:
    with tracer.start_as_current_span(
        "select-top-recommendations",
        kind=SpanKind.INTERNAL,
    ) as span:
        # Business context
        span.set_attribute("user.id", user_id)
        span.set_attribute("recommendation.max_requested", max_responses)
        span.set_attribute("recommendation.candidates_available", len(candidates))

        # Span event: marks when scoring starts
        span.add_event("scoring.started", {"candidates.count": len(candidates)})

        # Simple random selection (production would use ML model)
        import random
        selected = random.sample(candidates, min(max_responses, len(candidates)))

        # Span event: marks when scoring completes
        span.add_event("scoring.completed", {
            "recommendations.count": len(selected),
            "algorithm": "random_sample",  # would be "collaborative_filter" in prod
        })

        # Record the counter metric — how many recommendations were served
        recommendation_counter.add(
            len(selected),
            {
                "user.id": user_id,
                "recommendation.algorithm": "random_sample",
            },
        )

        span.set_attribute("recommendation.served_count", len(selected))
        span.set_attribute("product.count", len(selected))  # assessment requirement

        return selected


# ── Modified gRPC handler ─────────────────────────────────────────────────────
# The original ListRecommendations method — modified to call our custom spans.
# Auto-instrumentation wraps this entire method in a gRPC server span already.
def ListRecommendations(self, request, context):
    # Extract user context from gRPC metadata for the custom spans
    user_id = request.user_id or "anonymous"

    # Fetch product IDs from catalog
    cat_response = self.product_catalog_stub.ListProducts(demo_pb2.Empty())
    all_product_ids = [x.id for x in cat_response.products]

    # Custom span 1: filter
    filtered = filter_catalog_products(
        product_ids=all_product_ids,
        exclude_ids=list(request.product_ids),
    )

    # Custom span 2: select
    recommendations = select_top_recommendations(
        candidates=filtered,
        max_responses=max(request.max_responses, 5),
        user_id=user_id,
    )

    return demo_pb2.ListRecommendationsResponse(product_ids=recommendations)
