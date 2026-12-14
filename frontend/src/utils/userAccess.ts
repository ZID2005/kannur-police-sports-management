import type { ApiMembership } from '../api/client';
import { getTodayIstIso } from './istDate';

export const LATEST_BOOKING_RECEIPT_KEY = 'kcp_latest_booking_receipt';
export const ACTIVATED_PASS_STORAGE_KEY = 'kcp_activated_pass';

export interface UserAccessSubject {
  role?: string | null;
  govtVerificationStatus?: string | null;
  govt_verification_status?: string | null;
}

/**
 * Removes user-scoped booking receipt and pass caches from browser sessionStorage.
 */
export function clearUserSessionCaches(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(LATEST_BOOKING_RECEIPT_KEY);
    window.sessionStorage.removeItem(ACTIVATED_PASS_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability
  }
}

/**
 * Returns true only for Admin-approved Govt / Police Personnel accounts.
 */
export function isVerifiedGovtUser(user?: UserAccessSubject | null): boolean {
  if (!user || user.role !== 'GOVT_PERSONNEL') return false;
  const status = user.govtVerificationStatus ?? user.govt_verification_status;
  return status === 'APPROVED';
}

/**
 * Checks whether a membership pass is genuinely active and unexpired in IST.
 */
export function isTrackPassEffectivelyActive(
  membership?: ApiMembership | null,
  now: Date = new Date(),
): boolean {
  if (!membership || membership.status !== 'ACTIVE') return false;
  if (membership.renewal_status === 'RENEWAL_NEEDED') return false;
  if (!membership.renewal_status) {
    const validUntil = membership.valid_until ?? membership.end_date;
    if (validUntil && validUntil.slice(0, 10) < getTodayIstIso(now)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the accurate UI category badge label for an authenticated account.
 */
export function getUserRoleDisplayLabel(
  user?: UserAccessSubject | null,
): 'Staff Admin' | 'Govt / Police' | 'General Public' {
  if (user?.role === 'STAFF_ADMIN') return 'Staff Admin';
  if (isVerifiedGovtUser(user)) return 'Govt / Police';
  return 'General Public';
}
