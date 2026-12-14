import type {
  ApiPaymentPricingBreakdown,
  AvailabilityDayStatus,
  BackendBookingActivityMode,
  BackendBookingLockMode,
  BackendCourtPartition,
  BackendGstMode,
  BackendPaymentMode,
  BackendPaymentStatus,
  BackendRefundStatus,
  BackendSlotBookingStatus,
  BackendUserRole,
  FacilityOperationalStatus,
  PublicSlotOperationalStatus,
} from '@/api/client';

export interface BookingCourtOption {
  id: 'full' | 'half_a' | 'half_b';
  partition: BackendCourtPartition;
  label: string;
  shortName: string;
  turfBadge: string;
  icon: string;
  hourlyRate: number;
  standardHourlyRate: number;
  concessionDiscount: number;
  concessionPercent: number;
  gstRate: number;
}

export interface BookingVenue {
  id: string;
  code: string;
  name: string;
  category: string;
  badge: string;
  subtitle: string;
  priceLabel: string;
  imageUrl: string | null;
  imageAlt: string;
  operationalStatus: FacilityOperationalStatus;
  rateBannerText: string;
  policyBadge: string;
  operatingHoursText: string;
  dailyUserHourCap: number;
  slotDurationMins: number;
  isPartitionable: boolean;
  gstMode: BackendGstMode;
  gstRate?: number;
  bookingLockMode: BackendBookingLockMode;
  slotCapacity: number;
  courtOptions: BookingCourtOption[];
  athleticMeetPublicRate?: number;
  athleticMeetGovtRate?: number;
  athleticMeetGstRate?: number;
  admissionFeePublicRate?: number;
  admissionFeeGovtRate?: number;
  tournamentPublicRate?: number;
  tournamentGovtRate?: number;
  tournamentGstRate?: number;
}

export interface BookingDateOption {
  id: string;
  dayShort: string;
  dateNum: string;
  monthShort?: string;
  fullDateLabel: string;
  ticketDateLabel: string;
  slotsCountLabel: string;
  openSlots?: number;
  totalSlots?: number;
  availabilityStatus?: AvailabilityDayStatus;
  isToday?: boolean;
  isPast?: boolean;
}

export interface BookingTimeSlot {
  id: string;
  startTime: string;
  endTime: string;
  session: 'morning' | 'evening';
  timeLabel: string;
  summaryTimeLabel: string;
  status:
    | 'available'
    | 'booked'
    | 'held'
    | 'past'
    | 'blocked_maintenance'
    | 'reserved_department'
    | 'facility_unavailable';
  isPast?: boolean;
  operationalStatus: PublicSlotOperationalStatus;
  operationalLabel: string | null;
  operationalReason: string | null;
  sessionTag: string;
  durationLabel: string;
  pricingTierLabel: string | null;
  isCustomSlotPrice: boolean;
  hourlyRate: number;
  standardHourlyRate: number;
  concessionDiscount: number;
  concessionPercent: number;
  gstRate: number;
  gstMode: BackendGstMode;
  bookingLockMode: BackendBookingLockMode;
  maxCapacity: number;
  bookedCount: number;
  remainingCapacity: number;
  restrictedToRole?: BackendUserRole | null;
  minBatchMembers?: number | null;
  isWeeklyBlock: boolean;
  weeklyBlockLabel: string | null;
  isWeekendRateApplied: boolean;
  dayType: 'WEEKDAY' | 'WEEKEND';
}

export interface BookingRegistrant {
  name: string;
  registrantId: string;
  email: string;
  accountBadge: string;
  isGovt: boolean;
}

export interface BookingPortalMeta {
  portalBadge: string;
  title: string;
  statusPillText: string;
  calendarMonthLabel: string;
  morningTitle: string;
  morningRange: string;
  morningBadge: string;
  eveningTitle: string;
  eveningRange: string;
  eveningBadge: string;
  slotPolicyNotice: string;
  gstRate: number;
  floodlightChargeLabel: string;
  cancellationNotice: string;
  supportDeskTitle: string;
  supportDeskSubtitle: string;
  supportBadge: string;
}

export interface BookingReceiptData {
  ownerUserId?: string;
  bookingId?: string;
  bookingReference: string;
  receiptNo?: string | null;
  status: BackendSlotBookingStatus;
  paymentStatus?: BackendPaymentStatus | null;
  hasSettledPayment?: boolean;
  isHoldExpired?: boolean;
  holdExpiresAt?: string | null;
  venueName: string;
  facilityCode?: string;
  courtPartition: BackendCourtPartition;
  courtModeLabel: string;
  activityMode?: BackendBookingActivityMode;
  dateLabel: string;
  timeSlotLabel: string;
  bookingDateIso?: string;
  startTime?: string;
  endTime?: string;
  durationHours?: number;
  sessionNote?: string;
  pricingTierLabel?: string | null;
  gstMode?: BackendGstMode;
  memberName: string;
  memberUsername?: string;
  userCategory: 'PUBLIC' | 'GOVT_PERSONNEL';
  paymentMode?: BackendPaymentMode | null;
  paidAt?: string | null;
  gatewayProvider?: string | null;
  gatewayPaymentId?: string | null;
  gatewayOrderId?: string | null;
  gatewayRefundId?: string | null;
  refundedAmount?: string | null;
  refundStatus?: BackendRefundStatus | null;
  refundedAt?: string | null;
  pricingBreakdown: ApiPaymentPricingBreakdown;
}
