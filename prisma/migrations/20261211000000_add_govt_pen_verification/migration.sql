-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261211000000_add_govt_pen_verification
-- Purpose:
--   Additive, data-safe schema extension introducing Kerala Govt / Police
--   6-digit PEN-based account verification & Staff Admin approval workflow.
--
-- Data Safety Guarantees:
--   1. All existing `GOVT_PERSONNEL` accounts are backfilled to `APPROVED`
--      so existing demo accounts and active officers keep working seamlessly.
--   2. All existing `PUBLIC` and `STAFF_ADMIN` accounts default cleanly to `NONE`.
-- ============================================================================

-- 1. Create GovtVerificationStatus enum
CREATE TYPE "govt_verification_status" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'DECLINED');

-- 2. Add PEN verification & review tracking columns on users
ALTER TABLE "users"
  ADD COLUMN "govt_verification_status" "govt_verification_status" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "pen_number" VARCHAR(16),
  ADD COLUMN "govt_department" VARCHAR(200),
  ADD COLUMN "govt_submitted_at" TIMESTAMPTZ(6),
  ADD COLUMN "govt_reviewed_at" TIMESTAMPTZ(6),
  ADD COLUMN "govt_reviewed_by_id" UUID,
  ADD COLUMN "govt_review_note" TEXT;

-- 3. Add self-referencing FK to reviewing STAFF_ADMIN user (nullable, SET NULL on delete)
ALTER TABLE "users"
  ADD CONSTRAINT "users_govt_reviewed_by_id_fkey"
  FOREIGN KEY ("govt_reviewed_by_id")
  REFERENCES "users"("id")
  ON DELETE SET NULL
  ON UPDATE CASCADE;

-- 4. Index for fast Staff Admin Officer Approvals queue queries
CREATE INDEX "idx_users_govt_verification_status"
  ON "users"("govt_verification_status", "govt_submitted_at");

-- 5. Safe Backfill: mark any pre-existing GOVT_PERSONNEL accounts as APPROVED
UPDATE "users"
SET
  "govt_verification_status" = 'APPROVED',
  "govt_reviewed_at" = COALESCE("govt_reviewed_at", NOW())
WHERE "role" = 'GOVT_PERSONNEL'
  AND "govt_verification_status" = 'NONE';
