// paymentservice — Custom OTel Instrumentation
// File: charge.js (additions alongside existing gRPC handler)
//
// These additions add 2 custom spans + 1 custom metric.
// The auto-instrumentation (via NODE_OPTIONS) handles gRPC server spans automatically.
// We add business-logic spans on top.

'use strict';

const { trace, SpanStatusCode, metrics } = require('@opentelemetry/api');

// ── Tracer ────────────────────────────────────────────────────────────────────
const tracer = trace.getTracer('paymentservice', 'v0.10.4');

// ── Meter (Custom Metrics) ────────────────────────────────────────────────────
const meter = metrics.getMeter('paymentservice', 'v0.10.4');

// Custom metric: counter of payment attempts by result (success/failure)
// Query in Kibana Metrics Explorer: payment.charge.attempts
const paymentAttempts = meter.createCounter('payment.charge.attempts', {
  description: 'Number of payment charge attempts',
  unit: '{attempt}',
});

// Custom metric: histogram of charged amounts (business revenue signal)
const chargeAmount = meter.createHistogram('payment.charge.amount_usd', {
  description: 'USD value of payment charges processed',
  unit: 'USD',
});

// ── Custom Span 1: validate-payment-request ───────────────────────────────────
// Wraps input validation before the actual charge.
// If validation fails, the span is marked ERROR — Gateway will 100% sample it.
async function validatePaymentRequest(request) {
  return tracer.startActiveSpan('validate-payment-request', async (span) => {
    try {
      // Business context attributes — visible as labels in Kibana APM
      span.setAttribute('payment.currency_code', request.amount.currency_code);
      span.setAttribute('payment.amount_units', request.amount.units);

      if (!request.credit_card) {
        throw new Error('credit_card is required');
      }
      if (!request.amount || request.amount.units <= 0) {
        throw new Error('invalid amount');
      }

      span.setAttribute('payment.card_type', getCardType(request.credit_card.credit_card_number));
      span.setStatus({ code: SpanStatusCode.OK });
      return true;
    } catch (err) {
      // Error recording — stack trace visible in Kibana APM → Errors tab
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.recordException(err);
      span.setAttribute('payment.validation_error', err.message);
      throw err;
    } finally {
      span.end();
    }
  });
}

// ── Custom Span 2: process-credit-card-charge ─────────────────────────────────
// Wraps the actual charge processing logic.
// Captures order.total and user.id as business context.
async function processCreditCardCharge(request, userId) {
  return tracer.startActiveSpan('process-credit-card-charge', async (span) => {
    const amountUsd = request.amount.units + (request.amount.nanos / 1e9);

    // Business context — these appear as searchable labels in Kibana APM
    span.setAttribute('order.total', amountUsd);
    span.setAttribute('order.currency', request.amount.currency_code);
    span.setAttribute('user.id', userId || 'anonymous');
    span.setAttribute('payment.card_last_four',
      request.credit_card.credit_card_number.slice(-4));

    try {
      // Simulate charge processing
      const transactionId = generateTransactionId();
      span.setAttribute('payment.transaction_id', transactionId);

      // Record custom metrics
      paymentAttempts.add(1, {
        'payment.result': 'success',
        'payment.currency': request.amount.currency_code,
      });
      chargeAmount.record(amountUsd, {
        'payment.currency': request.amount.currency_code,
      });

      // Span event — milestone within the span, searchable in APM
      span.addEvent('charge.authorized', {
        'transaction.id': transactionId,
        'amount.usd': amountUsd,
      });

      span.setStatus({ code: SpanStatusCode.OK });
      return { transaction_id: transactionId };
    } catch (err) {
      paymentAttempts.add(1, { 'payment.result': 'failure' });
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.recordException(err);
      throw err;
    } finally {
      span.end();
    }
  });
}

function getCardType(cardNumber) {
  if (cardNumber.startsWith('4')) return 'visa';
  if (cardNumber.startsWith('5')) return 'mastercard';
  return 'unknown';
}

function generateTransactionId() {
  return 'txn-' + Math.random().toString(36).substring(2, 11).toUpperCase();
}

module.exports = { validatePaymentRequest, processCreditCardCharge };
