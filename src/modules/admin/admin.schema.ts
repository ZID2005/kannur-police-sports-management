import {
  AccountStatus,
  BookingType,
  CourtPartition,
  FacilityCode,
  Gender,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { z } from 'zod';

const timeStringRegex = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const dateStringRegex = /^\d{4}-\d{2}-\d{2}$/;

export const facilityOperationalStatusSchema = z.enum(['ACTIVE', 'MAINTENANCE', 'CLOSED'], {
  errorMap: () => ({
    message: "operational_status must be one of: 'ACTIVE', 'MAINTENANCE', 'CLOSED'.",
  }),
});

export const managedSlotStatusSchema = z.enum(
  ['OPEN', 'BLOCKED_MAINTENANCE', 'RESERVED_DEPARTMENT'],
  {
    errorMap: () => ({
      message:
        "status must be one of: 'OPEN', 'BLOCKED_MAINTENANCE', 'RESERVED_DEPARTMENT'.",
    }),
  }
);

export const facilityBookingModeSchema = z.enum(['HOURLY_SLOTS', 'MONTHLY_MEMBERSHIP_ONLY']);

export const gstModeSchema = z.enum(['EXCLUSIVE', 'INCLUSIVE'], {
  errorMap: () => ({
    message: "gst_mode must be either 'EXCLUSIVE' or 'INCLUSIVE'.",
  }),
});

export const bookingLockModeSchema = z.enum(['EXCLUSIVE', 'SHARED_CAPACITY'], {
  errorMap: () => ({
    message: "booking_lock_mode must be either 'EXCLUSIVE' or 'SHARED_CAPACITY'.",
  }),
});

const nullableRateOverrideField = (fieldName: string) =>
  z
    .union([
      z.null(),
      z.coerce
        .number({ invalid_type_error: `${fieldName} must be a valid number.` })
        .finite(`${fieldName} must be a finite number.`)
        .min(0, `${fieldName} cannot be negative.`)
        .max(500000, `${fieldName} cannot exceed ₹5,00,000.`),
    ])
    .optional();

export const createAuthorityBlockSchema = z
  .object({
    facility_code: z.nativeEnum(FacilityCode, {
      errorMap: () => ({
        message:
          "Invalid facility_code. Expected 'SYNTHETIC_TRACK', 'FOOTBALL_GROUND', 'POLICE_TURF', or 'BADMINTON_COURT'.",
      }),
    }),
    block_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "block_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    start_time: z
      .string({ required_error: 'start_time (HH:MM) is required.' })
      .trim()
      .regex(/^\d{2}:\d{2}$/, "start_time must be in 24-hour 'HH:MM' format."),
    end_time: z
      .string()
      .trim()
      .regex(/^\d{2}:\d{2}$/, "end_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    court_partition: z.nativeEnum(CourtPartition).optional().default(CourtPartition.FULL),
    internal_reason: z
      .string({ required_error: 'internal_reason is required for authority blocks.' })
      .trim()
      .min(1, 'internal_reason cannot be empty.')
      .max(1000, 'internal_reason cannot exceed 1000 characters.'),
    force_override: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.block_date && !data.date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['block_date'],
        message: 'block_date (YYYY-MM-DD) is required.',
      });
    }
  })
  .transform((data) => ({
    facility_code: data.facility_code,
    block_date: (data.block_date ?? data.date) as string,
    start_time: data.start_time,
    end_time: data.end_time,
    court_partition: data.court_partition,
    internal_reason: data.internal_reason,
    force_override: data.force_override,
  }));

export const blockIdParamSchema = z
  .object({
    id: z.string().uuid('Invalid authority block UUID parameter'),
  })
  .strict();

export const userIdParamSchema = z
  .object({
    id: z.string().uuid('Invalid user UUID parameter'),
  })
  .strict();

export const resetUserPasswordParamSchema = z
  .object({
    userId: z.string().uuid('Invalid user UUID parameter'),
  })
  .strict();

export const resetUserPasswordBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500, 'Reset reason cannot exceed 500 characters.')
      .optional(),
  })
  .strict()
  .optional()
  .default({});

export const updateUserStatusSchema = z
  .object({
    account_status: z.nativeEnum(AccountStatus, {
      errorMap: () => ({
        message: "account_status must be one of: 'ACTIVE', 'SUSPENDED', 'BANNED'.",
      }),
    }),
    ban_reason: z
      .string({
        required_error: 'ban_reason is mandatory when updating user account status.',
      })
      .trim()
      .min(1, 'ban_reason cannot be empty.')
      .max(1000, 'ban_reason cannot exceed 1000 characters.'),
  })
  .strict();

export const auditEntityTypeSchema = z.enum(['FACILITY', 'SLOT', 'PAYMENT', 'USER', 'SYSTEM']);

export const adminAuditLogsQuerySchema = z
  .object({
    action_category: z.string().trim().max(64).optional(),
    entity_type: auditEntityTypeSchema.optional(),
    officer_id: z.string().uuid('officer_id must be a valid UUID.').optional(),
    target_ref_id: z.string().trim().max(64).optional(),
    from_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "from_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    to_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "to_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(200).default(50),
    format: z.enum(['json', 'csv']).optional().default('json'),
  })
  .strict();

export const adminPaymentsQuerySchema = z
  .object({
    payment_mode: z.nativeEnum(PaymentMode).optional(),
    reference_type: z.nativeEnum(PaymentReferenceType).optional(),
    status: z
      .enum(['SETTLED', 'COMPLETED', 'PENDING_RECONCILIATION', 'PENDING', 'FAILED', 'REFUNDED'])
      .optional(),
    facility_code: z.string().trim().min(2).max(64).optional(),
    facility: z.string().trim().min(2).max(64).optional(),
    user_category: z.nativeEnum(UserCategory).optional(),
    from_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "from_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    to_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "to_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    search: z.string().trim().max(100).optional(),
    format: z.enum(['json', 'csv']).optional().default('json'),
  })
  .strict()
  .transform((data) => {
    let normalizedStatus: PaymentStatus | undefined;
    if (data.status === 'COMPLETED' || data.status === 'SETTLED') {
      normalizedStatus = PaymentStatus.SETTLED;
    } else if (data.status === 'PENDING' || data.status === 'PENDING_RECONCILIATION') {
      normalizedStatus = PaymentStatus.PENDING_RECONCILIATION;
    } else if (data.status === 'FAILED') {
      normalizedStatus = PaymentStatus.FAILED;
    } else if (data.status === 'REFUNDED') {
      normalizedStatus = PaymentStatus.REFUNDED;
    }

    return {
      payment_mode: data.payment_mode,
      reference_type: data.reference_type,
      status: normalizedStatus,
      facility_code: data.facility_code ?? data.facility,
      user_category: data.user_category,
      from_date: data.from_date,
      to_date: data.to_date,
      search: data.search,
      format: data.format,
    };
  });

export const financialReportQuerySchema = z
  .object({
    from_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "from_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    to_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "to_date must be in 'YYYY-MM-DD' format.")
      .optional(),
    facility_code: z.nativeEnum(FacilityCode).optional(),
    payment_mode: z.nativeEnum(PaymentMode).optional(),
    user_category: z.nativeEnum(UserCategory).optional(),
    format: z.enum(['json', 'csv']).optional().default('json'),
  })
  .strict();

export const adminBookingsQuerySchema = z
  .object({
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    facility_code: z.string().trim().min(2).max(64).optional(),
    status: z.nativeEnum(SlotBookingStatus).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export const adminMembersQuerySchema = z
  .object({
    role: z.enum([UserRole.PUBLIC, UserRole.GOVT_PERSONNEL]).optional(),
    account_status: z.nativeEnum(AccountStatus).optional(),
    gender: z.nativeEnum(Gender).optional(),
    renewal_status: z.enum(['ACTIVE', 'EXPIRING_SOON', 'RENEWAL_NEEDED']).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export const renewMembershipParamSchema = z
  .object({
    membershipId: z.string().uuid('Invalid membership UUID parameter'),
  })
  .strict();

export const renewUserMembershipParamSchema = z
  .object({
    userId: z.string().uuid('Invalid user UUID parameter'),
  })
  .strict();

export const renewMembershipOnSiteSchema = z
  .object({
    payment_method: z.enum(['UPI_ONSITE', 'CASH'], {
      errorMap: () => ({
        message: "payment_method must be either 'UPI_ONSITE' or 'CASH'.",
      }),
    }),
    reference_no: z
      .string()
      .trim()
      .max(120, 'Payment reference number cannot exceed 120 characters.')
      .optional()
      .nullable(),
    notes: z
      .string()
      .trim()
      .max(500, 'Desk notes cannot exceed 500 characters.')
      .optional()
      .nullable(),
    membership_id: z.string().uuid('Invalid membership UUID.').optional(),
  })
  .strict();

/* ============================================================================
 * Facilities & Slot Manager Schemas
 * ========================================================================== */

export const facilityIdParamSchema = z
  .object({
    id: z.string().trim().min(1, 'Facility ID or code is required.').max(64),
  })
  .strict();

export const facilityParamSchema = z
  .object({
    facilityId: z.string().trim().min(1, 'Facility ID or code is required.').max(64),
  })
  .strict();

export const facilitySlotParamsSchema = z
  .object({
    facilityId: z.string().trim().min(1, 'Facility ID or code is required.').max(64),
    slotId: z.string().uuid('Invalid slot UUID parameter.'),
  })
  .strict();

export const facilityWeeklyBlockParamsSchema = z
  .object({
    facilityId: z.string().trim().min(1, 'Facility ID or code is required.').max(64),
    blockId: z.string().uuid('Invalid weekly block UUID parameter.'),
  })
  .strict();

export const adminFacilitiesQuerySchema = z
  .object({
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    status: facilityOperationalStatusSchema.optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export const adminFacilityScheduleQuerySchema = z
  .object({
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
  })
  .strict();

export const createFacilitySchema = z
  .object({
    name: z
      .string({ required_error: 'Facility name is required.' })
      .trim()
      .min(2, 'Facility name must be at least 2 characters.')
      .max(150, 'Facility name cannot exceed 150 characters.'),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(
        /^[A-Z0-9_]{3,40}$/,
        'Facility code must contain 3-40 uppercase letters, numbers, or underscores.'
      )
      .optional(),
    category: z
      .string({ required_error: 'Facility category is required.' })
      .trim()
      .min(2, 'Category must be at least 2 characters.')
      .max(80, 'Category cannot exceed 80 characters.'),
    court_count: z.coerce
      .number()
      .int('Court count must be a whole number.')
      .min(1, 'Court count must be at least 1.')
      .max(100, 'Court count cannot exceed 100.')
      .default(1),
    court_unit_label: z.string().trim().min(1).max(40).optional().default('Courts'),
    operational_status: facilityOperationalStatusSchema.optional().default('ACTIVE'),
    max_capacity_per_slot: z.coerce
      .number()
      .int('Max capacity per slot must be a whole number.')
      .min(1, 'Max capacity per slot must be at least 1.')
      .max(500, 'Max capacity per slot cannot exceed 500.'),
    slot_capacity: z.coerce.number().int().min(1).max(500).optional(),
    operating_start: z
      .string({ required_error: 'operating_start (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "operating_start must be in 24-hour 'HH:MM' format."),
    operating_end: z
      .string({ required_error: 'operating_end (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "operating_end must be in 24-hour 'HH:MM' format."),
    slot_duration_mins: z.coerce
      .number()
      .int()
      .min(15, 'Slot duration must be at least 15 minutes.')
      .max(240, 'Slot duration cannot exceed 240 minutes.')
      .optional()
      .default(60),
    daily_user_hour_cap: z.coerce
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .default(2),
    monthly_member_cap: z.coerce.number().int().min(1).max(5000).nullable().optional(),
    is_partitionable: z.boolean().optional().default(false),
    booking_mode: facilityBookingModeSchema.optional().default('HOURLY_SLOTS'),
    booking_lock_mode: bookingLockModeSchema.optional().default('EXCLUSIVE'),
    gst_mode: gstModeSchema.optional().default('EXCLUSIVE'),
    public_rate: z.coerce
      .number({ required_error: 'Public fee rate is required.' })
      .min(0, 'Public fee rate cannot be negative.')
      .max(500000),
    govt_rate: z.coerce
      .number({ required_error: 'Govt/Police fee rate is required.' })
      .min(0, 'Govt/Police fee rate cannot be negative.')
      .max(500000),
    gst_percent: z.coerce
      .number()
      .min(0, 'GST percentage cannot be negative.')
      .max(100, 'GST percentage cannot exceed 100%.')
      .optional()
      .default(18),
    half_court_public_rate: z.coerce.number().min(0).max(500000).nullable().optional(),
    half_court_govt_rate: z.coerce.number().min(0).max(500000).nullable().optional(),
    description: z.string().trim().max(600).optional().default(''),
  })
  .strict();

export const updateFacilitySchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    category: z.string().trim().min(2).max(80).optional(),
    court_count: z.coerce.number().int().min(1).max(100).optional(),
    court_unit_label: z.string().trim().min(1).max(40).optional(),
    operational_status: facilityOperationalStatusSchema.optional(),
    max_capacity_per_slot: z.coerce.number().int().min(1).max(500).optional(),
    slot_capacity: z.coerce.number().int().min(1).max(500).optional(),
    operating_start: z
      .string()
      .trim()
      .regex(timeStringRegex, "operating_start must be in 24-hour 'HH:MM' format.")
      .optional(),
    operating_end: z
      .string()
      .trim()
      .regex(timeStringRegex, "operating_end must be in 24-hour 'HH:MM' format.")
      .optional(),
    slot_duration_mins: z.coerce.number().int().min(15).max(240).optional(),
    daily_user_hour_cap: z.coerce.number().int().min(1).max(12).optional(),
    monthly_member_cap: z.coerce.number().int().min(1).max(5000).nullable().optional(),
    is_partitionable: z.boolean().optional(),
    booking_mode: facilityBookingModeSchema.optional(),
    booking_lock_mode: bookingLockModeSchema.optional(),
    gst_mode: gstModeSchema.optional(),
    public_rate: z.coerce.number().min(0).max(500000).optional(),
    govt_rate: z.coerce.number().min(0).max(500000).optional(),
    gst_percent: z.coerce
      .number()
      .min(0, 'GST percentage cannot be negative.')
      .max(100, 'GST percentage cannot exceed 100%.')
      .optional(),
    half_court_public_rate: z.coerce.number().min(0).max(500000).nullable().optional(),
    half_court_govt_rate: z.coerce.number().min(0).max(500000).nullable().optional(),
    revision_reason: z.string().trim().max(500).optional(),
    description: z.string().trim().max(600).optional(),
  })
  .strict();

export const tariffRowUpdateSchema = z
  .object({
    id: z.string().uuid('Tariff row id must be a valid UUID.').optional(),
    user_category: z.nativeEnum(UserCategory, {
      errorMap: () => ({
        message: "user_category must be either 'PUBLIC' or 'GOVT_PERSONNEL'.",
      }),
    }),
    booking_type: z.nativeEnum(BookingType, {
      errorMap: () => ({
        message: "booking_type must be one of: 'MONTHLY_PASS', 'FULL_COURT', 'HALF_COURT'.",
      }),
    }),
    base_price: z.coerce
      .number({ required_error: 'base_price is required.' })
      .finite('base_price must be a finite number.')
      .min(0, 'Base fee cannot be negative.')
      .max(500000, 'Base fee cannot exceed ₹5,00,000.'),
    gst_percent: z.coerce
      .number({ required_error: 'gst_percent is required.' })
      .finite('gst_percent must be a finite number.')
      .min(0, 'GST percentage cannot be negative.')
      .max(100, 'GST percentage cannot exceed 100%.'),
    is_active: z.boolean().optional().default(true),
  })
  .strict();

export const updateFacilityTariffsSchema = z
  .object({
    tariffs: z
      .array(tariffRowUpdateSchema)
      .min(1, 'At least one tariff row must be provided.')
      .max(12, 'Cannot update more than 12 tariff rows in a single request.')
      .optional(),
    gst_mode: gstModeSchema.optional(),
    revision_reason: z
      .string()
      .trim()
      .max(500, 'Revision reason cannot exceed 500 characters.')
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if ((!data.tariffs || data.tariffs.length === 0) && data.gst_mode === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tariffs'],
        message: 'Provide at least one tariff row or a gst_mode update.',
      });
      return;
    }
    const seen = new Set<string>();
    (data.tariffs ?? []).forEach((row, index) => {
      const key = `${row.user_category}|${row.booking_type}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tariffs', index],
          message: `Duplicate tariff entry for ${row.user_category} / ${row.booking_type}.`,
        });
      }
      seen.add(key);
    });
  });

export const updateFacilityStatusSchema = z
  .object({
    operational_status: facilityOperationalStatusSchema,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const createFacilitySlotSchema = z
  .object({
    start_time: z
      .string({ required_error: 'start_time (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "start_time must be in 24-hour 'HH:MM' format."),
    end_time: z
      .string({ required_error: 'end_time (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "end_time must be in 24-hour 'HH:MM' format."),
    max_capacity: z.coerce
      .number()
      .int('max_capacity must be a whole number.')
      .min(1, 'max_capacity must be at least 1.')
      .max(500, 'max_capacity cannot exceed 500.')
      .optional(),
    slot_date: z
      .string()
      .trim()
      .regex(dateStringRegex, "slot_date must be in 'YYYY-MM-DD' format.")
      .nullable()
      .optional(),
    status: managedSlotStatusSchema.optional().default('OPEN'),
    block_reason: z.string().trim().max(500).nullable().optional(),
    court_partition: z.nativeEnum(CourtPartition).optional().default(CourtPartition.FULL),
    pricing_tier_label: z
      .union([
        z.null(),
        z
          .string()
          .trim()
          .min(2, 'pricing_tier_label must be between 2 and 64 characters.')
          .max(64, 'pricing_tier_label must be between 2 and 64 characters.'),
      ])
      .optional(),
    public_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'public_rate_override must be a valid number.' })
          .finite('public_rate_override must be a finite number.')
          .min(0, 'public_rate_override cannot be negative.')
          .max(500000, 'public_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    govt_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'govt_rate_override must be a valid number.' })
          .finite('govt_rate_override must be a finite number.')
          .min(0, 'govt_rate_override cannot be negative.')
          .max(500000, 'govt_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_public_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_public_override must be a valid number.' })
          .finite('half_court_public_override must be a finite number.')
          .min(0, 'half_court_public_override cannot be negative.')
          .max(500000, 'half_court_public_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_govt_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_govt_override must be a valid number.' })
          .finite('half_court_govt_override must be a finite number.')
          .min(0, 'half_court_govt_override cannot be negative.')
          .max(500000, 'half_court_govt_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    weekend_public_rate_override: nullableRateOverrideField('weekend_public_rate_override'),
    weekend_govt_rate_override: nullableRateOverrideField('weekend_govt_rate_override'),
    weekend_half_court_public_override: nullableRateOverrideField(
      'weekend_half_court_public_override'
    ),
    weekend_half_court_govt_override: nullableRateOverrideField(
      'weekend_half_court_govt_override'
    ),
    revision_reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const updateFacilitySlotSchema = z
  .object({
    start_time: z
      .string()
      .trim()
      .regex(timeStringRegex, "start_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    end_time: z
      .string()
      .trim()
      .regex(timeStringRegex, "end_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    max_capacity: z.coerce.number().int().min(1).max(500).optional(),
    status: managedSlotStatusSchema.optional(),
    block_reason: z.string().trim().max(500).nullable().optional(),
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    pricing_tier_label: z
      .union([
        z.null(),
        z
          .string()
          .trim()
          .min(2, 'pricing_tier_label must be between 2 and 64 characters.')
          .max(64, 'pricing_tier_label must be between 2 and 64 characters.'),
      ])
      .optional(),
    public_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'public_rate_override must be a valid number.' })
          .finite('public_rate_override must be a finite number.')
          .min(0, 'public_rate_override cannot be negative.')
          .max(500000, 'public_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    govt_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'govt_rate_override must be a valid number.' })
          .finite('govt_rate_override must be a finite number.')
          .min(0, 'govt_rate_override cannot be negative.')
          .max(500000, 'govt_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_public_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_public_override must be a valid number.' })
          .finite('half_court_public_override must be a finite number.')
          .min(0, 'half_court_public_override cannot be negative.')
          .max(500000, 'half_court_public_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_govt_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_govt_override must be a valid number.' })
          .finite('half_court_govt_override must be a finite number.')
          .min(0, 'half_court_govt_override cannot be negative.')
          .max(500000, 'half_court_govt_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    weekend_public_rate_override: nullableRateOverrideField('weekend_public_rate_override'),
    weekend_govt_rate_override: nullableRateOverrideField('weekend_govt_rate_override'),
    weekend_half_court_public_override: nullableRateOverrideField(
      'weekend_half_court_public_override'
    ),
    weekend_half_court_govt_override: nullableRateOverrideField(
      'weekend_half_court_govt_override'
    ),
    reset_to_base: z.boolean().optional(),
    revision_reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const slotTimeBandSchema = z.enum(['MORNING', 'AFTERNOON', 'EVENING', 'ALL'], {
  errorMap: () => ({
    message: "time_band must be one of: 'MORNING', 'AFTERNOON', 'EVENING', 'ALL'.",
  }),
});

export const bulkUpdateSlotPricingSchema = z
  .object({
    slot_ids: z
      .array(z.string().uuid('Each slot_id must be a valid UUID.'))
      .min(1)
      .max(200, 'slot_ids cannot exceed 200 entries.')
      .optional(),
    time_band: slotTimeBandSchema.optional(),
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    reset_to_base: z.boolean().optional().default(false),
    pricing_tier_label: z
      .union([
        z.null(),
        z
          .string()
          .trim()
          .min(2, 'pricing_tier_label must be between 2 and 64 characters.')
          .max(64, 'pricing_tier_label must be between 2 and 64 characters.'),
      ])
      .optional(),
    public_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'public_rate_override must be a valid number.' })
          .finite('public_rate_override must be a finite number.')
          .min(0, 'public_rate_override cannot be negative.')
          .max(500000, 'public_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    govt_rate_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'govt_rate_override must be a valid number.' })
          .finite('govt_rate_override must be a finite number.')
          .min(0, 'govt_rate_override cannot be negative.')
          .max(500000, 'govt_rate_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_public_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_public_override must be a valid number.' })
          .finite('half_court_public_override must be a finite number.')
          .min(0, 'half_court_public_override cannot be negative.')
          .max(500000, 'half_court_public_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    half_court_govt_override: z
      .union([
        z.null(),
        z.coerce
          .number({ invalid_type_error: 'half_court_govt_override must be a valid number.' })
          .finite('half_court_govt_override must be a finite number.')
          .min(0, 'half_court_govt_override cannot be negative.')
          .max(500000, 'half_court_govt_override cannot exceed ₹5,00,000.'),
      ])
      .optional(),
    weekend_public_rate_override: nullableRateOverrideField('weekend_public_rate_override'),
    weekend_govt_rate_override: nullableRateOverrideField('weekend_govt_rate_override'),
    weekend_half_court_public_override: nullableRateOverrideField(
      'weekend_half_court_public_override'
    ),
    weekend_half_court_govt_override: nullableRateOverrideField(
      'weekend_half_court_govt_override'
    ),
    revision_reason: z
      .string()
      .trim()
      .max(500, 'Revision reason cannot exceed 500 characters.')
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if ((!data.slot_ids || data.slot_ids.length === 0) && !data.time_band) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['slot_ids'],
        message: 'Provide either slot_ids or time_band (MORNING, AFTERNOON, EVENING, ALL).',
      });
    }
    if (
      !data.reset_to_base &&
      data.pricing_tier_label === undefined &&
      data.public_rate_override === undefined &&
      data.govt_rate_override === undefined &&
      data.half_court_public_override === undefined &&
      data.half_court_govt_override === undefined &&
      data.weekend_public_rate_override === undefined &&
      data.weekend_govt_rate_override === undefined &&
      data.weekend_half_court_public_override === undefined &&
      data.weekend_half_court_govt_override === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['public_rate_override'],
        message:
          'Provide at least one pricing override field, a pricing_tier_label, or set reset_to_base: true.',
      });
    }
  });

export const createWeeklyBlockSchema = z
  .object({
    day_of_week: z.coerce
      .number({ required_error: 'day_of_week (0=Sun..6=Sat) is required.' })
      .int('day_of_week must be an integer between 0 and 6.')
      .min(0, 'day_of_week must be between 0 (Sunday) and 6 (Saturday).')
      .max(6, 'day_of_week must be between 0 (Sunday) and 6 (Saturday).'),
    start_time: z
      .string({ required_error: 'start_time (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "start_time must be in 24-hour 'HH:MM' format."),
    end_time: z
      .string({ required_error: 'end_time (HH:MM) is required.' })
      .trim()
      .regex(timeStringRegex, "end_time must be in 24-hour 'HH:MM' format."),
    public_label: z
      .string({ required_error: 'public_label is required.' })
      .trim()
      .min(2, 'public_label must be at least 2 characters.')
      .max(255, 'public_label cannot exceed 255 characters.'),
    is_active: z.boolean().optional().default(true),
  })
  .strict();

export const updateWeeklyBlockSchema = z
  .object({
    day_of_week: z.coerce.number().int().min(0).max(6).optional(),
    start_time: z
      .string()
      .trim()
      .regex(timeStringRegex, "start_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    end_time: z
      .string()
      .trim()
      .regex(timeStringRegex, "end_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    public_label: z.string().trim().min(2).max(255).optional(),
    is_active: z.boolean().optional(),
  })
  .strict();

export const toggleSlotBlockSchema = z
  .object({
    blocked: z.boolean({ required_error: "'blocked' boolean flag is required." }),
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
    block_status: z
      .enum(['BLOCKED_MAINTENANCE', 'RESERVED_DEPARTMENT'])
      .optional()
      .default('BLOCKED_MAINTENANCE'),
    reason: z.string().trim().max(500).optional(),
    force_override: z.boolean().optional().default(false),
  })
  .strict();

export const deleteSlotQuerySchema = z
  .object({
    date: z
      .string()
      .trim()
      .regex(dateStringRegex, "date must be in 'YYYY-MM-DD' format.")
      .optional(),
  })
  .strict();

export const adminVerifyPassQuerySchema = z
  .object({
    token: z.string().trim().max(2048, 'QR token is too long.').optional(),
    code: z.string().trim().max(64, 'Pass code cannot exceed 64 characters.').optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasToken = Boolean(data.token && data.token.length > 0);
    const hasCode = Boolean(data.code && data.code.length > 0);
    if (!hasToken && !hasCode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['token'],
        message: 'Provide either a signed QR token (?token=...) or a membership pass code (?code=...).',
      });
    }
  });

/* ============================================================================
 * Staff Admin Officer PEN Verification Approval Schemas
 * ========================================================================== */

export const adminApprovalsQuerySchema = z
  .object({
    status: z
      .preprocess(
        (val) => (typeof val === 'string' ? val.trim().toUpperCase() : val),
        z.enum(['PENDING', 'APPROVED', 'DECLINED', 'ALL'], {
          errorMap: () => ({
            message: "status must be one of: 'PENDING', 'APPROVED', 'DECLINED', 'ALL'.",
          }),
        })
      )
      .optional()
      .default('PENDING'),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export const approvalUserIdParamSchema = z
  .object({
    userId: z.string().uuid('Invalid user UUID parameter'),
  })
  .strict();

export const approveOfficerBodySchema = z
  .object({
    note: z
      .string()
      .trim()
      .max(500, 'Verification note cannot exceed 500 characters.')
      .optional()
      .nullable(),
  })
  .strict()
  .optional()
  .default({});

export const declineOfficerBodySchema = z
  .object({
    note: z
      .string()
      .trim()
      .max(500, 'Decline reason cannot exceed 500 characters.')
      .optional()
      .nullable(),
    reason: z
      .string()
      .trim()
      .max(500, 'Decline reason cannot exceed 500 characters.')
      .optional()
      .nullable(),
  })
  .strict()
  .optional()
  .default({});

export const revokeOfficerBodySchema = z
  .object({
    targetStatus: z
      .preprocess(
        (val) => (typeof val === 'string' ? val.trim().toUpperCase() : val),
        z.enum(['NONE', 'DECLINED'])
      )
      .optional(),
    status: z
      .preprocess(
        (val) => (typeof val === 'string' ? val.trim().toUpperCase() : val),
        z.enum(['NONE', 'DECLINED'])
      )
      .optional(),
    note: z
      .string()
      .trim()
      .max(500, 'Revocation note cannot exceed 500 characters.')
      .optional()
      .nullable(),
    reason: z
      .string()
      .trim()
      .max(500, 'Revocation reason cannot exceed 500 characters.')
      .optional()
      .nullable(),
  })
  .strict()
  .optional()
  .default({});

export type CreateAuthorityBlockInput = z.infer<typeof createAuthorityBlockSchema>;
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;
export type AdminAuditLogsQuery = z.infer<typeof adminAuditLogsQuerySchema>;
export type AdminPaymentsQuery = z.infer<typeof adminPaymentsQuerySchema>;
export type FinancialReportQuery = z.infer<typeof financialReportQuerySchema>;
export type AdminBookingsQuery = z.infer<typeof adminBookingsQuerySchema>;
export type AdminMembersQuery = z.infer<typeof adminMembersQuerySchema>;
export type AdminFacilitiesQuery = z.infer<typeof adminFacilitiesQuerySchema>;
export type AdminFacilityScheduleQuery = z.infer<typeof adminFacilityScheduleQuerySchema>;
export type CreateFacilityInput = z.infer<typeof createFacilitySchema>;
export type UpdateFacilityInput = z.infer<typeof updateFacilitySchema>;
export type UpdateFacilityStatusInput = z.infer<typeof updateFacilityStatusSchema>;
export type TariffRowUpdateInput = z.infer<typeof tariffRowUpdateSchema>;
export type UpdateFacilityTariffsInput = z.infer<typeof updateFacilityTariffsSchema>;
export type CreateFacilitySlotInput = z.infer<typeof createFacilitySlotSchema>;
export type UpdateFacilitySlotInput = z.infer<typeof updateFacilitySlotSchema>;
export type BulkUpdateSlotPricingInput = z.infer<typeof bulkUpdateSlotPricingSchema>;
export type ToggleSlotBlockInput = z.infer<typeof toggleSlotBlockSchema>;
export type DeleteSlotQuery = z.infer<typeof deleteSlotQuerySchema>;
export type CreateWeeklyBlockInput = z.infer<typeof createWeeklyBlockSchema>;
export type UpdateWeeklyBlockInput = z.infer<typeof updateWeeklyBlockSchema>;
export type ResetUserPasswordInput = z.infer<typeof resetUserPasswordBodySchema>;
export type RenewMembershipOnSiteInput = z.infer<typeof renewMembershipOnSiteSchema>;
export type AdminVerifyPassQuery = z.infer<typeof adminVerifyPassQuerySchema>;
export type AdminApprovalsQuery = z.infer<typeof adminApprovalsQuerySchema>;
export type ApproveOfficerInput = z.infer<typeof approveOfficerBodySchema>;
export type DeclineOfficerInput = z.infer<typeof declineOfficerBodySchema>;
export type RevokeOfficerInput = z.infer<typeof revokeOfficerBodySchema>;
