import { getIndianFinancialYearCodeIst } from './time';

export const UNIFIED_GST_ID_REGEX = /^KCP-\d{4}-\d{6,}$/;
export const MEMBERSHIP_PASS_CODE_REGEX = /^KCP-MEM-\d{6,}$/;

// Serialization queue for minimal unit-test Prisma mocks that lack DB sequences
let mockAllocationQueue: Promise<void> = Promise.resolve();

async function withMockAllocationLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = mockAllocationQueue;
  let release!: () => void;
  mockAllocationQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export function formatUnifiedGstReceiptId(fyCode: string, seqNumber: number): string {
  const safeSeq = Math.max(1, Math.floor(seqNumber));
  return `KCP-${fyCode}-${String(safeSeq).padStart(6, '0')}`;
}

export function formatMembershipPassCode(seqNumber: number): string {
  const safeSeq = Math.max(1, Math.floor(seqNumber));
  return `KCP-MEM-${String(safeSeq).padStart(6, '0')}`;
}

export function parseUnifiedGstReceiptSeq(code: unknown, fyCode: string): number | null {
  if (typeof code !== 'string') return null;
  const pattern = new RegExp(`^KCP-${fyCode}-(\\d{6,})$`);
  const match = pattern.exec(code.trim().toUpperCase());
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num >= 1 ? num : null;
}

export function parseMembershipPassSeq(passCode: unknown): number | null {
  if (typeof passCode !== 'string') return null;
  const match = /^KCP-MEM-(\d{6,})$/.exec(passCode.trim().toUpperCase());
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num >= 1 ? num : null;
}

async function isGstIdUsed(tx: any, candidate: string): Promise<boolean> {
  const [bookingMatch, paymentMatch] = await Promise.all([
    typeof tx?.slotBooking?.findUnique === 'function'
      ? tx.slotBooking.findUnique({
          where: { booking_code: candidate },
          select: { id: true },
        })
      : Promise.resolve(null),
    typeof tx?.payment?.findUnique === 'function'
      ? tx.payment.findUnique({
          where: { receipt_no: candidate },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  return Boolean(bookingMatch || paymentMatch);
}

/**
 * Generates the next deterministic, GST Rule 46 compliant sequential ID (`KCP-<FY>-<6-digit>`,
 * e.g., `KCP-2627-000001`, strictly 15 chars <= 16 chars) scoped to the Indian Financial Year
 * (April 1 – March 31 IST).
 *
 * Resolution order (zero randomness, zero timestamps, zero arbitrary base offsets):
 * 1. In-memory DB native atomic counter (`tx.$nextGstReceiptId`)
 * 2. PostgreSQL FY-scoped sequence helper (`next_gst_receipt_id(fyCode)`) or `gst_receipt_seq`
 * 3. Deterministic max+1 scan fallback for minimal unit-test mocks
 */
export async function generateUnifiedGstReceiptId(
  tx: any,
  now: Date = new Date()
): Promise<string> {
  const fyCode = getIndianFinancialYearCodeIst(now);

  // 1. In-memory Prisma store deterministic atomic counter
  if (typeof tx?.$nextGstReceiptId === 'function') {
    return tx.$nextGstReceiptId(fyCode);
  }

  // 2. Real PostgreSQL FY-scoped sequence helper (or base `gst_receipt_seq`)
  if (typeof tx?.$queryRaw === 'function') {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let candidate: string | null = null;
      try {
        const rows = await tx.$queryRaw`SELECT next_gst_receipt_id(${fyCode}) AS id`;
        if (
          Array.isArray(rows) &&
          rows.length > 0 &&
          typeof rows[0]?.id === 'string' &&
          UNIFIED_GST_ID_REGEX.test(rows[0].id)
        ) {
          candidate = rows[0].id;
        }
      } catch {
        // Fallback for databases where sequence exists without helper function
        try {
          const seqRows = await tx.$queryRaw`SELECT nextval('gst_receipt_seq') AS seq`;
          if (Array.isArray(seqRows) && seqRows.length > 0 && seqRows[0]?.seq !== undefined) {
            const seqVal = Number(seqRows[0].seq);
            if (Number.isFinite(seqVal) && seqVal >= 1) {
              candidate = formatUnifiedGstReceiptId(fyCode, seqVal);
            }
          }
        } catch {
          break;
        }
      }

      if (!candidate) {
        // Minimal test mock returned `[]`; exit PostgreSQL path into deterministic scan fallback
        break;
      }

      if (!(await isGstIdUsed(tx, candidate))) {
        return candidate;
      }
    }
  }

  // 3. Deterministic max+1 scan fallback (strictly sequential from 000001, zero randomness)
  return withMockAllocationLock(async () => {
    const [existingBookings, existingPayments] = await Promise.all([
      typeof tx?.slotBooking?.findMany === 'function'
        ? tx.slotBooking.findMany({ select: { booking_code: true } })
        : Promise.resolve([]),
      typeof tx?.payment?.findMany === 'function'
        ? tx.payment.findMany({ select: { receipt_no: true } })
        : Promise.resolve([]),
    ]);

    let maxSeq = 0;
    for (const b of existingBookings ?? []) {
      const parsed = parseUnifiedGstReceiptSeq(b?.booking_code, fyCode);
      if (parsed !== null && parsed > maxSeq) maxSeq = parsed;
    }
    for (const p of existingPayments ?? []) {
      const parsed = parseUnifiedGstReceiptSeq(p?.receipt_no, fyCode);
      if (parsed !== null && parsed > maxSeq) maxSeq = parsed;
    }

    let nextSeq = maxSeq + 1;
    while (true) {
      const candidate = formatUnifiedGstReceiptId(fyCode, nextSeq);
      if (!(await isGstIdUsed(tx, candidate))) {
        return candidate;
      }
      nextSeq += 1;
    }
  });
}

/**
 * Generates the next deterministic Membership Pass ID (`KCP-MEM-<6-digit>`, e.g., `KCP-MEM-000001`).
 * Permanently attached to the member's 3D Lanyard ID Card across renewals.
 */
export async function generateSequentialMembershipPassCode(tx: any): Promise<string> {
  // 1. In-memory Prisma store deterministic atomic counter
  if (typeof tx?.$nextMembershipPassCode === 'function') {
    return tx.$nextMembershipPassCode();
  }

  // 2. Real PostgreSQL sequence (`membership_pass_seq` via `next_membership_pass_code()`)
  if (typeof tx?.$queryRaw === 'function') {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let candidate: string | null = null;
      try {
        const rows = await tx.$queryRaw`SELECT next_membership_pass_code() AS code`;
        if (
          Array.isArray(rows) &&
          rows.length > 0 &&
          typeof rows[0]?.code === 'string' &&
          MEMBERSHIP_PASS_CODE_REGEX.test(rows[0].code)
        ) {
          candidate = rows[0].code;
        }
      } catch {
        try {
          const seqRows = await tx.$queryRaw`SELECT nextval('membership_pass_seq') AS seq`;
          if (Array.isArray(seqRows) && seqRows.length > 0 && seqRows[0]?.seq !== undefined) {
            const seqVal = Number(seqRows[0].seq);
            if (Number.isFinite(seqVal) && seqVal >= 1) {
              candidate = formatMembershipPassCode(seqVal);
            }
          }
        } catch {
          break;
        }
      }

      if (!candidate) {
        break;
      }

      const existing =
        typeof tx?.membership?.findUnique === 'function'
          ? await tx.membership.findUnique({
              where: { pass_code: candidate },
              select: { id: true },
            })
          : null;
      if (!existing) {
        return candidate;
      }
    }
  }

  // 3. Deterministic max+1 scan fallback (strictly sequential from 000001, zero randomness)
  return withMockAllocationLock(async () => {
    const existingMemberships =
      typeof tx?.membership?.findMany === 'function'
        ? await tx.membership.findMany({ select: { pass_code: true } })
        : [];

    let maxSeq = 0;
    for (const m of existingMemberships ?? []) {
      const parsed = parseMembershipPassSeq(m?.pass_code);
      if (parsed !== null && parsed > maxSeq) maxSeq = parsed;
    }

    let nextSeq = maxSeq + 1;
    while (true) {
      const candidate = formatMembershipPassCode(nextSeq);
      const collision =
        typeof tx?.membership?.findUnique === 'function'
          ? await tx.membership.findUnique({
              where: { pass_code: candidate },
              select: { id: true },
            })
          : null;
      if (!collision) {
        return candidate;
      }
      nextSeq += 1;
    }
  });
}
