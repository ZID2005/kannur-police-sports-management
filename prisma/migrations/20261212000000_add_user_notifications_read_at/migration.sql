-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261212000000_add_user_notifications_read_at
-- Purpose:
--   1. Add nullable `notifications_read_at` (`TIMESTAMPTZ(6)`) to `users`
--      so user notification read/unread state persists across sessions.
--   2. Normalize any legacy `payments.refund_status` values to canonical
--      `REFUND_PROCESSED` / `REFUND_INITIATED` / `REFUND_FAILED` strings.
-- ============================================================================

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "notifications_read_at" TIMESTAMPTZ(6);

UPDATE "payments"
SET "refund_status" = 'REFUND_PROCESSED'
WHERE "refund_status" = 'PROCESSED';

UPDATE "payments"
SET "refund_status" = 'REFUND_INITIATED'
WHERE "refund_status" = 'PENDING';

UPDATE "payments"
SET "refund_status" = 'REFUND_FAILED'
WHERE "refund_status" = 'FAILED';
