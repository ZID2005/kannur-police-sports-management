-- ============================================================================
-- KANNUR CITY POLICE SPORTS FACILITIES MANAGEMENT SYSTEM
-- Migration: 20261117000000_init_schema_and_audit_trigger
-- Target: On-Premise PostgreSQL 15/16+ (Linux Department Server)
--
-- STRICT CONSTRAINTS ENFORCED:
-- 1. ZERO mobile phone / SMS / OTP columns in any table.
-- 2. ZERO Government ID number columns in any table.
-- 3. `audit_logs` is strictly append-only via PostgreSQL triggers blocking
--    UPDATE, DELETE, and TRUNCATE operations.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. ENUMERATED TYPES
-- ----------------------------------------------------------------------------

CREATE TYPE "user_role" AS ENUM (
  'PUBLIC',
  'GOVT_PERSONNEL',
  'STAFF_ADMIN'
);

CREATE TYPE "account_status" AS ENUM (
  'ACTIVE',
  'SUSPENDED',
  'BANNED'
);

CREATE TYPE "gender" AS ENUM (
  'MALE',
  'FEMALE',
  'TRANSGENDER'
);

CREATE TYPE "facility_code" AS ENUM (
  'SYNTHETIC_TRACK',
  'FOOTBALL_GROUND',
  'POLICE_TURF',
  'BADMINTON_COURT'
);

CREATE TYPE "user_category" AS ENUM (
  'PUBLIC',
  'GOVT_PERSONNEL'
);

CREATE TYPE "booking_type" AS ENUM (
  'MONTHLY_PASS',
  'SIX_MONTH_PASS',
  'FULL_COURT',
  'HALF_COURT',
  'ATHLETIC_MEET',
  'TOURNAMENT_HIRE',
  'ADMISSION_FEE'
);

CREATE TYPE "booking_activity_mode" AS ENUM (
  'REGULAR',
  'ATHLETIC_MEET',
  'TRACK_CHECKIN',
  'TOURNAMENT_HIRE'
);

CREATE TYPE "session_window" AS ENUM (
  'MORNING',
  'EVENING',
  'BOTH'
);

CREATE TYPE "membership_status" AS ENUM (
  'PENDING_APPROVAL',
  'APPROVED_UNPAID',
  'ACTIVE',
  'REJECTED',
  'EXPIRED',
  'SUSPENDED'
);

CREATE TYPE "court_partition" AS ENUM (
  'FULL',
  'HALF_A',
  'HALF_B'
);

CREATE TYPE "slot_booking_status" AS ENUM (
  'PENDING_PAYMENT',
  'CONFIRMED',
  'CANCELLED',
  'REFUNDED'
);

CREATE TYPE "payment_reference_type" AS ENUM (
  'MEMBERSHIP',
  'SLOT_BOOKING'
);

CREATE TYPE "payment_mode" AS ENUM (
  'ONLINE_GATEWAY',
  'OFFICE_RECEIPT'
);

CREATE TYPE "payment_status" AS ENUM (
  'SETTLED',
  'PENDING_RECONCILIATION',
  'FAILED',
  'REFUNDED'
);

CREATE TYPE "managed_slot_status" AS ENUM (
  'OPEN',
  'BLOCKED_MAINTENANCE',
  'RESERVED_DEPARTMENT'
);

CREATE TYPE "gst_mode" AS ENUM (
  'EXCLUSIVE',
  'INCLUSIVE'
);

CREATE TYPE "booking_lock_mode" AS ENUM (
  'EXCLUSIVE',
  'SHARED_CAPACITY'
);

-- ----------------------------------------------------------------------------
-- 2. TABLES
-- ----------------------------------------------------------------------------

-- 2.1 users (NO phone/mobile/OTP fields, NO Government ID number fields)
-- Atomic 6-digit sequential locked admin receipt numbers (000001, 000002, ...)
CREATE SEQUENCE IF NOT EXISTS "user_admin_receipt_seq" START 1 INCREMENT 1 MINVALUE 1;

-- Atomic 6-digit sequential GST receipt & booking IDs (`KCP-<FY>-000001+`, <= 16 chars, Indian GST Rule 46)
CREATE SEQUENCE IF NOT EXISTS "gst_receipt_seq" START 1 INCREMENT 1 MINVALUE 1;

-- Atomic 6-digit sequential Membership Pass IDs (`KCP-MEM-000001+`)
CREATE SEQUENCE IF NOT EXISTS "membership_pass_seq" START 1 INCREMENT 1 MINVALUE 1;

CREATE TABLE "users" (
  "id"                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "admin_receipt_no"           VARCHAR(16) NOT NULL UNIQUE DEFAULT lpad(nextval('user_admin_receipt_seq')::text, 6, '0'),
  "username"                   VARCHAR(64) NOT NULL UNIQUE,
  "password_hash"              VARCHAR(255) NOT NULL,
  "full_name"                  VARCHAR(150) NOT NULL,
  "email"                      VARCHAR(150) UNIQUE,
  "role"                       "user_role" NOT NULL DEFAULT 'PUBLIC',
  "account_status"             "account_status" NOT NULL DEFAULT 'ACTIVE',
  "ban_reason"                 TEXT,
  "profile_photo_url"          TEXT,
  "photo_data_url"             TEXT,
  "gender"                     "gender",
  "date_of_birth"              VARCHAR(32),
  "parent_name"                VARCHAR(150),
  "present_address"            TEXT,
  "city_locality"              VARCHAR(120),
  "pin_code"                   VARCHAR(12),
  "permanent_address"          TEXT,
  "designation"                VARCHAR(150),
  "office_address"             TEXT,
  "track_purpose"              VARCHAR(255),
  "is_registered_sportsperson" BOOLEAN NOT NULL DEFAULT FALSE,
  "sport_discipline"           VARCHAR(120),
  "association_details"        VARCHAR(200),
  "badminton_admission_paid"   BOOLEAN NOT NULL DEFAULT FALSE,
  "token_version"              INTEGER NOT NULL DEFAULT 0,
  "must_change_password"       BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at"                 TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"                 TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "idx_users_admin_receipt_no" ON "users" ("admin_receipt_no");
CREATE INDEX "idx_users_username" ON "users" ("username");
CREATE INDEX "idx_users_email" ON "users" ("email");
CREATE INDEX "idx_users_role_status" ON "users" ("role", "account_status");

-- 2.2 facilities
CREATE TABLE "facilities" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"                "facility_code" NOT NULL UNIQUE,
  "name"                VARCHAR(150) NOT NULL,
  "operating_start"     TIME(0) NOT NULL,
  "operating_end"       TIME(0) NOT NULL,
  "slot_duration_mins"  INTEGER NOT NULL DEFAULT 60,
  "daily_user_hour_cap" INTEGER NOT NULL,
  "monthly_member_cap"  INTEGER,
  "is_partitionable"    BOOLEAN NOT NULL DEFAULT FALSE,
  "gst_mode"            "gst_mode" NOT NULL DEFAULT 'EXCLUSIVE',
  "booking_lock_mode"   "booking_lock_mode" NOT NULL DEFAULT 'EXCLUSIVE',
  "slot_capacity"       INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "chk_facilities_operating_hours" CHECK ("operating_end" > "operating_start"),
  CONSTRAINT "chk_facilities_slot_duration" CHECK ("slot_duration_mins" > 0),
  CONSTRAINT "chk_facilities_daily_hour_cap" CHECK ("daily_user_hour_cap" > 0),
  CONSTRAINT "chk_facilities_slot_capacity" CHECK ("slot_capacity" > 0),
  CONSTRAINT "chk_facilities_partitionable_turf_only" CHECK (
    ("is_partitionable" = FALSE) OR ("code" = 'POLICE_TURF')
  )
);

-- 2.3 tariffs
CREATE TABLE "tariffs" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "facility_id"   UUID NOT NULL REFERENCES "facilities"("id") ON DELETE RESTRICT,
  "user_category" "user_category" NOT NULL,
  "booking_type"  "booking_type" NOT NULL,
  "base_price"    DECIMAL(10, 2) NOT NULL,
  "gst_percent"   DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "uq_tariff_facility_category_type" UNIQUE ("facility_id", "user_category", "booking_type"),
  CONSTRAINT "chk_tariffs_base_price" CHECK ("base_price" >= 0),
  CONSTRAINT "chk_tariffs_gst_percent" CHECK ("gst_percent" >= 0 AND "gst_percent" <= 100)
);

CREATE INDEX "idx_tariffs_facility_active" ON "tariffs" ("facility_id", "is_active");

-- 2.3b facility_slots (Managed time slots with optional per-slot weekday & weekend pricing overrides)
CREATE TABLE "facility_slots" (
  "id"                                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "facility_id"                        UUID NOT NULL REFERENCES "facilities"("id") ON DELETE CASCADE,
  "slot_date"                          VARCHAR(16),
  "start_time"                         TIME(0) NOT NULL,
  "end_time"                           TIME(0) NOT NULL,
  "max_capacity"                       INTEGER NOT NULL DEFAULT 1,
  "status"                             "managed_slot_status" NOT NULL DEFAULT 'OPEN',
  "block_reason"                       TEXT,
  "court_partition"                    "court_partition" NOT NULL DEFAULT 'FULL',
  "restricted_to_role"                 "user_role",
  "min_batch_members"                  INTEGER,
  "pricing_tier_label"                 VARCHAR(64),
  "public_rate_override"               DECIMAL(10, 2),
  "govt_rate_override"                 DECIMAL(10, 2),
  "half_court_public_override"         DECIMAL(10, 2),
  "half_court_govt_override"           DECIMAL(10, 2),
  "weekend_public_rate_override"       DECIMAL(10, 2),
  "weekend_govt_rate_override"         DECIMAL(10, 2),
  "weekend_half_court_public_override" DECIMAL(10, 2),
  "weekend_half_court_govt_override"   DECIMAL(10, 2),
  "created_at"                         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"                         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_facility_slots_time_range" CHECK ("end_time" > "start_time"),
  CONSTRAINT "chk_facility_slots_max_capacity" CHECK ("max_capacity" > 0),
  CONSTRAINT "chk_facility_slots_rate_overrides" CHECK (
    ("public_rate_override" IS NULL OR "public_rate_override" >= 0) AND
    ("govt_rate_override" IS NULL OR "govt_rate_override" >= 0) AND
    ("half_court_public_override" IS NULL OR "half_court_public_override" >= 0) AND
    ("half_court_govt_override" IS NULL OR "half_court_govt_override" >= 0) AND
    ("weekend_public_rate_override" IS NULL OR "weekend_public_rate_override" >= 0) AND
    ("weekend_govt_rate_override" IS NULL OR "weekend_govt_rate_override" >= 0) AND
    ("weekend_half_court_public_override" IS NULL OR "weekend_half_court_public_override" >= 0) AND
    ("weekend_half_court_govt_override" IS NULL OR "weekend_half_court_govt_override" >= 0)
  )
);

CREATE INDEX "idx_facility_slots_facility_start" ON "facility_slots" ("facility_id", "start_time");

-- 2.3c facility_weekly_blocks (Recurring weekly department blocks, e.g., Friday morning parade)
CREATE TABLE "facility_weekly_blocks" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "facility_id"  UUID NOT NULL REFERENCES "facilities"("id") ON DELETE CASCADE,
  "day_of_week"  INTEGER NOT NULL,
  "start_time"   TIME(0) NOT NULL,
  "end_time"     TIME(0) NOT NULL,
  "public_label" VARCHAR(255) NOT NULL,
  "is_active"    BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_facility_weekly_blocks_day" CHECK ("day_of_week" BETWEEN 0 AND 6),
  CONSTRAINT "chk_facility_weekly_blocks_time_range" CHECK ("end_time" > "start_time")
);

CREATE INDEX "idx_facility_weekly_blocks_lookup" ON "facility_weekly_blocks" ("facility_id", "day_of_week", "is_active");

-- 2.4 memberships (Only benign onboarding details & optional service proof URL; ZERO Government ID numbers)
CREATE TABLE "memberships" (
  "id"                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pass_code"                  VARCHAR(32) NOT NULL UNIQUE,
  "user_id"                    UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "facility_id"                UUID NOT NULL REFERENCES "facilities"("id") ON DELETE RESTRICT,
  "duration_months"            INTEGER NOT NULL,
  "start_date"                 DATE,
  "end_date"                   DATE,
  "session_window"             "session_window" NOT NULL,
  "govt_service_proof_url"     TEXT,
  "track_purpose"              VARCHAR(255),
  "is_registered_sportsperson" BOOLEAN NOT NULL DEFAULT FALSE,
  "sport_discipline"           VARCHAR(120),
  "association_details"        VARCHAR(200),
  "declaration_accepted"       BOOLEAN NOT NULL DEFAULT FALSE,
  "is_police_waiver"           BOOLEAN NOT NULL DEFAULT FALSE,
  "status"                     "membership_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "base_fee"                   DECIMAL(10, 2),
  "concession_discount"        DECIMAL(10, 2),
  "taxable_subtotal"           DECIMAL(10, 2),
  "gst_rate"                   DECIMAL(5, 2),
  "gst_mode"                   "gst_mode" NOT NULL DEFAULT 'EXCLUSIVE',
  "gst_amount"                 DECIMAL(10, 2),
  "total_paid"                 DECIMAL(10, 2),
  "reviewed_by_officer_id"     UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "officer_remarks"            TEXT,
  "id_card_saved_at"           TIMESTAMPTZ(6),
  "created_at"                 TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_memberships_duration_months" CHECK ("duration_months" BETWEEN 1 AND 6),
  CONSTRAINT "chk_memberships_pricing_snapshot" CHECK (
    ("base_fee" IS NULL OR "base_fee" >= 0) AND
    ("concession_discount" IS NULL OR "concession_discount" >= 0) AND
    ("taxable_subtotal" IS NULL OR "taxable_subtotal" >= 0) AND
    ("gst_rate" IS NULL OR ("gst_rate" >= 0 AND "gst_rate" <= 100)) AND
    ("gst_amount" IS NULL OR "gst_amount" >= 0) AND
    ("total_paid" IS NULL OR "total_paid" >= 0)
  ),
  CONSTRAINT "chk_memberships_dates" CHECK (
    ("start_date" IS NULL AND "end_date" IS NULL) OR
    ("start_date" IS NOT NULL AND "end_date" IS NOT NULL AND "end_date" >= "start_date")
  )
);

CREATE INDEX "idx_memberships_user_status" ON "memberships" ("user_id", "status");
CREATE INDEX "idx_memberships_facility_status" ON "memberships" ("facility_id", "status");

-- 2.5 slot_bookings
CREATE TABLE "slot_bookings" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "booking_code"    VARCHAR(32) NOT NULL UNIQUE,
  "user_id"         UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "facility_id"     UUID NOT NULL REFERENCES "facilities"("id") ON DELETE RESTRICT,
  "booking_date"    DATE NOT NULL,
  "start_time"      TIME(0) NOT NULL,
  "end_time"        TIME(0) NOT NULL,
  "court_partition"     "court_partition" NOT NULL DEFAULT 'FULL',
  "activity_mode"       "booking_activity_mode" NOT NULL DEFAULT 'REGULAR',
  "pricing_tier_label"  VARCHAR(128),
  "base_fee"            DECIMAL(10, 2),
  "concession_discount" DECIMAL(10, 2),
  "taxable_subtotal"    DECIMAL(10, 2),
  "gst_rate"            DECIMAL(5, 2),
  "gst_mode"            "gst_mode" NOT NULL DEFAULT 'EXCLUSIVE',
  "gst_amount"          DECIMAL(10, 2),
  "security_deposit"    DECIMAL(10, 2),
  "admission_fee"       DECIMAL(10, 2),
  "total_amount"        DECIMAL(10, 2) NOT NULL,
  "total_paid"          DECIMAL(10, 2),
  "status"              "slot_booking_status" NOT NULL DEFAULT 'PENDING_PAYMENT',
  "created_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_slot_bookings_time_range" CHECK ("end_time" > "start_time"),
  CONSTRAINT "chk_slot_bookings_total_amount" CHECK ("total_amount" >= 0),
  CONSTRAINT "chk_slot_bookings_pricing_snapshot" CHECK (
    ("base_fee" IS NULL OR "base_fee" >= 0) AND
    ("concession_discount" IS NULL OR "concession_discount" >= 0) AND
    ("taxable_subtotal" IS NULL OR "taxable_subtotal" >= 0) AND
    ("gst_rate" IS NULL OR ("gst_rate" >= 0 AND "gst_rate" <= 100)) AND
    ("gst_amount" IS NULL OR "gst_amount" >= 0) AND
    ("security_deposit" IS NULL OR "security_deposit" >= 0) AND
    ("admission_fee" IS NULL OR "admission_fee" >= 0) AND
    ("total_paid" IS NULL OR "total_paid" >= 0)
  )
);

CREATE INDEX "idx_slot_bookings_facility_date_status" ON "slot_bookings" ("facility_id", "booking_date", "status");
CREATE INDEX "idx_slot_bookings_user_date" ON "slot_bookings" ("user_id", "booking_date");

-- 2.6 authority_blocks (`internal_reason` strictly omitted from public APIs)
CREATE TABLE "authority_blocks" (
  "id"                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "facility_id"           UUID NOT NULL REFERENCES "facilities"("id") ON DELETE RESTRICT,
  "block_date"            DATE NOT NULL,
  "start_time"            TIME(0) NOT NULL,
  "end_time"              TIME(0) NOT NULL,
  "court_partition"       "court_partition" NOT NULL DEFAULT 'FULL',
  "internal_reason"       TEXT NOT NULL,
  "created_by_officer_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "is_active"             BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_authority_blocks_time_range" CHECK ("end_time" > "start_time")
);

CREATE INDEX "idx_authority_blocks_facility_date_active" ON "authority_blocks" ("facility_id", "block_date", "is_active");

-- 2.7 payments
CREATE TABLE "payments" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "receipt_no"              VARCHAR(48) NOT NULL UNIQUE,
  "member_admin_receipt_no" VARCHAR(16),
  "reference_type"          "payment_reference_type" NOT NULL,
  "reference_id"            UUID NOT NULL,
  "user_id"                 UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "payment_mode"            "payment_mode" NOT NULL,
  "payment_channel"         VARCHAR(32),
  "external_reference_no"   VARCHAR(128),
  "notes"                   TEXT,
  "base_fee"               DECIMAL(10, 2),
  "concession_discount"    DECIMAL(10, 2),
  "taxable_subtotal"       DECIMAL(10, 2),
  "gst_rate"               DECIMAL(5, 2),
  "gst_mode"               "gst_mode" NOT NULL DEFAULT 'EXCLUSIVE',
  "base_amount"            DECIMAL(10, 2) NOT NULL,
  "gst_amount"             DECIMAL(10, 2) NOT NULL,
  "security_deposit"       DECIMAL(10, 2),
  "admission_fee"          DECIMAL(10, 2),
  "total_amount"           DECIMAL(10, 2) NOT NULL,
  "total_paid"             DECIMAL(10, 2),
  "status"                 "payment_status" NOT NULL DEFAULT 'PENDING_RECONCILIATION',
  "recorded_by_officer_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chk_payments_amounts" CHECK (
    "base_amount" >= 0 AND "gst_amount" >= 0 AND
    ("security_deposit" IS NULL OR "security_deposit" >= 0) AND
    ("admission_fee" IS NULL OR "admission_fee" >= 0) AND
    "total_amount" = ("base_amount" + "gst_amount" + COALESCE("security_deposit", 0))
  ),
  CONSTRAINT "chk_payments_pricing_snapshot" CHECK (
    ("base_fee" IS NULL OR "base_fee" >= 0) AND
    ("concession_discount" IS NULL OR "concession_discount" >= 0) AND
    ("taxable_subtotal" IS NULL OR "taxable_subtotal" >= 0) AND
    ("gst_rate" IS NULL OR ("gst_rate" >= 0 AND "gst_rate" <= 100)) AND
    ("total_paid" IS NULL OR "total_paid" >= 0)
  )
);

CREATE INDEX "idx_payments_reference" ON "payments" ("reference_type", "reference_id");
CREATE INDEX "idx_payments_user_status" ON "payments" ("user_id", "status");

-- 2.8 audit_logs (STRICTLY APPEND-ONLY IMMUTABLE LEDGER)
CREATE TABLE "audit_logs" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "officer_id"         UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "action_category"    VARCHAR(64) NOT NULL,
  "action_description" TEXT NOT NULL,
  "target_ref_id"      VARCHAR(64),
  "details"            JSONB NOT NULL DEFAULT '{}'::jsonb,
  "ip_address"         VARCHAR(64) NOT NULL,
  "created_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "idx_audit_logs_officer_created" ON "audit_logs" ("officer_id", "created_at" DESC);
CREATE INDEX "idx_audit_logs_category_created" ON "audit_logs" ("action_category", "created_at" DESC);

-- 2.9 password_reset_tokens (Single-use SHA-256 hashed self-service reset tokens; raw tokens never persisted)
CREATE TABLE "password_reset_tokens" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" VARCHAR(128) NOT NULL UNIQUE,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at"    TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "idx_password_reset_tokens_user_used" ON "password_reset_tokens" ("user_id", "used_at");
CREATE INDEX "idx_password_reset_tokens_expires" ON "password_reset_tokens" ("expires_at");

-- ----------------------------------------------------------------------------
-- 3. AUTOMATIC `updated_at` TRIGGER FOR `users`
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_set_updated_at
BEFORE UPDATE ON "users"
FOR EACH ROW
EXECUTE FUNCTION update_updated_at_column();

-- Permanently lock `users.admin_receipt_no` so it can never be reassigned or modified after creation
CREATE OR REPLACE FUNCTION prevent_admin_receipt_no_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.admin_receipt_no IS DISTINCT FROM NEW.admin_receipt_no THEN
    RAISE EXCEPTION 'SECURITY VIOLATION: users.admin_receipt_no is permanently locked and cannot be modified or reassigned.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_lock_admin_receipt_no
BEFORE UPDATE ON "users"
FOR EACH ROW
EXECUTE FUNCTION prevent_admin_receipt_no_mutation();

CREATE TRIGGER trg_facility_slots_set_updated_at
BEFORE UPDATE ON "facility_slots"
FOR EACH ROW
EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_facility_weekly_blocks_set_updated_at
BEFORE UPDATE ON "facility_weekly_blocks"
FOR EACH ROW
EXECUTE FUNCTION update_updated_at_column();

-- ----------------------------------------------------------------------------
-- 4. IMMUTABLE LOCAL AUDIT LOGGING TRIGGER (`audit_logs` APPEND-ONLY)
--    Blocks UPDATE, DELETE, and TRUNCATE operations at the PostgreSQL kernel level.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'SECURITY VIOLATION: audit_logs is an append-only immutable ledger. Operation % is strictly prohibited.', TG_OP
    USING ERRCODE = '42501',
          HINT = 'Audit records in the Kannur City Police Sports Facilities Management System cannot be modified, deleted, or truncated.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_block_update_delete
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();

CREATE TRIGGER trg_audit_logs_block_truncate
BEFORE TRUNCATE ON "audit_logs"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_audit_log_mutation();

-- ----------------------------------------------------------------------------
-- 5. DETERMINISTIC SEQUENTIAL ID FUNCTIONS (INDIAN GST RULE 46 & MEMBERSHIP PASSES)
--    - `next_gst_receipt_id(p_fy_code)`: produces consecutive FY-scoped 15-char IDs
--      (`KCP-<FY>-000001`, `KCP-<FY>-000002`, ...) resetting cleanly to 000001 each Apr 1 IST.
--    - `next_membership_pass_code()`: produces consecutive pass codes (`KCP-MEM-000001+`).
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION next_gst_receipt_id(p_fy_code VARCHAR(4))
RETURNS VARCHAR(16) AS $$
DECLARE
  v_seq_name TEXT := 'gst_receipt_seq_' || p_fy_code;
  v_next_val BIGINT;
BEGIN
  IF p_fy_code !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'Invalid Indian Financial Year code: %', p_fy_code;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('kcp_gst_receipt_fy_' || p_fy_code));

  IF to_regclass(format('%I', v_seq_name)) IS NULL THEN
    EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I START 1 INCREMENT 1 MINVALUE 1', v_seq_name);
    EXECUTE format(
      $sync$
        SELECT setval(
          %L,
          COALESCE((
            SELECT MAX(substring(code FROM 10)::bigint)
            FROM (
              SELECT booking_code AS code FROM slot_bookings WHERE booking_code ~ ('^KCP-' || %L || '-[0-9]{6,}$')
              UNION ALL
              SELECT receipt_no AS code FROM payments WHERE receipt_no ~ ('^KCP-' || %L || '-[0-9]{6,}$')
            ) existing_fy_codes
          ), 0) + 1,
          false
        )
      $sync$,
      v_seq_name,
      p_fy_code,
      p_fy_code
    );
  END IF;

  EXECUTE format('SELECT nextval(%L)', v_seq_name) INTO v_next_val;
  PERFORM setval('gst_receipt_seq', GREATEST(v_next_val, 1), true);

  RETURN 'KCP-' || p_fy_code || '-' || lpad(v_next_val::text, 6, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION next_membership_pass_code()
RETURNS VARCHAR(16) AS $$
DECLARE
  v_next_val BIGINT;
BEGIN
  SELECT nextval('membership_pass_seq') INTO v_next_val;
  RETURN 'KCP-MEM-' || lpad(v_next_val::text, 6, '0');
END;
$$ LANGUAGE plpgsql;
