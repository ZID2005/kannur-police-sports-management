-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261211020000_add_slot_booking_hold_expires_at
-- Purpose:
--   Additive extension adding nullable `hold_expires_at` (`TIMESTAMPTZ(6)`) to
--   `slot_bookings` with an index on `(status, hold_expires_at)` for atomic
--   10-minute payment holds and automatic expired hold cleanup.
-- ============================================================================

-- 1. Add nullable hold_expires_at column to slot_bookings
ALTER TABLE "slot_bookings"
  ADD COLUMN IF NOT EXISTS "hold_expires_at" TIMESTAMPTZ(6);

-- 2. Index for fast expired hold sweeps and non-expired hold lookups
CREATE INDEX IF NOT EXISTS "idx_slot_bookings_status_hold_expires_at"
  ON "slot_bookings"("status", "hold_expires_at");

-- 3. Safe backfill: give any pre-existing unclaimed PENDING_PAYMENT bookings
--    a 10-minute window from their original created_at so stale test holds release
UPDATE "slot_bookings"
SET "hold_expires_at" = "created_at" + INTERVAL '10 minutes'
WHERE "status" = 'PENDING_PAYMENT'
  AND "hold_expires_at" IS NULL;
