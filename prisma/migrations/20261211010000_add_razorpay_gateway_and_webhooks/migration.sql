-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261211010000_add_razorpay_gateway_and_webhooks
-- Purpose:
--   Additive, backward-compatible extension adding gateway order/payment/
--   refund tracking fields to `payments` and creating `payment_webhook_events`
--   for strict Razorpay webhook event idempotency.
-- ============================================================================

-- 1. Add nullable gateway & refund tracking columns to payments
ALTER TABLE "payments"
  ADD COLUMN "gateway_provider" VARCHAR(32),
  ADD COLUMN "gateway_order_id" VARCHAR(128),
  ADD COLUMN "gateway_payment_id" VARCHAR(128),
  ADD COLUMN "gateway_signature" VARCHAR(256),
  ADD COLUMN "gateway_refund_id" VARCHAR(128),
  ADD COLUMN "refunded_amount" DECIMAL(10, 2),
  ADD COLUMN "refund_status" VARCHAR(24) DEFAULT 'NONE',
  ADD COLUMN "refunded_at" TIMESTAMPTZ(6);

-- 2. Enforce uniqueness on non-null gateway order and payment IDs
CREATE UNIQUE INDEX "payments_gateway_order_id_key" ON "payments"("gateway_order_id");
CREATE UNIQUE INDEX "payments_gateway_payment_id_key" ON "payments"("gateway_payment_id");

-- 3. Create payment_webhook_events table for idempotent webhook processing
CREATE TABLE "payment_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" VARCHAR(128) NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "event_type" VARCHAR(64) NOT NULL,
  "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payment_webhook_events_event_id_key" ON "payment_webhook_events"("event_id");
