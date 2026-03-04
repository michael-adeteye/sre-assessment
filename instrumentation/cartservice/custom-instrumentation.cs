// cartservice — Custom OTel Instrumentation
// File: src/cartstore/RedisCartStore.cs (additions)
//
// These additions go into the RedisCartStore class alongside the existing
// Redis calls. They add 2 custom spans + 1 custom metric as required.

using System.Diagnostics;
using System.Diagnostics.Metrics;
using OpenTelemetry.Trace;

// ── Activity Source (Tracer) ──────────────────────────────────────────────────
// One ActivitySource per service, named by convention = service.name
private static readonly ActivitySource ActivitySource =
    new ActivitySource("cartservice", "v0.10.4");

// ── Meter (Metrics) ───────────────────────────────────────────────────────────
private static readonly Meter Meter = new Meter("cartservice", "v0.10.4");

// Custom metric: counter of cart item additions (business signal)
// Visible in Kibana → Observability → Metrics Explorer as:
//   cart.items.added (unit: {item})
private static readonly Counter<long> CartItemsAdded =
    Meter.CreateCounter<long>(
        name: "cart.items.added",
        unit: "{item}",
        description: "Number of items added to carts"
    );

// Custom metric: histogram of cart sizes at checkout time
private static readonly Histogram<int> CartSizeAtCheckout =
    Meter.CreateHistogram<int>(
        name: "cart.size.at_checkout",
        unit: "{item}",
        description: "Number of items in cart when checkout is initiated"
    );

// ── Custom Span 1: validate-cart-contents ────────────────────────────────────
// Wraps the business logic that checks cart items are valid before checkout.
// This span gives visibility into validation duration and failures.
public async Task<Cart> GetCartAsync(string userId)
{
    // Custom span — appears as a child of the gRPC handler span in Kibana APM
    using var activity = ActivitySource.StartActivity("validate-cart-contents");

    // Custom span attributes — appear as metadata labels on the span in Kibana
    activity?.SetTag("user.id", userId);
    activity?.SetTag("cart.store.type", "redis");

    try
    {
        var cart = await _redisDatabase.HashGetAllAsync(userId);
        var itemCount = cart.Length;

        // Business context attribute
        activity?.SetTag("cart.item.count", itemCount);
        activity?.SetTag("cart.is_empty", itemCount == 0);

        if (itemCount == 0)
        {
            // Record span event for empty cart (searchable in Kibana APM → Events)
            activity?.AddEvent(new ActivityEvent("cart.empty",
                tags: new ActivityTagsCollection { { "user.id", userId } }));
        }

        return MapCartItems(cart);
    }
    catch (Exception ex)
    {
        // Mark span as error — this trace will be 100% sampled by the Gateway
        activity?.SetStatus(ActivityStatusCode.Error, ex.Message);
        activity?.RecordException(ex);
        throw;
    }
}

// ── Custom Span 2: redis-cart-operation ──────────────────────────────────────
// Wraps AddItemAsync to capture the Redis write with business attributes.
public async Task AddItemAsync(string userId, string productId, int quantity)
{
    using var activity = ActivitySource.StartActivity("redis-cart-add-item");

    // Business context attributes
    activity?.SetTag("user.id", userId);
    activity?.SetTag("product.id", productId);
    activity?.SetTag("cart.item.quantity", quantity);

    try
    {
        await _redisDatabase.HashSetAsync(userId,
            new HashEntry[] { new HashEntry(productId, quantity) });

        // Increment the custom counter metric — appears in Metrics Explorer
        CartItemsAdded.Add(quantity, new KeyValuePair<string, object?>("product.id", productId));

        activity?.SetStatus(ActivityStatusCode.Ok);
    }
    catch (Exception ex)
    {
        activity?.SetStatus(ActivityStatusCode.Error, ex.Message);
        activity?.RecordException(ex);
        throw;
    }
}
