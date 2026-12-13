import type {
  ApiAdminMemberDirectoryItem,
  ApiAuditLog,
  ApiMembership,
  ApiPaymentRecord,
  BackendAuditEntityType,
  BackendPaymentStatus,
  BackendRenewalStatus,
} from '@/api/client';
import {
  adminApplicantPortraitUrl,
  adminDocumentIdThumbUrl,
} from '@/data/mockData';
import type {
  AdminMembershipApplication,
  AdminMembershipStatus,
} from '@/types/adminMemberships';
import type { PaymentTransactionRow } from '@/types/adminOps';
import type {
  AuditLogEntry,
  AuditMetadataBadge,
  AuditSlotPricingDiffItem,
  AuditTariffDiffItem,
} from '@/types/adminAudit';
import { formatIstDate, formatIstTime, getTodayIstIso } from '@/utils/istDate';

function getInitials(name?: string | null): string {
  const parts = (name ?? 'KC').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function mapBackendMembershipStatusToUi(
  m: ApiMembership
): AdminMembershipStatus {
  switch (m.status) {
    case 'APPROVED_UNPAID':
    case 'ACTIVE':
      return 'APPROVED';
    case 'REJECTED':
    case 'SUSPENDED':
    case 'EXPIRED':
      return 'REJECTED';
    case 'PENDING_APPROVAL':
    default:
      return m.officer_remarks ? 'REVISION_REQUESTED' : 'PENDING_APPROVAL';
  }
}

export function mapApiMembershipToApplication(
  m: ApiMembership,
  capacityStats?: {
    active_and_approved_count: number;
    monthly_member_cap: number;
    remaining_slots: number;
  }
): AdminMembershipApplication {
  const fullName = m.user?.full_name ?? m.user?.username ?? 'Applicant';
  const username = m.user?.username ?? 'member';
  const isGovt = m.user?.role === 'GOVT_PERSONNEL';
  const uiStatus = mapBackendMembershipStatusToUi(m);

  const capTotal = capacityStats?.monthly_member_cap ?? m.facility?.monthly_member_cap ?? 300;
  const activeCount = capacityStats?.active_and_approved_count ?? 0;
  const remaining = capacityStats?.remaining_slots ?? Math.max(0, capTotal - activeCount);
  const capPct = Math.min(100, Math.round((activeCount / Math.max(1, capTotal)) * 100));

  const baseAmt = m.pricing_breakdown
    ? Number(m.pricing_breakdown.taxable_subtotal)
    : m.calculated_tariff
      ? Number(m.calculated_tariff.base_amount)
      : 0;
  const gstRate = m.pricing_breakdown
    ? Number(m.pricing_breakdown.gst_rate)
    : m.calculated_tariff
      ? Number(m.calculated_tariff.gst_percent)
      : 0;
  const gstAmt = m.pricing_breakdown
    ? Number(m.pricing_breakdown.gst_amount)
    : m.calculated_tariff
      ? Number(m.calculated_tariff.gst_amount)
      : Math.round(baseAmt * (gstRate / 100) * 100) / 100;
  const totalAmt = m.pricing_breakdown
    ? Number(m.pricing_breakdown.final_total_paid)
    : m.calculated_tariff
      ? Number(m.calculated_tariff.total_amount)
      : Math.round((baseAmt + gstAmt) * 100) / 100;
  const concessionPct = m.pricing_breakdown?.concession_percent ?? 0;

  const feeFormatted = `₹${totalAmt.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  const feeShort = `₹${Math.round(totalAmt).toLocaleString('en-IN')}`;

  const createdLabel = new Date(m.created_at).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  const statusLabelMap: Record<ApiMembership['status'], string> = {
    PENDING_APPROVAL: m.officer_remarks
      ? 'Revision Requested (Pending Resubmission)'
      : 'Pending Officer Approval',
    APPROVED_UNPAID: `Approved — Payment Unlocked (${feeShort})`,
    ACTIVE: `Active Pass • Settled (${feeShort})`,
    REJECTED: 'Application Rejected',
    SUSPENDED: 'Membership Suspended',
    EXPIRED: 'Membership Expired',
  };

  const timeline = (m.status_timeline ?? []).map((step, idx) => ({
    id: `tl-${m.id}-${idx}`,
    title: step.description,
    subtitle: step.timestamp
      ? new Date(step.timestamp).toLocaleString('en-IN')
      : step.officer_remarks
        ? `Remarks: ${step.officer_remarks}`
        : `Stage: ${step.stage}`,
    state: (step.completed
      ? 'COMPLETED'
      : m.status === 'REJECTED' || m.status === 'SUSPENDED'
        ? 'REJECTED'
        : m.officer_remarks
          ? 'REVISION'
          : 'CURRENT') as 'COMPLETED' | 'CURRENT' | 'REJECTED' | 'REVISION',
  }));

  if (timeline.length === 0) {
    timeline.push({
      id: `tl-${m.id}-0`,
      title: 'Application Submitted to Synthetic Track Queue',
      subtitle: createdLabel,
      state: 'COMPLETED',
    });
  }

  return {
    id: m.id,
    dossierNumber: m.pass_code,
    applicantName: fullName,
    shortTitleName: fullName,
    initials: getInitials(fullName),
    avatarTone: isGovt ? 'primary' : 'secondary',
    tagLabel: isGovt ? 'Govt Personnel' : 'General Public',
    tagTone: isGovt ? 'primary' : 'neutral',
    designation: isGovt
      ? `Government Personnel • @${username}`
      : `Citizen Applicant • @${username}`,
    organizationLabel: isGovt ? 'Govt / Police Concession' : 'General Public',
    organizationHighlight: isGovt,
    category: isGovt ? 'POLICE_GOVT' : 'PUBLIC',
    facilityPlanLabel:
      m.facility?.code === 'BADMINTON_COURT'
        ? 'Monthly Indoor Badminton Batch'
        : m.duration_months === 6
          ? `6-Month Synthetic Track Pass (${m.session_window})`
          : `1-Month Synthetic Track Pass (${m.session_window})`,
    facilityFullTitle: m.facility?.name ?? 'Synthetic 400m Athletic Track',
    facilityLocation: 'Police Parade Grounds, Kannur Headquarters',
    slotAllocationBadge: `${m.session_window} WINDOW`,
    declaredPurpose: 'Synthetic 400m Track athletic conditioning and fitness training.',
    trackCapacityPercent: capPct,
    trackCapacityDash: `${capPct}, 100`,
    trackOpenSlotsLabel: `${remaining} Slots Open`,
    submittedAtLabel: createdLabel,
    submittedFullTimestamp: new Date(m.created_at).toLocaleString('en-IN'),
    status: uiStatus,
    statusLabel: statusLabelMap[m.status] ?? m.status,
    statusHeaderLabel: `Status: ${m.status}`,
    slaLabel: `Member Cap: ${activeCount} / ${capTotal}`,
    isOver24h:
      m.status === 'PENDING_APPROVAL' &&
      Date.now() - new Date(m.created_at).getTime() > 24 * 60 * 60 * 1000,
    primaryActionLabel:
      m.status === 'PENDING_APPROVAL' ? 'Approve' : 'View Dossier',
    secondaryActionLabel:
      m.status === 'PENDING_APPROVAL' ? 'Review Dossier' : undefined,
    photoUrl: m.user?.profile_photo_url || adminApplicantPortraitUrl,
    photoAlt: `${fullName} profile photo`,
    profileVerificationLabel: 'Verified Portal Profile',
    concessionBannerText: isGovt
      ? 'Government Personnel Concession — '
      : 'Public Citizen Tariff — ',
    concessionHighlightText: isGovt
      ? concessionPct > 0
        ? `${concessionPct}% Subsidized Monthly Pass`
        : 'Subsidized Monthly Pass'
      : `Standard Monthly Rate + ${gstRate}% GST`,
    dobAgeLabel: 'Verified Portal Profile',
    gender: 'Registered Member',
    fatherName: m.user?.email || 'Portal Account',
    deputedUnit: isGovt ? 'Government Service Unit' : 'Citizen Sports Quota',
    deputedLocation: 'Kannur District, Kerala',
    intranetStatusLabel: m.user?.account_status ?? 'ACTIVE',
    intranetSubtext: `User Role: ${m.user?.role ?? 'PUBLIC'}`,
    syncBadgeLabel: m.status,
    presentAddressWard: 'Kannur City Jurisdiction',
    presentAddressLines: ['Registered via KCP Intranet Portal', `Username: @${username}`],
    permanentAddressRelation: 'Identical',
    permanentAddressLines: ['Registered via KCP Intranet Portal', `Pass Code: ${m.pass_code}`],
    documentFileName: m.govt_service_proof_url
      ? m.govt_service_proof_url.split('/').pop() || 'Service_Proof_Document.pdf'
      : 'Public_Portal_Declaration.pdf',
    documentFileSize: m.govt_service_proof_url ? 'Verified Link' : 'Digital Record',
    documentSignBadge: m.govt_service_proof_url ? 'Proof Attached' : 'Standard Application',
    documentDeptTitle: 'Kannur City Police Sports Council',
    documentDeptSubtitle: m.govt_service_proof_url
      ? m.govt_service_proof_url
      : 'Synthetic Track Membership Dossier',
    documentThumbUrl: adminDocumentIdThumbUrl,
    documentThumbAlt: 'Dossier credential document preview',
    documentCardHolder: fullName.toUpperCase(),
    documentCardRole: isGovt ? 'Government Personnel' : 'Public Member',
    documentCardMeta: `PASS: ${m.pass_code} • ${m.duration_months} MO`,
    documentHash: m.status === 'ACTIVE' ? `PASS: ${m.pass_code}` : 'Pending Activation',
    documentVaultBadge: m.status === 'ACTIVE' ? 'Active Pass' : 'In Review Queue',
    clearanceChecks: [
      {
        id: 'cap',
        title: '300-Member Capacity Compliance',
        subtitle: `${activeCount} / ${capTotal} active or approved slots occupied`,
        icon: 'groups',
        badgeText: remaining > 0 ? 'AVAILABLE' : 'FULL',
        status: remaining > 0 ? 'CLEAR' : 'FLAGGED',
      },
      {
        id: 'proof',
        title: 'Eligibility & Service Proof',
        subtitle: isGovt
          ? m.govt_service_proof_url || 'Service proof URL attached'
          : 'Public membership application',
        icon: 'badge',
        badgeText: isGovt ? (m.govt_service_proof_url ? 'ATTACHED' : 'MISSING') : 'PUBLIC',
        status: isGovt && !m.govt_service_proof_url ? 'PENDING' : 'CLEAR',
      },
      {
        id: 'account',
        title: 'Portal Account Status',
        subtitle: `@${username} • ${m.user?.account_status ?? 'ACTIVE'}`,
        icon: 'verified_user',
        badgeText: m.user?.account_status ?? 'ACTIVE',
        status: m.user?.account_status === 'ACTIVE' ? 'CLEAR' : 'FLAGGED',
      },
    ],
    timeline,
    defaultOfficerRemarks:
      m.officer_remarks ||
      (isGovt
        ? 'Verified service proof credentials. Approved for subsidized Synthetic Track membership.'
        : 'Application verified against 300-member capacity cap. Approved for fee settlement.'),
    feeAmountFormatted: feeFormatted,
    feeShortFormatted: feeShort,
    feeTaxBadge: `Incl. ${gstRate}% GST`,
    digitalSignatureTokenId: m.pass_code,
  };
}

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getPaymentStatusLabel(status: BackendPaymentStatus): string {
  switch (status) {
    case 'SETTLED':
      return 'Completed';
    case 'PENDING_RECONCILIATION':
      return 'Pending';
    case 'FAILED':
      return 'Failed';
    case 'REFUNDED':
      return 'Refunded';
  }
}

export function mapApiPaymentToRow(p: ApiPaymentRecord): PaymentTransactionRow {
  const memberName = p.user?.full_name ?? p.user?.username ?? 'Portal Member';
  const memberUsername = p.user?.username ?? 'member';
  const userCategory: 'PUBLIC' | 'GOVT_PERSONNEL' =
    p.user_category ??
    (p.user?.role === 'GOVT_PERSONNEL' ? 'GOVT_PERSONNEL' : 'PUBLIC');
  const isGovt = userCategory === 'GOVT_PERSONNEL';

  const breakdown = p.pricing_breakdown;
  const taxableSubtotal = Number(breakdown?.taxable_subtotal ?? p.base_amount ?? 0);
  const baseFee = Number(breakdown?.base_fee ?? taxableSubtotal);
  const concessionDiscount = Number(breakdown?.concession_discount ?? 0);
  const concessionPercent = Number(breakdown?.concession_percent ?? 0);
  const gstRate = Number(breakdown?.gst_rate ?? 18);
  const gstAmount = Number(breakdown?.gst_amount ?? p.gst_amount ?? 0);
  const quotedTotal = Number(breakdown?.final_total_paid ?? p.total_amount ?? 0);
  const isUnsettled = p.status === 'FAILED' || p.status === 'PENDING_RECONCILIATION';
  const finalTotalPaid = isUnsettled ? 0 : quotedTotal;

  const createdDt = new Date(p.created_at);
  const dateLabel = formatIstDate(p.created_at, undefined, p.created_at);
  const timeLabel = formatIstTime(
    p.created_at,
    { hour: '2-digit', minute: '2-digit', hour12: true },
    ''
  );

  const refDetails = (p.reference_details ?? {}) as Record<string, unknown>;
  let facilityPurpose =
    p.reference_type === 'MEMBERSHIP' ? 'Monthly Pass' : 'Hourly Slot Booking';
  if (p.reference_type === 'MEMBERSHIP' && refDetails.duration_months) {
    facilityPurpose = `Monthly Pass (${String(refDetails.duration_months)} Mo)`;
  } else if (p.reference_type === 'SLOT_BOOKING' && refDetails.court_partition) {
    const part = String(refDetails.court_partition);
    const partLabel =
      part === 'HALF_A' ? 'Half Court A' : part === 'HALF_B' ? 'Half Court B' : 'Full Court';
    facilityPurpose = `Hourly Slot • ${partLabel}`;
  }

  const paymentChannel = p.payment_channel ?? null;
  const paymentModeLabel =
    paymentChannel === 'UPI_ONSITE'
      ? 'Department UPI (On-Site QR)'
      : paymentChannel === 'CASH'
        ? 'Cash (Counter)'
        : p.payment_mode === 'OFFICE_RECEIPT'
          ? 'Office Receipt'
          : 'Online Gateway';

  return {
    id: p.id,
    receiptId: p.receipt_no,
    memberAdminReceiptNo: p.member_admin_receipt_no ?? p.user?.admin_receipt_no ?? null,
    bookingOrPassRef: p.pass_or_booking_code ?? p.reference_id,
    isoTimestamp: createdDt.toISOString(),
    dateLabel,
    timeLabel,
    memberInitials: getInitials(memberName),
    avatarTone: isGovt ? 'primary' : 'secondary',
    memberName,
    memberUsername,
    userCategory,
    categoryLabel: isGovt ? 'Govt / Police' : 'Public',
    facilityCode: p.facility_code ?? 'SPORTS_FACILITY',
    facilityName: p.facility_name ?? p.facility_code ?? 'Sports Facility',
    facilityPurpose,
    paymentMode: p.payment_mode,
    paymentModeLabel,
    paymentChannel,
    externalReferenceNo: p.external_reference_no ?? null,
    notes: p.notes ?? null,
    baseFee,
    concessionDiscount,
    concessionPercent,
    taxableSubtotal,
    gstRate,
    gstAmount,
    finalTotalPaid,
    quotedTotal,
    baseFeeFormatted: formatInr(baseFee),
    concessionDiscountFormatted: formatInr(concessionDiscount),
    taxableSubtotalFormatted: formatInr(taxableSubtotal),
    gstAmountFormatted: formatInr(gstAmount),
    totalPaidFormatted: formatInr(finalTotalPaid),
    quotedTotalFormatted: formatInr(quotedTotal),
    status: p.status,
    statusLabel: getPaymentStatusLabel(p.status),
    gatewayProvider: p.gatewayProvider ?? null,
    gatewayOrderId: p.gatewayOrderId ?? null,
    gatewayPaymentId: p.gatewayPaymentId ?? null,
    gatewayRefundId: p.gatewayRefundId ?? null,
    refundedAmount: p.refundedAmount ?? null,
    refundStatus: p.refundStatus ?? 'NONE',
    refundedAt: p.refundedAt ?? null,
    recordedByOfficerName:
      p.recorded_by_officer?.full_name ?? p.recorded_by_officer?.username ?? null,
  };
}

const AUDIT_ACTION_META: Record<
  string,
  {
    label: string;
    badgeClass: string;
    dotClass: string;
  }
> = {
  FACILITY_CREATED: {
    label: 'Facility Created',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_UPDATED: {
    label: 'Facility Updated',
    badgeClass: 'bg-primary-fixed text-on-primary-fixed border border-primary/20',
    dotClass: 'bg-primary',
  },
  FACILITY_TARIFF_UPDATED: {
    label: 'Tariff Revised',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_STATUS_UPDATED: {
    label: 'Facility Status Toggled',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  FACILITY_SLOT_CREATED: {
    label: 'Slot Created',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_SLOT_UPDATED: {
    label: 'Slot Edited',
    badgeClass: 'bg-primary-fixed text-on-primary-fixed border border-primary/20',
    dotClass: 'bg-primary',
  },
  SLOT_PRICING_UPDATED: {
    label: 'Slot Pricing Revised',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_SLOT_BLOCKED: {
    label: 'Slot Blocked',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  FACILITY_SLOT_UNBLOCKED: {
    label: 'Slot Unblocked',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_SLOT_DELETED: {
    label: 'Slot Deleted',
    badgeClass: 'bg-error-container/60 text-on-error-container border border-error/25',
    dotClass: 'bg-error',
  },
  AUTHORITY_SLOT_BLOCK: {
    label: 'Authority Slot Block',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  AUTHORITY_SLOT_UNBLOCK: {
    label: 'Authority Block Cleared',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  FACILITY_WEEKLY_BLOCK_CREATED: {
    label: 'Weekly Block Created',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  FACILITY_WEEKLY_BLOCK_UPDATED: {
    label: 'Weekly Block Updated',
    badgeClass: 'bg-primary-fixed text-on-primary-fixed border border-primary/20',
    dotClass: 'bg-primary',
  },
  FACILITY_WEEKLY_BLOCK_DELETED: {
    label: 'Weekly Block Deleted',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  GOVT_PEN_APPROVED: {
    label: 'Officer PEN Approved',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  GOVT_PEN_DECLINED: {
    label: 'Officer PEN Declined',
    badgeClass: 'bg-error-container/60 text-on-error-container border border-error/25',
    dotClass: 'bg-error',
  },
  GOVT_PEN_REVOKED: {
    label: 'Officer PEN Revoked',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  MEMBERSHIP_REVIEW: {
    label: 'Membership Reviewed',
    badgeClass: 'bg-primary-fixed text-on-primary-fixed border border-primary/20',
    dotClass: 'bg-primary',
  },
  OFFICE_RECEIPT_PAYMENT: {
    label: 'Office Receipt Recorded',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  ADMIN_MEMBERSHIP_RENEWED: {
    label: 'On-Site Renewal',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  USER_STATUS_MODERATION: {
    label: 'Account Status Updated',
    badgeClass: 'bg-error-container/60 text-on-error-container border border-error/25',
    dotClass: 'bg-error',
  },
  ADMIN_PASSWORD_RESET: {
    label: 'Desk Password Reset',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  OFFICER_AUTH: {
    label: 'Officer Sign-In',
    badgeClass: 'bg-secondary-fixed text-on-secondary-fixed border border-secondary/20',
    dotClass: 'bg-secondary',
  },
  BOOKING_CANCELLATION: {
    label: 'Booking Cancelled',
    badgeClass: 'bg-surface-container text-secondary border border-outline-variant/40',
    dotClass: 'bg-secondary',
  },
  BOOKING_REFUND_INITIATED: {
    label: 'Refund Initiated',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-200/80',
    dotClass: 'bg-amber-600',
  },
  BOOKING_REFUND_PROCESSED: {
    label: 'Refund Processed',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dotClass: 'bg-emerald-600',
  },
  BOOKING_REFUND_FAILED: {
    label: 'Refund Failed',
    badgeClass: 'bg-error-container/60 text-on-error-container border border-error/25',
    dotClass: 'bg-error',
  },
  SYSTEM_SEED: {
    label: 'System Initialized',
    badgeClass: 'bg-surface-container text-secondary border border-outline-variant/40',
    dotClass: 'bg-secondary',
  },
};

function getEntityDisplay(entity: BackendAuditEntityType): {
  label: string;
  badgeClass: string;
} {
  switch (entity) {
    case 'FACILITY':
      return { label: 'FACILITY', badgeClass: 'bg-primary-fixed/80 text-primary' };
    case 'SLOT':
      return { label: 'SLOT', badgeClass: 'bg-amber-50 text-amber-800' };
    case 'PAYMENT':
      return { label: 'PAYMENT', badgeClass: 'bg-emerald-50 text-emerald-800' };
    case 'USER':
      return { label: 'ACCOUNT', badgeClass: 'bg-secondary-fixed text-secondary' };
    default:
      return { label: 'SYSTEM', badgeClass: 'bg-surface-container text-on-surface-variant' };
  }
}

export function mapApiAuditLogToEntry(log: ApiAuditLog): AuditLogEntry {
  const dt = new Date(log.created_at);
  const details = (log.details ?? {}) as Record<string, unknown>;
  const officerName =
    log.officer?.full_name ?? log.officer?.username ?? log.officer_username ?? 'System Officer';
  const officerUsername =
    log.officer?.username ?? log.officer_username ?? String(details.officer_username ?? 'officer');
  const officerRole =
    log.officer?.role ?? log.officer_role ?? String(details.officer_role ?? 'STAFF_ADMIN');
  const cat = log.action_category.toUpperCase();

  const entityType: BackendAuditEntityType =
    log.target_entity ??
    (cat.startsWith('FACILITY_SLOT_') ||
      cat.startsWith('FACILITY_WEEKLY_BLOCK_') ||
      cat.startsWith('AUTHORITY_SLOT_') ||
      cat.startsWith('SLOT_PRICING') ||
      cat.includes('BOOKING')
      ? 'SLOT'
      : cat.startsWith('FACILITY_')
        ? 'FACILITY'
        : cat.includes('PAYMENT') || cat.includes('RECEIPT') || cat === 'ADMIN_MEMBERSHIP_RENEWED'
          ? 'PAYMENT'
          : cat.includes('USER_STATUS') ||
              cat === 'OFFICER_AUTH' ||
              cat === 'ADMIN_PASSWORD_RESET' ||
              cat.startsWith('GOVT_PEN_') ||
              cat === 'MEMBERSHIP_REVIEW'
            ? 'USER'
            : 'SYSTEM');

  const actionMeta = AUDIT_ACTION_META[cat] ?? {
    label: cat.replace(/_/g, ' '),
    badgeClass: 'bg-surface-container text-secondary border border-outline-variant/40',
    dotClass: 'bg-secondary',
  };

  const entityMeta = getEntityDisplay(entityType);

  const metaBadges: AuditMetadataBadge[] = [];
  const blockType = details.block_type ?? details.block_status;
  if (blockType === 'BLOCKED_MAINTENANCE') {
    metaBadges.push({ label: 'Maintenance Block', tone: 'amber' });
  } else if (blockType === 'RESERVED_DEPARTMENT') {
    metaBadges.push({ label: 'Department Reserved', tone: 'primary' });
  }

  if (details.previous_status && details.new_status) {
    metaBadges.push({
      label: `${String(details.previous_status)} → ${String(details.new_status)}`,
      tone: details.new_status === 'ACTIVE' ? 'emerald' : 'amber',
    });
  }

  if (details.start_time && details.end_time) {
    metaBadges.push({
      label: `${String(details.start_time)}–${String(details.end_time)}${details.date ? ` (${String(details.date)})` : ''
        }`,
      tone: 'neutral',
    });
  }

  if (details.total_amount) {
    metaBadges.push({
      label: `₹${Number(details.total_amount).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      tone: 'emerald',
    });
  }

  if (typeof details.admin_receipt_no === 'string' && details.admin_receipt_no.trim()) {
    metaBadges.push({
      label: `Receipt #${details.admin_receipt_no.trim()}`,
      tone: 'primary',
    });
  }

  if (typeof details.payment_method_label === 'string' && details.payment_method_label.trim()) {
    metaBadges.push({
      label: details.payment_method_label.trim(),
      tone: 'neutral',
    });
  }

  if (
    typeof details.old_valid_until === 'string' &&
    typeof details.new_valid_until === 'string' &&
    details.new_valid_until.trim()
  ) {
    metaBadges.push({
      label: `${details.old_valid_until} → ${details.new_valid_until}`,
      tone: 'emerald',
    });
  }

  if (details.public_rate !== undefined && details.govt_rate !== undefined) {
    metaBadges.push({
      label: `Public ₹${String(details.public_rate)} / Govt ₹${String(details.govt_rate)}`,
      tone: 'primary',
    });
  }

  const rawTierDiffs = Array.isArray(details.tier_diffs)
    ? (details.tier_diffs as Array<Record<string, unknown>>)
    : [];

  const tariffDiffs: AuditTariffDiffItem[] = rawTierDiffs.map((td) => {
    const oldPub = td.old_public_rate ?? td.old_public_base_fee;
    const newPub = td.new_public_rate ?? td.new_public_base_fee;
    return {
      bookingType: String(td.booking_type ?? 'FULL_COURT'),
      oldPublicBaseFee: oldPub != null ? Number(oldPub) : null,
      newPublicBaseFee: newPub != null ? Number(newPub) : null,
      oldGovtRate: td.old_govt_rate != null ? Number(td.old_govt_rate) : null,
      newGovtRate: td.new_govt_rate != null ? Number(td.new_govt_rate) : null,
      oldGstPercent: td.old_gst_percent != null ? Number(td.old_gst_percent) : null,
      newGstPercent: td.new_gst_percent != null ? Number(td.new_gst_percent) : null,
    };
  });

  for (const td of tariffDiffs) {
    const tierLabel = td.bookingType.replace(/_/g, ' ');
    const parts: string[] = [];
    if (td.oldPublicBaseFee !== td.newPublicBaseFee && td.newPublicBaseFee !== null) {
      parts.push(
        `Pub ₹${td.oldPublicBaseFee ?? '—'}→₹${td.newPublicBaseFee}`
      );
    }
    if (td.oldGovtRate !== td.newGovtRate && td.newGovtRate !== null) {
      parts.push(
        `Govt ₹${td.oldGovtRate ?? '—'}→₹${td.newGovtRate}`
      );
    }
    if (td.oldGstPercent !== td.newGstPercent && td.newGstPercent !== null) {
      parts.push(
        `GST ${td.oldGstPercent ?? '—'}%→${td.newGstPercent}%`
      );
    }
    if (parts.length > 0) {
      metaBadges.push({
        label: `${tierLabel}: ${parts.join(' · ')}`,
        tone: 'primary',
      });
    }
  }

  const rawSlotPricingDiffs = Array.isArray(details.slot_pricing_diffs)
    ? (details.slot_pricing_diffs as Array<Record<string, any>>)
    : [];

  const slotPricingDiffs: AuditSlotPricingDiffItem[] = rawSlotPricingDiffs.map((sd, index) => ({
    slotId: String(sd.slot_id ?? `slot-${index}`),
    windowLabel: `${String(sd.start_time ?? '')}–${String(sd.end_time ?? '')}`,
    oldTierLabel: sd.before?.pricing_tier_label ?? null,
    newTierLabel: sd.after?.pricing_tier_label ?? null,
    oldPublicRate: Number(sd.before?.effective_public_rate ?? 0),
    newPublicRate: Number(sd.after?.effective_public_rate ?? 0),
    oldGovtRate: Number(sd.before?.effective_govt_rate ?? 0),
    newGovtRate: Number(sd.after?.effective_govt_rate ?? 0),
    oldHalfPublicRate:
      sd.before?.effective_half_court_public_rate != null
        ? Number(sd.before.effective_half_court_public_rate)
        : null,
    newHalfPublicRate:
      sd.after?.effective_half_court_public_rate != null
        ? Number(sd.after.effective_half_court_public_rate)
        : null,
    oldHalfGovtRate:
      sd.before?.effective_half_court_govt_rate != null
        ? Number(sd.before.effective_half_court_govt_rate)
        : null,
    newHalfGovtRate:
      sd.after?.effective_half_court_govt_rate != null
        ? Number(sd.after.effective_half_court_govt_rate)
        : null,
  }));

  if (slotPricingDiffs.length > 0) {
    if (typeof details.pricing_tier_label === 'string' && details.pricing_tier_label.trim()) {
      metaBadges.push({
        label: details.pricing_tier_label.trim(),
        tone: 'primary',
      });
    } else if (details.update_mode === 'RESET_TO_BASE') {
      metaBadges.push({
        label: 'Reset to Base Tariff',
        tone: 'neutral',
      });
    }
    metaBadges.push({
      label: `${slotPricingDiffs.length} ${slotPricingDiffs.length === 1 ? 'Slot' : 'Slots'}`,
      tone: 'emerald',
    });
  }

  const revisionReason =
    typeof details.revision_reason === 'string' && details.revision_reason.trim()
      ? details.revision_reason.trim()
      : null;

  const conciseReason =
    revisionReason ||
    log.reason ||
    (typeof details.reason === 'string' && details.reason) ||
    (typeof details.internal_reason === 'string' && details.internal_reason) ||
    (typeof details.ban_reason === 'string' && details.ban_reason) ||
    (typeof details.remarks === 'string' && details.remarks) ||
    log.action_description;

  const targetLabel =
    log.target_entity_label ||
    String(details.facility_name ?? details.facility_code ?? log.target_ref_id ?? 'System Record');

  return {
    id: log.id,
    isoTimestamp: log.timestamp ?? (Number.isNaN(dt.getTime()) ? log.created_at : dt.toISOString()),
    date: formatIstDate(dt, { day: '2-digit', month: 'short', year: 'numeric' }, log.created_at),
    timeIst: formatIstTime(
      dt,
      { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false },
      '00:00:00'
    ),
    officerInitials: getInitials(officerName),
    officerAvatarClass: 'bg-primary-fixed text-primary',
    officerName,
    officerUsername,
    officerRole,
    ipAddress: log.ip_address,
    actionCategory: cat,
    categoryLabel: actionMeta.label,
    categoryBadgeClass: actionMeta.badgeClass,
    categoryDotClass: actionMeta.dotClass,
    entityType,
    entityLabel: entityMeta.label,
    entityBadgeClass: entityMeta.badgeClass,
    actionTitle: log.action_description,
    targetRefId: log.target_ref_id || log.id.slice(0, 12),
    targetLabel,
    reason: conciseReason,
    revisionReason,
    ...(tariffDiffs.length > 0 ? { tariffDiffs } : {}),
    ...(slotPricingDiffs.length > 0 ? { slotPricingDiffs } : {}),
    metaBadges,
  };
}

export interface AdminMemberPassDisplay {
  planLabel: string;
  renewalStatus: BackendRenewalStatus | null;
  daysRemaining: number | null;
  validUntilLabel: string | null;
}

function formatUtcShortDate(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const formatted = formatIstDate(
    dateStr.slice(0, 10),
    { day: '2-digit', month: 'short', year: 'numeric' },
    ''
  );
  return formatted || null;
}

function computeIstDaysRemaining(validUntil?: string | null): number | null {
  if (!validUntil) return null;
  const todayIstStr = getTodayIstIso();
  const todayMs = Date.parse(`${todayIstStr}T00:00:00Z`);
  const endMs = Date.parse(`${validUntil.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(todayMs) || !Number.isFinite(endMs)) return null;
  return Math.round((endMs - todayMs) / 86_400_000);
}

/**
 * Formats pass badge, canonical plan title (`6-Month Synthetic Track Pass`), and `Valid until` date
 * consistently for Admin Members Registry rows without falling back to placeholders.
 */
export function formatAdminMemberPassDisplay(
  member: ApiAdminMemberDirectoryItem
): AdminMemberPassDisplay {
  const planLabel =
    member.renewal_fee_preview?.plan_label ??
    member.active_pass_plan ??
    (member.membership_facility_code === 'BADMINTON_COURT'
      ? 'Monthly Indoor Badminton Batch'
      : member.membership_duration_months === 6
        ? '6-Month Synthetic Track Pass'
        : member.membership_duration_months === 1
          ? '1-Month Synthetic Track Pass'
          : member.membership_facility_name ?? 'Facility Subscription');

  const computedDays =
    typeof member.days_remaining === 'number' && Number.isFinite(member.days_remaining)
      ? member.days_remaining
      : computeIstDaysRemaining(member.valid_until);

  let renewalStatus = member.renewal_status;
  if (!renewalStatus && member.membership_status === 'ACTIVE' && computedDays !== null) {
    renewalStatus =
      computedDays < 0 ? 'RENEWAL_NEEDED' : computedDays <= 5 ? 'EXPIRING_SOON' : 'ACTIVE';
  }

  return {
    planLabel,
    renewalStatus,
    daysRemaining: computedDays,
    validUntilLabel: formatUtcShortDate(member.valid_until),
  };
}
