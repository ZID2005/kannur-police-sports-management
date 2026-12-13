-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261210000000_allow_midnight_close_time
-- Purpose:
--   Allow end-of-day midnight (`TIME '00:00:00'`) closing/end times whenever
--   the corresponding opening/start time is strictly after `TIME '00:00:00'`
--   (e.g., `POLICE_TURF` operating `06:00:00` -> `00:00:00` and its final
--   `23:00:00` -> `00:00:00` hourly slot, bookings, and authority blocks).
--
-- Notes:
--   - Prisma serializes JS `Date` values for `@db.Time(0)` columns using
--     time-of-day only (`HH:MM:SS`), so `24:00` is stored as `TIME '00:00:00'`.
--   - Rejects zero-length (`00:00:00` -> `00:00:00`) and inverted non-midnight
--     ranges (e.g., `22:00:00` -> `06:00:00`).
-- ============================================================================

-- 1. facilities ("operating_start", "operating_end")
ALTER TABLE "facilities" DROP CONSTRAINT IF EXISTS "chk_facilities_operating_hours";
ALTER TABLE "facilities"
  ADD CONSTRAINT "chk_facilities_operating_hours"
  CHECK (
    "operating_end" > "operating_start"
    OR ("operating_end" = TIME '00:00:00' AND "operating_start" > TIME '00:00:00')
  );

-- 2. facility_slots ("start_time", "end_time") — required for 23:00-24:00 (00:00:00) turf slot
ALTER TABLE "facility_slots" DROP CONSTRAINT IF EXISTS "chk_facility_slots_time_range";
ALTER TABLE "facility_slots"
  ADD CONSTRAINT "chk_facility_slots_time_range"
  CHECK (
    "end_time" > "start_time"
    OR ("end_time" = TIME '00:00:00' AND "start_time" > TIME '00:00:00')
  );

-- 3. facility_weekly_blocks ("start_time", "end_time")
ALTER TABLE "facility_weekly_blocks" DROP CONSTRAINT IF EXISTS "chk_facility_weekly_blocks_time_range";
ALTER TABLE "facility_weekly_blocks"
  ADD CONSTRAINT "chk_facility_weekly_blocks_time_range"
  CHECK (
    "end_time" > "start_time"
    OR ("end_time" = TIME '00:00:00' AND "start_time" > TIME '00:00:00')
  );

-- 4. slot_bookings ("start_time", "end_time") — required to book 23:00-24:00 (00:00:00) slots
ALTER TABLE "slot_bookings" DROP CONSTRAINT IF EXISTS "chk_slot_bookings_time_range";
ALTER TABLE "slot_bookings"
  ADD CONSTRAINT "chk_slot_bookings_time_range"
  CHECK (
    "end_time" > "start_time"
    OR ("end_time" = TIME '00:00:00' AND "start_time" > TIME '00:00:00')
  );

-- 5. authority_blocks ("start_time", "end_time") — required to block 23:00-24:00 (00:00:00) slots
ALTER TABLE "authority_blocks" DROP CONSTRAINT IF EXISTS "chk_authority_blocks_time_range";
ALTER TABLE "authority_blocks"
  ADD CONSTRAINT "chk_authority_blocks_time_range"
  CHECK (
    "end_time" > "start_time"
    OR ("end_time" = TIME '00:00:00' AND "start_time" > TIME '00:00:00')
  );
