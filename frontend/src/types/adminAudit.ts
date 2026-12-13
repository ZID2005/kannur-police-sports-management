import type { BackendAuditEntityType } from '@/api/client';

export type AuditCategoryFilter = 'ALL' | 'FACILITIES' | 'SLOTS' | 'PAYMENTS' | 'ACCOUNTS';

export type AuditEntityFilter = 'ALL' | BackendAuditEntityType;

export interface AuditCategoryTabItem {
  id: AuditCategoryFilter;
  label: string;
}

export interface AuditStatCardData {
  id: string;
  label: string;
  value: string;
  icon: string;
  iconBgClass: string;
  iconTextClass: string;
  trendText?: string;
  trendIcon?: string;
  metaItems: {
    text: string;
    className?: string;
  }[];
}

export interface AuditMetadataBadge {
  label: string;
  tone: 'neutral' | 'primary' | 'amber' | 'emerald' | 'error';
}

export interface AuditTariffDiffItem {
  bookingType: string;
  oldPublicBaseFee: number | null;
  newPublicBaseFee: number | null;
  oldGovtRate: number | null;
  newGovtRate: number | null;
  oldGstPercent: number | null;
  newGstPercent: number | null;
}

export interface AuditSlotPricingDiffItem {
  slotId: string;
  windowLabel: string;
  oldTierLabel: string | null;
  newTierLabel: string | null;
  oldPublicRate: number;
  newPublicRate: number;
  oldGovtRate: number;
  newGovtRate: number;
  oldHalfPublicRate: number | null;
  newHalfPublicRate: number | null;
  oldHalfGovtRate: number | null;
  newHalfGovtRate: number | null;
}

export interface AuditLogEntry {
  id: string;
  isoTimestamp: string;
  date: string;
  timeIst: string;
  officerInitials: string;
  officerAvatarClass: string;
  officerName: string;
  officerUsername: string;
  officerRole: string;
  ipAddress: string;
  actionCategory: string;
  categoryLabel: string;
  categoryBadgeClass: string;
  categoryDotClass: string;
  entityType: BackendAuditEntityType;
  entityLabel: string;
  entityBadgeClass: string;
  actionTitle: string;
  targetRefId: string;
  targetLabel: string;
  reason: string;
  revisionReason?: string | null;
  tariffDiffs?: AuditTariffDiffItem[];
  slotPricingDiffs?: AuditSlotPricingDiffItem[];
  metaBadges: AuditMetadataBadge[];
}
