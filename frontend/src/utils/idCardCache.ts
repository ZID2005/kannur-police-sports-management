import { membershipsApi, type ApiMembership } from '@/api/client';
import type { RenderedMemberIdCardAssets } from '@/utils/idCardCanvas';

export const ID_CARD_TEMPLATE_VERSION = 'v8' as const;

interface CachedMembershipsEntry {
  userId: string;
  memberships: ApiMembership[];
  fetchedAt: number;
}

let cachedMemberships: CachedMembershipsEntry | null = null;
let inflightFetch: { userId: string; promise: Promise<ApiMembership[]> } | null = null;
const renderedAssetsCache = new Map<string, RenderedMemberIdCardAssets>();
const MAX_ASSET_CACHE_ENTRIES = 12;

export function buildMemberIdCardAssetCacheKey(params: {
  userId: string;
  membershipId: string;
  fullName: string;
  passCode: string;
  planName?: string | null;
  durationMonths?: number | null;
  sessionSlot: string;
  renewalStatus: string | null | undefined;
  daysRemaining: number | null | undefined;
  validUntil: string | null | undefined;
  photoDataUrl: string | null | undefined;
  qrVerificationUrl?: string | null;
}): string {
  const photoSig = params.photoDataUrl
    ? `${params.photoDataUrl.length}:${params.photoDataUrl.slice(-24)}`
    : 'none';
  return [
    ID_CARD_TEMPLATE_VERSION,
    params.userId,
    params.membershipId,
    params.fullName.trim(),
    params.passCode,
    params.planName ?? 'PLAN',
    params.durationMonths ?? 'NA',
    params.sessionSlot,
    params.renewalStatus ?? 'NONE',
    params.daysRemaining ?? 'NA',
    params.validUntil ?? 'NA',
    params.qrVerificationUrl ?? 'NO_QR',
    photoSig,
  ].join('|');
}

export function getCachedMemberIdCardAssets(
  key: string
): RenderedMemberIdCardAssets | null {
  return renderedAssetsCache.get(key) ?? null;
}

export function setCachedMemberIdCardAssets(
  key: string,
  assets: RenderedMemberIdCardAssets
): void {
  if (renderedAssetsCache.size >= MAX_ASSET_CACHE_ENTRIES) {
    const oldestKey = renderedAssetsCache.keys().next().value;
    if (oldestKey) renderedAssetsCache.delete(oldestKey);
  }
  renderedAssetsCache.set(key, assets);
}

export function getCachedUserMemberships(userId: string): ApiMembership[] | null {
  if (cachedMemberships && cachedMemberships.userId === userId) {
    return cachedMemberships.memberships;
  }
  return null;
}

export function setCachedUserMemberships(
  userId: string,
  memberships: ApiMembership[]
): void {
  cachedMemberships = {
    userId,
    memberships,
    fetchedAt: Date.now(),
  };
}

/**
 * Fetches `/api/memberships/my` with in-flight deduplication and updates the SWR cache.
 * Safe to invoke speculatively on `pointerenter`/`focus` of "My ID Card" links.
 */
export function fetchAndCacheUserMemberships(
  userId: string,
  options?: { force?: boolean }
): Promise<ApiMembership[]> {
  if (!options?.force && inflightFetch && inflightFetch.userId === userId) {
    return inflightFetch.promise;
  }

  const promise = membershipsApi
    .getMy()
    .then((res) => {
      // Only commit to cache if the same user is still active
      if (!cachedMemberships || cachedMemberships.userId === userId) {
        setCachedUserMemberships(userId, res.memberships);
      }
      return res.memberships;
    })
    .finally(() => {
      if (inflightFetch?.promise === promise) {
        inflightFetch = null;
      }
    });

  inflightFetch = { userId, promise };
  return promise;
}

/**
 * Gently prefetches `/api/memberships/my` if no fresh snapshot was fetched within the last 8 seconds.
 */
export function prefetchUserMemberships(userId?: string | null): void {
  if (!userId) return;
  if (
    cachedMemberships &&
    cachedMemberships.userId === userId &&
    Date.now() - cachedMemberships.fetchedAt < 8_000
  ) {
    return;
  }
  fetchAndCacheUserMemberships(userId).catch(() => {});
}

/**
 * Clears all cached member ID card data and rendered canvas textures on logout or user switch.
 */
export function clearIdCardCache(): void {
  cachedMemberships = null;
  inflightFetch = null;
  renderedAssetsCache.clear();
}
