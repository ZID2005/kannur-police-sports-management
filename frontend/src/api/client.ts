/**
 * Typed API client for the Kannur City Police Sports Facilities Management System.
 * Configured with `credentials: 'include'` for the HTTP-only `kcp_session` cookie.
 */

export type BackendUserRole = 'PUBLIC' | 'GOVT_PERSONNEL' | 'STAFF_ADMIN';
export type BackendAccountStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED';
export type BackendGovtVerificationStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'DECLINED';
export type BackendGender = 'MALE' | 'FEMALE' | 'TRANSGENDER';
export type CoreFacilityCode =
  | 'SYNTHETIC_TRACK'
  | 'FOOTBALL_GROUND'
  | 'POLICE_TURF'
  | 'BADMINTON_COURT';
export type BackendFacilityCode = CoreFacilityCode | (string & {});
export type BackendCourtPartition = 'FULL' | 'HALF_A' | 'HALF_B';
export type BackendSessionWindow = 'MORNING' | 'EVENING' | 'BOTH';
export type BackendMembershipStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED_UNPAID'
  | 'ACTIVE'
  | 'REJECTED'
  | 'EXPIRED'
  | 'SUSPENDED';
export type BackendRenewalStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'RENEWAL_NEEDED';
export type BackendOnSitePaymentMethod = 'UPI_ONSITE' | 'CASH';
export type BackendSlotBookingStatus =
  | 'PENDING_PAYMENT'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'REFUNDED';
export type BackendPaymentMode = 'ONLINE_GATEWAY' | 'OFFICE_RECEIPT';
export type BackendPaymentReferenceType = 'MEMBERSHIP' | 'SLOT_BOOKING';
export type BackendPaymentStatus =
  | 'SETTLED'
  | 'PENDING_RECONCILIATION'
  | 'FAILED'
  | 'REFUNDED';
export type BackendRefundStatus =
  | 'NONE'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED'
  | 'REFUND_FAILED'
  | 'PENDING'
  | 'PROCESSED'
  | 'FAILED';

export type BackendNotificationType =
  | 'REFUND_PROCESSED'
  | 'REFUND_INITIATED'
  | 'REFUND_FAILED'
  | 'PEN_APPROVED'
  | 'PEN_REJECTED'
  | 'BOOKING_CANCELLED_BY_ADMIN';

export interface ApiUserNotification {
  id: string;
  type: BackendNotificationType;
  category: 'REFUND' | 'PEN_VERIFICATION' | 'BOOKING';
  title: string;
  message: string;
  amount: string | null;
  bookingCode: string | null;
  refundId: string | null;
  paymentId: string | null;
  refundStatus: string | null;
  timestamp: string;
  read: boolean;
  link: string;
}

export interface ApiUserNotificationsResponse {
  unreadCount: number;
  lastReadAt: string | null;
  notifications: ApiUserNotification[];
}
export type BackendAuditEntityType = 'FACILITY' | 'SLOT' | 'PAYMENT' | 'USER' | 'SYSTEM';

export type FacilityOperationalStatus = 'ACTIVE' | 'MAINTENANCE' | 'CLOSED';
export type ManagedSlotStatus = 'OPEN' | 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT';
export type EffectiveSlotStatus =
  | 'OPEN'
  | 'FULL'
  | 'BLOCKED_MAINTENANCE'
  | 'RESERVED_DEPARTMENT';
export type FacilityBookingMode = 'HOURLY_SLOTS' | 'MONTHLY_MEMBERSHIP_ONLY';
export type BackendGstMode = 'EXCLUSIVE' | 'INCLUSIVE';
export type BackendBookingLockMode = 'EXCLUSIVE' | 'SHARED_CAPACITY';
export type BackendBookingType =
  | 'MONTHLY_PASS'
  | 'SIX_MONTH_PASS'
  | 'FULL_COURT'
  | 'HALF_COURT'
  | 'ATHLETIC_MEET'
  | 'TOURNAMENT_HIRE'
  | 'ADMISSION_FEE';
export type BackendBookingActivityMode =
  | 'REGULAR'
  | 'ATHLETIC_MEET'
  | 'TRACK_CHECKIN'
  | 'TOURNAMENT_HIRE';

export interface ApiFacilityWeeklyBlock {
  id: string;
  facility_id?: string;
  day_of_week: number;
  day_label?: string;
  start_time: string;
  end_time: string;
  public_label: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ApiHourlyPricingSegment {
  start_time: string;
  end_time: string;
  rate: string;
  standard_public_rate: string;
  pricing_tier_label: string;
  is_weekend_rate: boolean;
}

export interface MemberOnboardingFields {
  gender?: BackendGender | null;
  date_of_birth?: string | null;
  parent_name?: string | null;
  present_address?: string | null;
  city_locality?: string | null;
  pin_code?: string | null;
  permanent_address?: string | null;
  designation?: string | null;
  office_address?: string | null;
  track_purpose?: string | null;
  is_registered_sportsperson?: boolean;
  sport_discipline?: string | null;
  association_details?: string | null;
}

export interface AuthUser extends MemberOnboardingFields {
  id: string;
  username: string;
  full_name: string;
  email: string | null;
  role: BackendUserRole;
  account_status: BackendAccountStatus;
  govtVerificationStatus?: BackendGovtVerificationStatus;
  penNumber?: string | null;
  govtDepartment?: string | null;
  govtReviewNote?: string | null;
  profile_photo_url: string | null;
  photo_data_url?: string | null;
  must_change_password?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ApiPendingIdCardSave {
  membership_id: string;
  pass_code: string;
}

export interface ApiRecoveryConfig {
  smtp_enabled: boolean;
  desk_phone: string;
  desk_hours: string;
}

export interface ApiAdminResetPasswordResponse {
  user: AuthUser;
  temporary_password: string;
}

export interface ApiFacilityTariff {
  id: string;
  user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
  booking_type: BackendBookingType;
  base_price: string;
  standard_base_price?: string;
  concession_discount?: string;
  concession_percent?: number;
  taxable_subtotal?: string;
  gst_percent: string;
  gst_mode?: BackendGstMode;
  gst_amount: string;
  total_price: string;
  is_active: boolean;
}

export interface ApiFacility {
  id: string;
  code: BackendFacilityCode;
  name: string;
  category?: string | null;
  court_count?: number | null;
  court_unit_label?: string | null;
  operational_status?: FacilityOperationalStatus;
  max_capacity_per_slot?: number | null;
  slot_capacity?: number;
  gst_mode?: BackendGstMode;
  booking_lock_mode?: BackendBookingLockMode;
  weekly_blocks?: ApiFacilityWeeklyBlock[];
  description?: string | null;
  operating_start: string;
  operating_end: string;
  slot_duration_mins: number;
  daily_user_hour_cap: number;
  monthly_member_cap: number | null;
  is_partitionable: boolean;
  booking_mode: FacilityBookingMode;
  partition_rules: {
    is_partitionable: boolean;
    supported_partitions: BackendCourtPartition[];
    rule_summary: string;
  };
  user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
  tariffs: ApiFacilityTariff[];
}

export type PublicSlotOperationalStatus =
  | 'OPEN'
  | 'BOOKED'
  | 'HELD'
  | 'PAST'
  | 'BLOCKED_MAINTENANCE'
  | 'RESERVED_DEPARTMENT'
  | 'FACILITY_MAINTENANCE'
  | 'FACILITY_CLOSED';

export interface ApiPublicSlotPartition {
  partition: BackendCourtPartition;
  status: 'AVAILABLE' | 'ALREADY_BOOKED' | 'PAST';
  is_past?: boolean;
  operational_status?: PublicSlotOperationalStatus;
  operational_label?: string | null;
  operational_reason?: string | null;
}

export interface ApiPublicSlot {
  id?: string;
  start_time: string;
  end_time: string;
  status: 'AVAILABLE' | 'ALREADY_BOOKED' | 'PAST';
  is_past?: boolean;
  is_available?: boolean;
  operational_status?: PublicSlotOperationalStatus;
  operational_label?: string | null;
  operational_reason?: string | null;
  is_weekly_block?: boolean;
  weekly_block_label?: string | null;
  booking_lock_mode?: BackendBookingLockMode;
  max_capacity?: number;
  booked_count?: number;
  enrolled_count?: number;
  remaining_capacity?: number;
  restricted_to_role?: BackendUserRole | null;
  min_batch_members?: number | null;
  gst_mode?: BackendGstMode;
  day_type?: 'WEEKDAY' | 'WEEKEND';
  has_weekend_override?: boolean;
  is_weekend_rate_applied?: boolean;
  pricing_tier_label?: string | null;
  is_custom_slot_price?: boolean;
  effective_public_rate?: number;
  effective_govt_rate?: number;
  is_govt_rate_auto_derived?: boolean;
  effective_gst_percent?: number;
  effective_govt_gst_percent?: number;
  effective_half_court_public_rate?: number | null;
  effective_half_court_govt_rate?: number | null;
  is_half_court_govt_auto_derived?: boolean;
  effective_half_court_gst_percent?: number | null;
  effective_half_court_govt_gst_percent?: number | null;
  partitions: Record<string, ApiPublicSlotPartition>;
}

export interface ApiPublicSlotsResponse {
  facility: {
    id: string;
    code: BackendFacilityCode;
    name: string;
    category?: string | null;
    court_count?: number | null;
    operational_status?: FacilityOperationalStatus;
    gst_mode?: BackendGstMode;
    booking_lock_mode?: BackendBookingLockMode;
    slot_capacity?: number;
    booking_mode?: FacilityBookingMode;
    description?: string | null;
    is_partitionable: boolean;
    operating_start: string;
    operating_end: string;
    slot_duration_mins: number;
    daily_user_hour_cap: number;
  };
  date: string;
  day_of_week?: number;
  is_weekend?: boolean;
  is_past_date?: boolean;
  server_ist_date?: string;
  server_ist_minutes?: number;
  athletic_meet_scheduled?: boolean;
  athletic_meet_advisory?: string | null;
  user_badminton_admission_paid?: boolean;
  tournament_bookings_count?: number;
  tournament_booked_windows?: Array<{ start_time: string; end_time: string }>;
  slots: ApiPublicSlot[];
}

export type AvailabilityDayStatus = 'OPEN' | 'FILLING_FAST' | 'FULL' | 'UNAVAILABLE';

export interface ApiFacilityAvailabilityDay {
  date: string;
  open_slots: number;
  total_slots: number;
  status: AvailabilityDayStatus;
}

export interface ApiFacilityAvailabilitySummaryResponse {
  facility: {
    id: string;
    code: BackendFacilityCode;
    name: string;
    operational_status: FacilityOperationalStatus;
    booking_mode: FacilityBookingMode;
  };
  start_date: string;
  days: number;
  summary: ApiFacilityAvailabilityDay[];
}

export interface ApiAdminSlotPartition {
  partition: BackendCourtPartition;
  status: 'AVAILABLE' | 'BOOKED' | 'AUTHORITY_BLOCKED';
  block_id?: string;
  blocked_partition?: BackendCourtPartition;
  internal_reason?: string;
  created_by_officer?: {
    id: string;
    username: string;
    full_name: string;
  } | null;
  booking_id?: string;
  booking_code?: string;
  booking_status?: BackendSlotBookingStatus;
  booked_partition?: BackendCourtPartition;
  user_full_name?: string | null;
  user?: {
    id: string;
    username: string;
    full_name: string;
    role: BackendUserRole;
  } | null;
}

export interface ApiAdminSlot {
  start_time: string;
  end_time: string;
  status: 'AVAILABLE' | 'BOOKED' | 'AUTHORITY_BLOCKED';
  internal_reason: string | null;
  booking_code: string | null;
  user_full_name: string | null;
  partitions: Record<string, ApiAdminSlotPartition>;
}

export interface ApiAdminSlotsResponse {
  facility: ApiPublicSlotsResponse['facility'];
  date: string;
  slots: ApiAdminSlot[];
}

export interface ApiManagedSlotBookingSummary {
  id: string;
  booking_code: string;
  member_name: string;
  member_username: string;
  court_partition: BackendCourtPartition;
  status: BackendSlotBookingStatus;
}

export interface ApiManagedSlot {
  id: string;
  facility_id: string;
  slot_date: string | null;
  start_time: string;
  end_time: string;
  max_capacity: number;
  booked_count: number;
  active_bookings_count: number;
  status: EffectiveSlotStatus;
  base_status: ManagedSlotStatus;
  block_reason: string | null;
  block_id: string | null;
  is_weekly_block?: boolean;
  weekly_block_id?: string | null;
  weekly_block_label?: string | null;
  court_partition: BackendCourtPartition;
  restricted_to_role?: BackendUserRole | null;
  min_batch_members?: number | null;
  pricing_tier_label: string | null;
  is_custom_slot_price: boolean;
  gst_mode?: BackendGstMode;
  public_rate_override: number | null;
  govt_rate_override: number | null;
  half_court_public_override: number | null;
  half_court_govt_override: number | null;
  weekend_public_rate_override?: number | null;
  weekend_govt_rate_override?: number | null;
  weekend_half_court_public_override?: number | null;
  weekend_half_court_govt_override?: number | null;
  has_weekend_override?: boolean;
  is_weekend_rate_applied?: boolean;
  day_type?: 'WEEKDAY' | 'WEEKEND';
  effective_public_rate: number;
  effective_govt_rate: number;
  is_govt_rate_auto_derived: boolean;
  effective_gst_percent: number;
  effective_govt_gst_percent: number;
  effective_half_court_public_rate: number | null;
  effective_half_court_govt_rate: number | null;
  is_half_court_govt_auto_derived: boolean;
  effective_half_court_gst_percent: number | null;
  effective_half_court_govt_gst_percent: number | null;
  weekday_effective_public_rate?: number;
  weekday_effective_govt_rate?: number;
  weekday_effective_half_court_public_rate?: number | null;
  weekday_effective_half_court_govt_rate?: number | null;
  effective_weekend_public_rate?: number;
  effective_weekend_govt_rate?: number;
  is_weekend_govt_rate_auto_derived?: boolean;
  effective_weekend_half_court_public_rate?: number | null;
  effective_weekend_half_court_govt_rate?: number | null;
  is_weekend_half_court_govt_auto_derived?: boolean;
  bookings: ApiManagedSlotBookingSummary[];
}

export interface ApiAdminTariffRow {
  id: string;
  facility_id: string;
  user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
  booking_type: BackendBookingType;
  base_price: number;
  taxable_subtotal?: number;
  gst_percent: number;
  gst_mode?: BackendGstMode;
  gst_amount: number;
  total_price: number;
  is_active: boolean;
  updated_at?: string;
}

export interface ApiAdminTariffChange {
  user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
  booking_type: BackendBookingType;
  old_base_price: number | null;
  new_base_price: number;
  old_gst_percent: number | null;
  new_gst_percent: number;
  old_is_active: boolean | null;
  new_is_active: boolean;
}

export interface ApiAdminTariffTierDiff {
  booking_type: BackendBookingType;
  old_public_rate: number | null;
  new_public_rate: number | null;
  old_govt_rate: number | null;
  new_govt_rate: number | null;
  old_gst_percent: number | null;
  new_gst_percent: number | null;
}

export interface ApiAdminFacilityPricing {
  unit: 'per_hour' | 'per_month' | 'per_6_months' | 'per_slot';
  gst_percent: number;
  gst_mode?: BackendGstMode;
  half_court_gst_percent?: number | null;
  public_rate: number;
  govt_rate: number;
  half_court_public_rate: number | null;
  half_court_govt_rate: number | null;
  monthly_public_rate?: number | null;
  monthly_govt_rate?: number | null;
  six_month_public_rate?: number | null;
  six_month_govt_rate?: number | null;
  athletic_meet_public_rate?: number | null;
  athletic_meet_govt_rate?: number | null;
  admission_fee_public_rate?: number | null;
  admission_fee_govt_rate?: number | null;
  tournament_public_rate?: number | null;
  tournament_govt_rate?: number | null;
}

export interface ApiAdminFacilityStats {
  total_slots: number;
  open_slots: number;
  full_slots: number;
  blocked_slots: number;
  active_bookings_count: number;
  occupied_slots: number;
  utilization_rate: number;
}

export interface ApiAdminFacility {
  id: string;
  code: string;
  name: string;
  category: string;
  court_count: number;
  court_unit_label: string;
  operational_status: FacilityOperationalStatus;
  max_capacity_per_slot: number;
  slot_capacity?: number;
  gst_mode?: BackendGstMode;
  booking_lock_mode?: BackendBookingLockMode;
  operating_start: string;
  operating_end: string;
  slot_duration_mins: number;
  daily_user_hour_cap: number;
  monthly_member_cap: number | null;
  is_partitionable: boolean;
  booking_mode: FacilityBookingMode;
  description: string;
  pricing: ApiAdminFacilityPricing;
  tariffs?: ApiAdminTariffRow[];
  weekly_blocks?: ApiFacilityWeeklyBlock[];
  is_weekend_date?: boolean;
  stats: ApiAdminFacilityStats;
  slots: ApiManagedSlot[];
}

export interface ApiFacilityTariffsResponse {
  facility: {
    id: string;
    code: string;
    name: string;
    category: string;
    operational_status: FacilityOperationalStatus;
    gst_mode?: BackendGstMode;
    is_partitionable: boolean;
    booking_mode: FacilityBookingMode;
  };
  pricing: ApiAdminFacilityPricing;
  tariffs: ApiAdminTariffRow[];
}

export interface UpdateFacilityTariffsPayload {
  tariffs?: Array<{
    id?: string;
    user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
    booking_type: BackendBookingType;
    base_price: number;
    gst_percent: number;
    is_active?: boolean;
  }>;
  gst_mode?: BackendGstMode;
  revision_reason?: string;
}

export interface UpdateFacilityTariffsResponse {
  facility: ApiAdminFacility;
  pricing: ApiAdminFacilityPricing;
  tariffs: ApiAdminTariffRow[];
  changes: ApiAdminTariffChange[];
  tier_diffs: ApiAdminTariffTierDiff[];
  revision_reason: string | null;
}

export interface ApiAdminFacilitiesResponse {
  date: string;
  summary: {
    total_facilities: number;
    active_facilities: number;
    maintenance_facilities: number;
    closed_facilities: number;
    total_courts: number;
    active_courts: number;
    total_slots_today: number;
    booked_or_blocked_slots_today: number;
    slot_utilization_rate: number;
  };
  facilities: ApiAdminFacility[];
}

export interface CreateFacilityPayload {
  name: string;
  code?: string;
  category: string;
  court_count: number;
  court_unit_label?: string;
  operational_status?: FacilityOperationalStatus;
  max_capacity_per_slot: number;
  slot_capacity?: number;
  operating_start: string;
  operating_end: string;
  slot_duration_mins?: number;
  daily_user_hour_cap?: number;
  monthly_member_cap?: number | null;
  is_partitionable?: boolean;
  booking_mode?: FacilityBookingMode;
  booking_lock_mode?: BackendBookingLockMode;
  gst_mode?: BackendGstMode;
  public_rate: number;
  govt_rate: number;
  gst_percent?: number;
  half_court_public_rate?: number | null;
  half_court_govt_rate?: number | null;
  description?: string;
}

export type UpdateFacilityPayload = Partial<Omit<CreateFacilityPayload, 'code'>> & {
  revision_reason?: string;
};

export interface CreateSlotPayload {
  start_time: string;
  end_time: string;
  max_capacity?: number;
  slot_date?: string | null;
  status?: ManagedSlotStatus;
  block_reason?: string | null;
  court_partition?: BackendCourtPartition;
  pricing_tier_label?: string | null;
  public_rate_override?: number | null;
  govt_rate_override?: number | null;
  half_court_public_override?: number | null;
  half_court_govt_override?: number | null;
  weekend_public_rate_override?: number | null;
  weekend_govt_rate_override?: number | null;
  weekend_half_court_public_override?: number | null;
  weekend_half_court_govt_override?: number | null;
  revision_reason?: string;
}

export interface UpdateSlotPayload {
  start_time?: string;
  end_time?: string;
  max_capacity?: number;
  status?: ManagedSlotStatus;
  block_reason?: string | null;
  date?: string;
  pricing_tier_label?: string | null;
  public_rate_override?: number | null;
  govt_rate_override?: number | null;
  half_court_public_override?: number | null;
  half_court_govt_override?: number | null;
  weekend_public_rate_override?: number | null;
  weekend_govt_rate_override?: number | null;
  weekend_half_court_public_override?: number | null;
  weekend_half_court_govt_override?: number | null;
  reset_to_base?: boolean;
  revision_reason?: string;
}

export type SlotTimeBand = 'MORNING' | 'AFTERNOON' | 'EVENING' | 'ALL';

export interface BulkSlotPricingPayload {
  slot_ids?: string[];
  time_band?: SlotTimeBand;
  date?: string;
  reset_to_base?: boolean;
  pricing_tier_label?: string | null;
  public_rate_override?: number | null;
  govt_rate_override?: number | null;
  half_court_public_override?: number | null;
  half_court_govt_override?: number | null;
  weekend_public_rate_override?: number | null;
  weekend_govt_rate_override?: number | null;
  weekend_half_court_public_override?: number | null;
  weekend_half_court_govt_override?: number | null;
  revision_reason?: string;
}

export interface CreateWeeklyBlockPayload {
  day_of_week: number;
  start_time: string;
  end_time: string;
  public_label: string;
  is_active?: boolean;
}

export interface UpdateWeeklyBlockPayload {
  day_of_week?: number;
  start_time?: string;
  end_time?: string;
  public_label?: string;
  is_active?: boolean;
}

export interface ApiSlotPricingDiffItem {
  slot_id: string;
  start_time: string;
  end_time: string;
  before: {
    pricing_tier_label: string | null;
    is_custom_slot_price: boolean;
    effective_public_rate: number;
    effective_govt_rate: number;
    effective_half_court_public_rate: number | null;
    effective_half_court_govt_rate: number | null;
  };
  after: {
    pricing_tier_label: string | null;
    is_custom_slot_price: boolean;
    effective_public_rate: number;
    effective_govt_rate: number;
    effective_half_court_public_rate: number | null;
    effective_half_court_govt_rate: number | null;
  };
}

export interface BulkSlotPricingResponse {
  facility: ApiAdminFacility;
  affected_count: number;
  updated_slots: ApiManagedSlot[];
  slot_pricing_diffs: ApiSlotPricingDiffItem[];
  revision_reason: string | null;
}

export interface ToggleSlotBlockPayload {
  blocked: boolean;
  date?: string;
  block_status?: 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT';
  reason?: string;
  force_override?: boolean;
}

export interface ApiCalculatedTariff {
  monthly_base_price: string;
  duration_months: number;
  base_amount: string;
  gst_percent: string;
  gst_mode?: BackendGstMode;
  gst_amount: string;
  total_amount: string;
}

export interface ApiRenewalFeePreview {
  plan_label: string;
  duration_months: number;
  facility_code: BackendFacilityCode;
  gst_mode: BackendGstMode;
  is_police_waiver: boolean;
  admission_fee: string;
  pricing_breakdown: ApiPaymentPricingBreakdown;
  current_valid_until: string | null;
  projected_valid_until: string;
}

export interface ApiMembershipRenewalSummary {
  membership_id: string;
  pass_code: string;
  facility_code: BackendFacilityCode;
  facility_name: string;
  plan_label?: string;
  duration_months: number;
  session_window: BackendSessionWindow;
  status: BackendMembershipStatus;
  start_date?: string | null;
  valid_until: string | null;
  renewal_status: BackendRenewalStatus | null;
  days_remaining: number | null;
  days_overdue: number;
}

export interface ApiMembership {
  id: string;
  membership_id?: string;
  pass_code: string;
  user_id: string;
  facility_id: string;
  full_name?: string;
  photo_data_url?: string | null;
  plan_name?: string;
  facility_name?: string;
  facility_code?: BackendFacilityCode;
  duration_months: number;
  session_window: BackendSessionWindow;
  session_slot?: string;
  start_date: string | null;
  end_date: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  renewal_status?: BackendRenewalStatus | null;
  days_remaining?: number | null;
  days_overdue?: number;
  id_card_saved_at?: string | null;
  qr_token?: string;
  qr_verification_url?: string;
  status: BackendMembershipStatus;
  govt_service_proof_url: string | null;
  track_purpose?: string | null;
  is_registered_sportsperson?: boolean;
  sport_discipline?: string | null;
  association_details?: string | null;
  declaration_accepted?: boolean;
  is_police_waiver?: boolean;
  reviewed_by_officer_id: string | null;
  officer_remarks: string | null;
  created_at: string;
  updated_at: string;
  admin_receipt_no?: string | null;
  payment_locked?: boolean;
  payment_unlocked?: boolean;
  user_category?: 'PUBLIC' | 'GOVT_PERSONNEL';
  gst_mode?: BackendGstMode;
  calculated_tariff?: ApiCalculatedTariff;
  pricing_breakdown?: ApiPaymentPricingBreakdown;
  renewal_fee_preview?: ApiRenewalFeePreview | null;
  status_timeline?: Array<{
    stage: string;
    completed: boolean;
    timestamp?: string;
    status?: BackendMembershipStatus;
    officer_remarks?: string | null;
    payment_locked?: boolean;
    description: string;
  }>;
  facility?: {
    id: string;
    code: BackendFacilityCode;
    name: string;
    monthly_member_cap?: number | null;
  };
  user?: {
    id: string;
    admin_receipt_no?: string | null;
    username: string;
    full_name: string;
    email?: string | null;
    role: BackendUserRole;
    account_status?: BackendAccountStatus;
    profile_photo_url?: string | null;
    gender?: BackendGender | null;
    date_of_birth?: string | null;
    parent_name?: string | null;
    present_address?: string | null;
    city_locality?: string | null;
    pin_code?: string | null;
    permanent_address?: string | null;
    designation?: string | null;
    office_address?: string | null;
    track_purpose?: string | null;
    is_registered_sportsperson?: boolean;
    sport_discipline?: string | null;
    association_details?: string | null;
  };
  reviewed_by_officer?: {
    id: string;
    username: string;
    full_name: string;
  } | null;
}

export interface ApiBookingReceiptMeta {
  receipt_no: string;
  payment_mode: BackendPaymentMode;
  gst_mode?: BackendGstMode;
  status: BackendPaymentStatus;
  gatewayProvider?: string | null;
  gatewayPaymentId?: string | null;
  gatewayOrderId?: string | null;
  gatewayRefundId?: string | null;
  refundedAmount?: string | null;
  refundStatus?: BackendRefundStatus | null;
  refundedAt?: string | null;
  paid_at: string;
}

export interface ApiSlotBooking {
  id: string;
  booking_code: string;
  user_id: string;
  facility_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  court_partition: BackendCourtPartition;
  activity_mode?: BackendBookingActivityMode;
  security_deposit?: string;
  admission_fee?: string;
  total_amount: string;
  total_paid?: string | null;
  status: BackendSlotBookingStatus;
  holdExpiresAt?: string | null;
  created_at: string;
  updated_at?: string;
  booking_date_formatted: string;
  start_time_formatted: string;
  end_time_formatted: string;
  duration_hours?: number;
  can_cancel?: boolean;
  user_category?: 'PUBLIC' | 'GOVT_PERSONNEL';
  gst_mode?: BackendGstMode;
  pricing_tier_label?: string | null;
  is_custom_slot_price?: boolean;
  is_weekend_rate_applied?: boolean;
  hourly_breakdown?: ApiHourlyPricingSegment[];
  pricing_breakdown?: ApiPaymentPricingBreakdown;
  receipt?: ApiBookingReceiptMeta | null;
  fee_breakdown?: {
    user_category: string;
    booking_type: string;
    hours: number;
    gst_mode?: BackendGstMode;
    base_fee?: string;
    concession_discount?: string;
    concession_percent?: number;
    taxable_subtotal?: string;
    base_amount: string;
    gst_percent: string;
    gst_amount: string;
    total_amount: string;
  };
  facility?: {
    id: string;
    code: BackendFacilityCode;
    name: string;
    category?: string | null;
  };
}

export interface ApiPaymentPricingBreakdown {
  base_fee: string;
  concession_discount: string;
  concession_percent: number;
  taxable_subtotal: string;
  gst_rate: number;
  gst_amount: string;
  security_deposit?: string;
  admission_fee?: string;
  final_total_paid: string;
}

export interface ApiPaymentRecord {
  id: string;
  receipt_no: string;
  member_admin_receipt_no?: string | null;
  reference_type: BackendPaymentReferenceType;
  reference_id: string;
  user_id: string;
  user_category?: 'PUBLIC' | 'GOVT_PERSONNEL';
  gst_mode?: BackendGstMode;
  payment_mode: BackendPaymentMode;
  payment_channel?: string | null;
  payment_channel_label?: string | null;
  external_reference_no?: string | null;
  notes?: string | null;
  base_amount: string;
  gst_amount: string;
  total_amount: string;
  status: BackendPaymentStatus;
  gatewayProvider?: string | null;
  gatewayOrderId?: string | null;
  gatewayPaymentId?: string | null;
  gatewayRefundId?: string | null;
  refundedAmount?: string | null;
  refundStatus?: BackendRefundStatus | null;
  refundedAt?: string | null;
  recorded_by_officer_id: string | null;
  created_at: string;
  pass_or_booking_code: string | null;
  facility_code: string | null;
  facility_name?: string | null;
  plan_label?: string | null;
  pricing_breakdown?: ApiPaymentPricingBreakdown;
  user?: {
    id: string;
    admin_receipt_no?: string | null;
    username: string;
    full_name: string;
    email: string | null;
    role: BackendUserRole;
  } | null;
  recorded_by_officer?: {
    id: string;
    username: string;
    full_name: string;
  } | null;
  reference_details?: Record<string, unknown> | null;
}

export interface ApiSettlementReceipt {
  receipt_no: string;
  reference_type: BackendPaymentReferenceType;
  reference_id: string;
  booking_or_pass_code: string;
  facility_code: BackendFacilityCode;
  facility_name: string;
  status: string;
  user_category: 'PUBLIC' | 'GOVT_PERSONNEL';
  gst_mode?: BackendGstMode;
  payment_mode: BackendPaymentMode;
  booking_date?: string;
  start_time?: string;
  end_time?: string;
  court_partition?: BackendCourtPartition;
  pricing_tier_label?: string | null;
  start_date?: string;
  end_date?: string;
  duration_months?: number;
  session_window?: BackendSessionWindow;
  pricing_breakdown: ApiPaymentPricingBreakdown;
  gatewayProvider?: string | null;
  gatewayPaymentId?: string | null;
  gatewayOrderId?: string | null;
  gatewayRefundId?: string | null;
  refundStatus?: BackendRefundStatus | null;
  refundedAmount?: string | null;
  refundedAt?: string | null;
  issued_at: string;
}

export interface ApiRazorpayOrderResponse {
  provider: 'razorpay';
  keyId: string;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  paymentId: string;
  referenceType: BackendPaymentReferenceType;
  referenceId: string;
  receipt: string;
  prefill: {
    name: string;
    email: string;
  };
}

export interface ApiSettlePaymentResponse {
  payment: ApiPaymentRecord;
  receipt?: ApiSettlementReceipt;
  membership?: ApiMembership & {
    start_date_formatted?: string;
    end_date_formatted?: string;
  };
  slot_booking?: ApiSlotBooking;
}

export interface ApiOfficeReceiptResponse {
  payment: ApiPaymentRecord;
  receipt: ApiSettlementReceipt;
  membership?: ApiMembership & {
    start_date_formatted?: string;
    end_date_formatted?: string;
  };
  slot_booking?: ApiSlotBooking;
}

export interface ApiAdminPaymentsSummary {
  total_transactions: number;
  total_records: number;
  completed_transactions_count: number;
  pending_transactions_count: number;
  failed_or_refunded_count: number;
  pending_amount: string;
  total_gross_base_fee: string;
  total_concessions_applied: string;
  concession_transactions_count: number;
  total_base_amount: string;
  total_taxable_subtotal: string;
  total_gst_amount: string;
  gst_collected: string;
  total_revenue: string;
  online_gateway_revenue: string;
  office_receipt_revenue: string;
  membership_revenue: string;
  slot_booking_revenue: string;
  public_revenue: string;
  govt_revenue: string;
  monthly_revenue: string;
}

export interface ApiAdminPaymentsResponse {
  summary: ApiAdminPaymentsSummary;
  facilities: Array<{ code: string; name: string }>;
  payments: ApiPaymentRecord[];
}

export interface ApiAdminBookingItem {
  id: string;
  booking_code: string;
  member_name: string;
  member_username: string;
  member_email?: string | null;
  member_role: BackendUserRole;
  facility_code: string;
  facility_name: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  court_partition: BackendCourtPartition;
  activity_mode?: BackendBookingActivityMode;
  is_hold_expired?: boolean;
  base_fee?: string;
  concession_discount?: string;
  taxable_subtotal?: string;
  gst_rate?: number;
  gst_mode?: BackendGstMode;
  gst_amount?: string;
  security_deposit?: string;
  admission_fee?: string;
  total_amount: string;
  total_paid?: string | null;
  pricing_breakdown?: ApiPaymentPricingBreakdown;
  status: BackendSlotBookingStatus;
  receipt_no?: string | null;
  gateway_provider?: string | null;
  gateway_payment_id?: string | null;
  gateway_refund_id?: string | null;
  refund_status?: BackendRefundStatus | null;
  refunded_amount?: string | null;
  refunded_at?: string | null;
  created_at?: string;
}

export interface ApiAdminMemberSignup {
  id: string;
  admin_receipt_no?: string | null;
  username: string;
  full_name: string;
  email: string | null;
  role: BackendUserRole;
  account_status: BackendAccountStatus;
  govtVerificationStatus?: BackendGovtVerificationStatus;
  govt_verification_status?: BackendGovtVerificationStatus;
  penNumber?: string | null;
  pen_number?: string | null;
  govtDepartment?: string | null;
  govt_department?: string | null;
  govtReviewNote?: string | null;
  created_at: string;
}

export interface ApiAdminMemberDirectoryItem
  extends ApiAdminMemberSignup,
  MemberOnboardingFields {
  admin_receipt_no: string | null;
  must_change_password?: boolean;
  confirmed_bookings_count: number;
  active_pass_code: string | null;
  active_pass_plan: string | null;
  membership_id: string | null;
  membership_pass_code: string | null;
  membership_status: BackendMembershipStatus | null;
  membership_facility_code: BackendFacilityCode | null;
  membership_facility_name: string | null;
  membership_duration_months: number | null;
  membership_session_window: BackendSessionWindow | null;
  membership_is_police_waiver: boolean;
  valid_until: string | null;
  renewal_status: BackendRenewalStatus | null;
  days_remaining: number | null;
  days_overdue: number;
  renewal_fee_preview: ApiRenewalFeePreview | null;
}

export interface ApiMemberOnlineRenewalResponse {
  membership: ApiMembership & {
    start_date_formatted?: string;
    end_date_formatted?: string;
  };
  payment: ApiPaymentRecord;
  receipt: ApiSettlementReceipt;
  renewal: {
    membership_id: string;
    pass_code: string;
    plan_label: string;
    duration_months: number;
    payment_method: 'ONLINE';
    payment_method_label: string;
    payment_receipt_no: string;
    old_valid_until: string | null;
    new_valid_until: string;
    renewal_status: BackendRenewalStatus | null;
    days_remaining: number | null;
    pricing_breakdown: ApiPaymentPricingBreakdown;
  };
}

export interface ApiMemberIdCard {
  id: string;
  membership_id: string;
  pass_code: string;
  full_name: string;
  photo_data_url: string | null;
  facility_code: BackendFacilityCode;
  facility_name: string;
  plan_name: string;
  duration_months: number;
  session_window: BackendSessionWindow;
  session_slot: string;
  status: BackendMembershipStatus;
  is_police_waiver: boolean;
  start_date: string | null;
  end_date: string | null;
  valid_from: string | null;
  valid_until: string | null;
  renewal_status: BackendRenewalStatus | null;
  days_remaining: number | null;
  days_overdue: number;
  id_card_saved_at: string | null;
  renewal_fee_preview: ApiRenewalFeePreview | null;
  qr_token: string;
  qr_verification_url: string;
  facility?: {
    id: string;
    code: BackendFacilityCode;
    name: string;
  };
}

export interface ApiAdminIdCardUserSummary {
  id: string;
  username: string;
  full_name: string;
  email: string | null;
  role: BackendUserRole;
  account_status: string;
  admin_receipt_no: string | null;
  govt_verification_status: BackendGovtVerificationStatus;
  is_govt_verified: boolean;
  pen_number: string | null;
  govt_department: string | null;
  designation: string | null;
  photo_data_url: string | null;
}

export interface ApiAdminUserIdCardResponse {
  eligible: boolean;
  reason: string | null;
  message: string | null;
  latest_membership_status: BackendMembershipStatus | null;
  latest_pass_code: string | null;
  user: ApiAdminIdCardUserSummary;
  id_card: ApiMemberIdCard | null;
  membership: ApiMemberIdCard | null;
  all_id_cards: ApiMemberIdCard[];
}

export type GateVerificationDecision =
  | 'ENTRY_APPROVED'
  | 'EXPIRING_SOON'
  | 'ACCESS_HOLD_RENEWAL_NEEDED'
  | 'ACCESS_HOLD_ACCOUNT_BLOCKED'
  | 'ACCESS_HOLD_FACILITY_CLOSED'
  | 'ACCESS_HOLD_WRONG_SESSION'
  | 'ACCESS_HOLD_INACTIVE';

export interface ApiAdminVerifyPassResponse {
  verified_at: string;
  verification_method: 'SIGNED_QR' | 'MANUAL_PASS_CODE';
  gate_decision: GateVerificationDecision;
  closure_reason?: string | null;
  closure_window?: string | null;
  expected_session_window?: BackendSessionWindow | string | null;
  current_ist_time?: string | null;
  member: {
    id: string;
    full_name: string;
    username: string;
    email: string | null;
    role: BackendUserRole;
    account_status: BackendAccountStatus;
    ban_reason: string | null;
    photo_data_url: string | null;
    dob: string | null;
    date_of_birth: string | null;
    age: number | null;
    gender: BackendGender | null;
    residential_address: string | null;
    present_address: string | null;
    city_locality: string | null;
    pin_code: string | null;
    permanent_address: string | null;
    designation: string | null;
    admin_receipt_no: string | null;
  };
  membership: {
    membership_id: string;
    id: string;
    pass_code: string;
    facility_code: BackendFacilityCode;
    facility_name: string;
    plan_name: string;
    duration_months: number;
    session_window: BackendSessionWindow;
    session_slot: string;
    status: BackendMembershipStatus;
    is_police_waiver: boolean;
    valid_from: string | null;
    valid_until: string | null;
    renewal_status: BackendRenewalStatus | null;
    days_remaining: number | null;
    days_overdue: number;
    id_card_saved_at: string | null;
    renewal_fee_preview: ApiRenewalFeePreview | null;
  };
}

export interface ApiRenewMembershipOnSiteResponse {
  membership: ApiMembership;
  payment: ApiPaymentRecord;
  renewal: {
    admin_receipt_no: string;
    membership_id: string;
    pass_code: string;
    plan_label: string;
    duration_months: number;
    payment_method: BackendOnSitePaymentMethod;
    payment_method_label: string;
    payment_receipt_no: string;
    reference_no: string | null;
    notes: string | null;
    old_valid_until: string | null;
    new_valid_until: string;
    renewal_status: BackendRenewalStatus | null;
    days_remaining: number | null;
    pricing_breakdown: ApiPaymentPricingBreakdown;
  };
}

export interface ApiAdminDashboardOverview {
  date: string;
  kpis: {
    total_registered_members: number;
    active_members_count: number;
    public_members_count: number;
    govt_members_count: number;
    pending_officer_approvals_count?: number;
    todays_confirmed_bookings: number;
    todays_total_bookings: number;
    active_facilities_count: number;
    total_facilities_count?: number;
    maintenance_facilities_count?: number;
    closed_facilities_count?: number;
    active_courts_count?: number;
    total_courts_count?: number;
    bookable_courts_count: number;
    slot_utilization_rate: number;
    todays_booked_slots_count: number;
    todays_total_slots_count: number;
    monthly_revenue: string;
    total_revenue?: string;
    todays_revenue?: string;
    active_track_passes?: number;
    facility_bookings_breakdown: Array<{
      facility_code: string;
      facility_name: string;
      operational_status?: FacilityOperationalStatus;
      confirmed_count: number;
    }>;
  };
  todays_bookings: ApiAdminBookingItem[];
  recent_member_signups: ApiAdminMemberSignup[];
}

export interface ApiAdminOfficerApprovalItem {
  id: string;
  full_name: string;
  email: string | null;
  username: string;
  role: BackendUserRole;
  account_status: BackendAccountStatus;
  penNumber: string | null;
  govtDepartment: string | null;
  govtVerificationStatus: BackendGovtVerificationStatus;
  govtSubmittedAt: string | null;
  govtReviewedAt: string | null;
  govtReviewedById: string | null;
  govtReviewNote: string | null;
  created_at: string;
}

export interface ApiAdminApprovalsListResponse {
  pendingCount: number;
  counts: {
    pending: number;
    approved: number;
    declined: number;
    total: number;
  };
  approvals: ApiAdminOfficerApprovalItem[];
}

export interface ApiAdminApprovalActionResponse {
  user: ApiAdminOfficerApprovalItem;
  pendingCount: number;
}

export interface ApiAuditLog {
  id: string;
  officer_id: string;
  officer_username?: string;
  officer_role?: string;
  action_category: string;
  action_description: string;
  target_ref_id: string | null;
  target_entity?: BackendAuditEntityType;
  target_entity_label?: string;
  reason?: string;
  details: Record<string, unknown> | null;
  ip_address: string;
  created_at: string;
  timestamp?: string;
  officer?: {
    id: string;
    username: string;
    full_name: string;
    role: BackendUserRole;
  } | null;
}

export interface ApiAuditLogsSummary {
  total_events: number;
  filtered_events: number;
  facility_actions_count: number;
  slot_actions_count: number;
  payment_actions_count: number;
  account_actions_count: number;
  officers: Array<{
    id: string;
    username: string;
    full_name: string;
    role: string;
  }>;
}

export interface ApiAuditLogsResponse {
  summary: ApiAuditLogsSummary;
  pagination: {
    page: number;
    limit: number;
    total_records: number;
    total_pages: number;
  };
  audit_logs: ApiAuditLog[];
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly errorCode?: string;
  public readonly details?: unknown;

  constructor(message: string, status: number, errorCode?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.details = details;
  }
}

interface BackendResponseEnvelope<T> {
  success: boolean;
  message?: string;
  data?: T;
  errorCode?: string;
  details?: unknown;
  errors?: Array<{ field?: string; message?: string }>;
}

function resolveApiBaseUrl(): string {
  const configured = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!configured) return '';
  // In local Vite dev mode, always route loopback backend URLs through the relative `/api` proxy
  // so `localhost` vs `127.0.0.1` never split or drop SameSite=Lax HttpOnly session cookies.
  if (
    import.meta.env.DEV &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured)
  ) {
    return '';
  }
  return configured;
}

const API_BASE_URL = resolveApiBaseUrl();

export type UnauthorizedSessionListener = (error: ApiError, path: string) => void;
const unauthorizedSessionListeners = new Set<UnauthorizedSessionListener>();

const NON_SESSION_401_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
]);

export function subscribeUnauthorizedSession(
  listener: UnauthorizedSessionListener
): () => void {
  unauthorizedSessionListeners.add(listener);
  return () => {
    unauthorizedSessionListeners.delete(listener);
  };
}

function notifyUnauthorizedSession(error: ApiError, path: string): void {
  const pathname = path.split('?')[0];
  const isAccountLockout403 =
    error.status === 403 &&
    (error.errorCode === 'ACCOUNT_BANNED' || error.errorCode === 'ACCOUNT_SUSPENDED');
  if (error.status !== 401 && !isAccountLockout403) return;
  if (error.status === 401 && NON_SESSION_401_PATHS.has(pathname)) return;
  if (
    isAccountLockout403 &&
    (pathname === '/api/auth/login' || pathname === '/api/auth/register')
  ) {
    return;
  }
  unauthorizedSessionListeners.forEach((listener) => {
    try {
      listener(error, path);
    } catch {
      // Never block error propagation to the calling component
    }
  });
}

function extractFieldValidationMessage(details: unknown): string | undefined {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return undefined;
  }
  const messages: string[] = [];
  for (const val of Object.values(details as Record<string, unknown>)) {
    if (Array.isArray(val)) {
      val.forEach((item) => {
        if (typeof item === 'string' && item.trim()) {
          messages.push(item.trim());
        }
      });
    }
  }
  return messages.length > 0 ? messages.join('; ') : undefined;
}

function buildQueryString(
  params?: Record<string, string | number | boolean | undefined | null>
): string {
  if (!params) return '';
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  });
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    cache: options.cache ?? 'no-store',
    credentials: 'include',
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) {
      const text = await response.text();
      const apiError = new ApiError(
        text || `Request failed with HTTP ${response.status}`,
        response.status
      );
      notifyUnauthorizedSession(apiError, path);
      throw apiError;
    }
    return (await response.text()) as unknown as T;
  }

  const payload = (await response.json()) as BackendResponseEnvelope<T>;

  if (!response.ok || payload.success === false) {
    const validationMsg =
      Array.isArray(payload.errors) && payload.errors.length > 0
        ? payload.errors.map((e) => e.message).filter(Boolean).join('; ')
        : payload.errorCode === 'VALIDATION_ERROR'
          ? extractFieldValidationMessage(payload.details)
          : undefined;
    const apiError = new ApiError(
      validationMsg || payload.message || `Request failed with HTTP ${response.status}`,
      response.status,
      payload.errorCode,
      payload.details
    );
    notifyUnauthorizedSession(apiError, path);
    throw apiError;
  }

  return (payload.data !== undefined ? payload.data : (payload as unknown)) as T;
}

export async function downloadCsvFile(path: string, fallbackFilename: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    credentials: 'include',
  });

  if (!response.ok) {
    let message = `CSV export failed with HTTP ${response.status}`;
    let errorCode: string | undefined;
    try {
      const json = (await response.json()) as { message?: string; errorCode?: string };
      if (json.message) message = json.message;
      if (json.errorCode) errorCode = json.errorCode;
    } catch {
      // Ignore JSON parse fallback
    }
    const apiError = new ApiError(message, response.status, errorCode);
    notifyUnauthorizedSession(apiError, path);
    throw apiError;
  }

  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;

  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(objectUrl);
}

export const authApi = {
  me: () =>
    apiRequest<{
      user: AuthUser;
      photo_data_url?: string | null;
      membership_summary?: ApiMembershipRenewalSummary | null;
      pending_id_card_save?: ApiPendingIdCardSave | null;
    }>('/api/auth/me', { method: 'GET' }),
  updateProfile: (
    payload: {
      full_name?: string;
      email?: string | null;
      photo_data_url?: string | null;
    } & MemberOnboardingFields
  ) =>
    apiRequest<{ user: AuthUser; photo_data_url?: string | null }>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  login: (payload: { identifier?: string; username?: string; email?: string; password: string }) =>
    apiRequest<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  register: (
    payload: {
      username?: string;
      password: string;
      full_name: string;
      email?: string | null;
      role?: 'PUBLIC' | 'GOVT_PERSONNEL';
      penNumber?: string | null;
      govtDepartment?: string | null;
      profile_photo_url?: string | null;
    } & MemberOnboardingFields
  ) =>
    apiRequest<{ user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () =>
    apiRequest<{ success: boolean; message: string }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (payload: { current_password: string; new_password: string }) =>
    apiRequest<{ user: AuthUser }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getRecoveryConfig: () =>
    apiRequest<ApiRecoveryConfig>('/api/auth/recovery-config', { method: 'GET' }),
  forgotPassword: (payload: { email: string }) =>
    apiRequest<{ success: boolean; message: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resetPassword: (payload: { token: string; new_password: string }) =>
    apiRequest<{ success: boolean; message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export const usersApi = {
  resubmitPen: (payload: { penNumber: string; govtDepartment?: string | null }) =>
    apiRequest<{ user: AuthUser }>('/api/users/me/pen-resubmit', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  switchToPublic: () =>
    apiRequest<{ user: AuthUser }>('/api/users/me/switch-to-public', {
      method: 'POST',
    }),
};

export const facilitiesApi = {
  list: () => apiRequest<{ facilities: ApiFacility[] }>('/api/facilities', { method: 'GET' }),
  getPublicSlots: (code: BackendFacilityCode, date: string) =>
    apiRequest<ApiPublicSlotsResponse>(
      `/api/facilities/${encodeURIComponent(code)}/slots${buildQueryString({ date })}`,
      { method: 'GET' }
    ),
  getAvailabilitySummary: (code: BackendFacilityCode, startDate?: string, days = 7) =>
    apiRequest<ApiFacilityAvailabilitySummaryResponse>(
      `/api/facilities/${encodeURIComponent(code)}/availability-summary${buildQueryString({
        start_date: startDate,
        days,
      })}`,
      { method: 'GET' }
    ),
};

export const membershipsApi = {
  getMy: () => apiRequest<{ memberships: ApiMembership[] }>('/api/memberships/my', { method: 'GET' }),
  getIdCard: (membershipId: string) =>
    apiRequest<{ id_card: ApiMemberIdCard; membership: ApiMemberIdCard }>(
      `/api/memberships/${encodeURIComponent(membershipId)}/id-card`,
      { method: 'GET' }
    ),
  markIdCardSaved: (membershipId: string) =>
    apiRequest<{
      id_card: ApiMemberIdCard;
      membership: ApiMemberIdCard;
      id_card_saved_at: string;
      pending_id_card_save: ApiPendingIdCardSave | null;
    }>(`/api/memberships/${encodeURIComponent(membershipId)}/id-card-saved`, {
      method: 'POST',
    }),
  apply: (
    payload: {
      facility_code?: 'SYNTHETIC_TRACK';
      duration_months: number;
      session_window: BackendSessionWindow;
      govt_service_proof_url?: string | null;
      instant_checkout?: boolean;
      declaration_accepted?: boolean;
      is_police_waiver?: boolean;
    } & MemberOnboardingFields
  ) =>
    apiRequest<{
      membership: ApiMembership;
      requires_admin_verification?: boolean;
      message?: string;
    }>('/api/memberships/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePeriod: (
    id: string,
    payload: {
      duration_months?: number;
      session_window?: BackendSessionWindow;
    }
  ) =>
    apiRequest<{ membership: ApiMembership }>(
      `/api/memberships/${encodeURIComponent(id)}/period`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  renewOnline: (
    membershipId: string,
    payload?: { duration_months?: 1 | 6; notes?: string }
  ) =>
    apiRequest<ApiMemberOnlineRenewalResponse | ApiRazorpayOrderResponse>(
      `/api/memberships/${encodeURIComponent(membershipId)}/renew`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    ),
};

export const bookingsApi = {
  getMy: () => apiRequest<{ bookings: ApiSlotBooking[] }>('/api/bookings/my', { method: 'GET' }),
  reserve: (payload: {
    facility_code: BackendFacilityCode;
    booking_date: string;
    start_time?: string;
    end_time?: string;
    duration_hours?: number;
    court_partition?: BackendCourtPartition;
    activity_mode?: BackendBookingActivityMode;
  }) =>
    apiRequest<{ booking: ApiSlotBooking }>('/api/bookings/reserve', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancel: (id: string, reason?: string) =>
    apiRequest<{
      booking: ApiSlotBooking;
      refund?: {
        refund_id: string | null;
        refund_amount: string;
        refund_percentage: number;
        refund_status: string;
        policy_tier: string;
      };
    }>(`/api/bookings/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
};

export const paymentsApi = {
  settle: (payload: {
    reference_type: BackendPaymentReferenceType;
    reference_id?: string;
    pass_or_booking_code?: string;
    base_amount?: number;
    gst_amount?: number;
    total_amount?: number;
  }) =>
    apiRequest<ApiSettlePaymentResponse | ApiRazorpayOrderResponse>('/api/payments/settle', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifyRazorpay: (payload: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) =>
    apiRequest<
      ApiSettlePaymentResponse & {
        renewal?: ApiMemberOnlineRenewalResponse['renewal'];
      }
    >('/api/payments/razorpay/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpay_order_id: payload.razorpay_order_id,
        razorpay_payment_id: payload.razorpay_payment_id,
        razorpay_signature: payload.razorpay_signature,
      }),
    }),
  getMy: () => apiRequest<{ payments: ApiPaymentRecord[] }>('/api/payments/my', { method: 'GET' }),
};

export const notificationsApi = {
  list: () => apiRequest<ApiUserNotificationsResponse>('/api/notifications', { method: 'GET' }),
  markAllRead: () =>
    apiRequest<{ readAt: string; unreadCount: number }>('/api/notifications/read-all', {
      method: 'POST',
    }),
};

export const adminApi = {
  listFacilities: (params?: {
    date?: string;
    status?: FacilityOperationalStatus;
    search?: string;
  }) =>
    apiRequest<ApiAdminFacilitiesResponse>(
      `/api/admin/facilities${buildQueryString(params)}`,
      { method: 'GET' }
    ),

  getFacilitySchedule: (facilityId: string, date?: string) =>
    apiRequest<{ date: string; facility: ApiAdminFacility }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/schedule${buildQueryString({ date })}`,
      { method: 'GET' }
    ),

  createFacility: (payload: CreateFacilityPayload) =>
    apiRequest<{ facility: ApiAdminFacility }>('/api/admin/facilities', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateFacility: (id: string, payload: UpdateFacilityPayload) =>
    apiRequest<{ facility: ApiAdminFacility }>(
      `/api/admin/facilities/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  updateFacilityStatus: (
    id: string,
    payload: { operational_status: FacilityOperationalStatus; reason?: string }
  ) =>
    apiRequest<{ facility: ApiAdminFacility }>(
      `/api/admin/facilities/${encodeURIComponent(id)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  getFacilityTariffs: (facilityId: string) =>
    apiRequest<ApiFacilityTariffsResponse>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/tariffs`,
      { method: 'GET' }
    ),

  updateFacilityTariffs: (facilityId: string, payload: UpdateFacilityTariffsPayload) =>
    apiRequest<UpdateFacilityTariffsResponse>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/tariffs`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  createFacilitySlot: (facilityId: string, payload: CreateSlotPayload) =>
    apiRequest<{ slot: ApiManagedSlot }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/slots`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  bulkUpdateSlotPricing: (facilityId: string, payload: BulkSlotPricingPayload) =>
    apiRequest<BulkSlotPricingResponse>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/slots/pricing`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  updateFacilitySlot: (facilityId: string, slotId: string, payload: UpdateSlotPayload) =>
    apiRequest<{ slot: ApiManagedSlot }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/slots/${encodeURIComponent(slotId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  toggleFacilitySlotBlock: (
    facilityId: string,
    slotId: string,
    payload: ToggleSlotBlockPayload
  ) =>
    apiRequest<{ slot: ApiManagedSlot; authority_block: Record<string, unknown> | null }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/slots/${encodeURIComponent(slotId)}/block`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteFacilitySlot: (facilityId: string, slotId: string, date?: string) =>
    apiRequest<{ deleted_slot_id: string; facility_id: string }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/slots/${encodeURIComponent(slotId)}${buildQueryString({ date })}`,
      {
        method: 'DELETE',
      }
    ),

  listWeeklyBlocks: (facilityId: string) =>
    apiRequest<{
      facility_id: string;
      facility_code: string;
      facility_name: string;
      weekly_blocks: ApiFacilityWeeklyBlock[];
    }>(`/api/admin/facilities/${encodeURIComponent(facilityId)}/weekly-blocks`, {
      method: 'GET',
    }),

  createWeeklyBlock: (facilityId: string, payload: CreateWeeklyBlockPayload) =>
    apiRequest<{ weekly_block: ApiFacilityWeeklyBlock }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/weekly-blocks`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateWeeklyBlock: (
    facilityId: string,
    blockId: string,
    payload: UpdateWeeklyBlockPayload
  ) =>
    apiRequest<{ weekly_block: ApiFacilityWeeklyBlock }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/weekly-blocks/${encodeURIComponent(blockId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteWeeklyBlock: (facilityId: string, blockId: string) =>
    apiRequest<{ deleted_weekly_block_id: string; facility_id: string }>(
      `/api/admin/facilities/${encodeURIComponent(facilityId)}/weekly-blocks/${encodeURIComponent(blockId)}`,
      {
        method: 'DELETE',
      }
    ),

  listMemberships: (params?: {
    status?: string;
    renewal_status?: BackendRenewalStatus;
    role?: string;
    session_window?: string;
    search?: string;
  }) =>
    apiRequest<{
      capacity: {
        active_and_approved_count: number;
        monthly_member_cap: number;
        remaining_slots: number;
      };
      memberships: ApiMembership[];
    }>(`/api/admin/memberships${buildQueryString(params)}`, { method: 'GET' }),

  renewMembershipOnSite: (
    membershipId: string,
    payload: {
      payment_method: BackendOnSitePaymentMethod;
      reference_no?: string;
      notes?: string;
    }
  ) =>
    apiRequest<ApiRenewMembershipOnSiteResponse>(
      `/api/admin/memberships/${encodeURIComponent(membershipId)}/renew`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  renewUserMembershipOnSite: (
    userId: string,
    payload: {
      payment_method: BackendOnSitePaymentMethod;
      membership_id?: string;
      reference_no?: string;
      notes?: string;
    }
  ) =>
    apiRequest<ApiRenewMembershipOnSiteResponse>(
      `/api/admin/users/${encodeURIComponent(userId)}/renew-membership`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getUserIdCard: (userId: string) =>
    apiRequest<ApiAdminUserIdCardResponse>(
      `/api/admin/users/${encodeURIComponent(userId)}/id-card`,
      {
        method: 'GET',
      }
    ),

  getMembershipById: (id: string) =>
    apiRequest<{ membership: ApiMembership }>(`/api/admin/memberships/${encodeURIComponent(id)}`, {
      method: 'GET',
    }),

  reviewMembership: (
    id: string,
    payload: {
      action: 'APPROVE' | 'REJECT' | 'REQUEST_REVISION' | 'SUSPEND';
      officer_remarks: string;
    }
  ) =>
    apiRequest<{ membership: ApiMembership }>(
      `/api/admin/memberships/${encodeURIComponent(id)}/review`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getFacilitySlots: (code: BackendFacilityCode, date: string) =>
    apiRequest<ApiAdminSlotsResponse>(
      `/api/admin/facilities/${encodeURIComponent(code)}/slots${buildQueryString({ date })}`,
      { method: 'GET' }
    ),

  createSlotBlock: (payload: {
    facility_code: BackendFacilityCode;
    block_date: string;
    start_time: string;
    end_time?: string;
    court_partition?: BackendCourtPartition;
    internal_reason: string;
    force_override?: boolean;
  }) =>
    apiRequest<{
      authority_block: {
        id: string;
        facility_id: string;
        block_date_formatted: string;
        start_time_formatted: string;
        end_time_formatted: string;
        court_partition: BackendCourtPartition;
        internal_reason: string;
        overridden_bookings: string[];
      };
    }>('/api/admin/slots/block', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteSlotBlock: (id: string) =>
    apiRequest<{
      authority_block: {
        id: string;
        is_active: boolean;
      };
    }>(`/api/admin/slots/block/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  updateUserStatus: (
    id: string,
    payload: { account_status: BackendAccountStatus; ban_reason: string }
  ) =>
    apiRequest<{ user: AuthUser }>(`/api/admin/users/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  resetUserPassword: (userId: string, reason?: string) =>
    apiRequest<ApiAdminResetPasswordResponse>(
      `/api/admin/users/${encodeURIComponent(userId)}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}),
      }
    ),

  listPayments: (params?: {
    from_date?: string;
    to_date?: string;
    facility_code?: string;
    status?: string;
    user_category?: 'PUBLIC' | 'GOVT_PERSONNEL';
    payment_mode?: BackendPaymentMode;
    reference_type?: BackendPaymentReferenceType;
    search?: string;
  }) =>
    apiRequest<ApiAdminPaymentsResponse>(
      `/api/admin/payments${buildQueryString({ ...params, format: 'json' })}`,
      { method: 'GET' }
    ),

  downloadPaymentsCsv: (params?: {
    from_date?: string;
    to_date?: string;
    facility_code?: string;
    status?: string;
    user_category?: 'PUBLIC' | 'GOVT_PERSONNEL';
    payment_mode?: BackendPaymentMode;
    reference_type?: BackendPaymentReferenceType;
    search?: string;
  }) =>
    downloadCsvFile(
      `/api/admin/payments${buildQueryString({ ...params, format: 'csv' })}`,
      'kcp-payments-ledger.csv'
    ),

  recordOfficeReceipt: (payload: {
    reference_type: BackendPaymentReferenceType;
    reference_id?: string;
    pass_or_booking_code?: string;
    base_amount?: number;
    gst_amount?: number;
    total_amount?: number;
    treasury_challan_no?: string;
    remarks?: string;
  }) =>
    apiRequest<ApiOfficeReceiptResponse>('/api/admin/payments/office-receipt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  downloadFinancialReportCsv: (params?: Record<string, string | undefined>) =>
    downloadCsvFile(
      `/api/admin/reports/financial${buildQueryString({ ...params, format: 'csv' })}`,
      'kcp-financial-report.csv'
    ),

  listAuditLogs: (params?: {
    action_category?: string;
    entity_type?: BackendAuditEntityType;
    officer_id?: string;
    target_ref_id?: string;
    from_date?: string;
    to_date?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) =>
    apiRequest<ApiAuditLogsResponse>(
      `/api/admin/audit-logs${buildQueryString({ ...params, format: 'json' })}`,
      { method: 'GET' }
    ),

  downloadAuditLogsCsv: (params?: {
    action_category?: string;
    entity_type?: BackendAuditEntityType;
    officer_id?: string;
    target_ref_id?: string;
    from_date?: string;
    to_date?: string;
    search?: string;
  }) =>
    downloadCsvFile(
      `/api/admin/audit-logs${buildQueryString({ ...params, format: 'csv' })}`,
      'kcp-audit-logs.csv'
    ),

  getDashboardOverview: () =>
    apiRequest<ApiAdminDashboardOverview>('/api/admin/dashboard-overview', {
      method: 'GET',
    }),

  listBookings: (params?: {
    date?: string;
    facility_code?: string;
    status?: string;
    search?: string;
  }) =>
    apiRequest<{
      summary: {
        total_bookings: number;
        confirmed_count: number;
        pending_payment_count: number;
        cancelled_count: number;
        hold_expired_count?: number;
        todays_confirmed_count: number;
      };
      bookings: ApiAdminBookingItem[];
    }>(`/api/admin/bookings${buildQueryString(params)}`, { method: 'GET' }),

  listMembers: (params?: {
    role?: string;
    account_status?: string;
    gender?: BackendGender;
    renewal_status?: BackendRenewalStatus;
    search?: string;
  }) =>
    apiRequest<{
      summary: {
        total_members: number;
        active_count: number;
        public_count: number;
        govt_count: number;
        active_track_passes: number;
        renewal_needed_count: number;
        expiring_soon_count: number;
      };
      members: ApiAdminMemberDirectoryItem[];
    }>(`/api/admin/members${buildQueryString(params)}`, { method: 'GET' }),

  verifyPass: (params: { token?: string; code?: string }) =>
    apiRequest<ApiAdminVerifyPassResponse>(
      `/api/admin/verify-pass${buildQueryString(params)}`,
      { method: 'GET' }
    ),

  listApprovals: (params?: {
    status?: 'PENDING' | 'APPROVED' | 'DECLINED' | 'ALL';
    search?: string;
  }) =>
    apiRequest<ApiAdminApprovalsListResponse>(
      `/api/admin/approvals${buildQueryString(params)}`,
      { method: 'GET' }
    ),

  approveOfficer: (userId: string, payload?: { note?: string | null }) =>
    apiRequest<ApiAdminApprovalActionResponse>(
      `/api/admin/approvals/${encodeURIComponent(userId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    ),

  declineOfficer: (userId: string, payload?: { note?: string | null }) =>
    apiRequest<ApiAdminApprovalActionResponse>(
      `/api/admin/approvals/${encodeURIComponent(userId)}/decline`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    ),

  revokeOfficer: (
    userId: string,
    payload?: { targetStatus?: 'NONE' | 'DECLINED'; note?: string | null }
  ) =>
    apiRequest<ApiAdminApprovalActionResponse>(
      `/api/admin/approvals/${encodeURIComponent(userId)}/revoke`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    ),
};

export interface AppFeatureFlags {
  bookingRefundsEnabled: boolean;
}

export const configApi = {
  getFeatures: () => apiRequest<AppFeatureFlags>('/api/config/features', { method: 'GET' }),
};
