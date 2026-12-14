import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import {
  AccountStatus,
  BookingType,
  CourtPartition,
  FacilityCode,
  Gender,
  GovtVerificationStatus,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { AppError } from '../utils/AppError';
import {
  endTimeToMinutes,
  formatDateToTime,
  formatEndDateToTime,
  getIndianFinancialYearCodeIst,
  getTodayIstDateStr,
  minutesToTime,
  parseDateOnly,
  parseTimeToDate,
  timeToMinutes,
} from '../utils/time';

export type FacilityOperationalStatus = 'ACTIVE' | 'MAINTENANCE' | 'CLOSED';
export type ManagedSlotStatus = 'OPEN' | 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT';
export type FacilityBookingMode = 'MONTHLY_MEMBERSHIP_ONLY' | 'HOURLY_SLOTS';
export type GstModeType = 'EXCLUSIVE' | 'INCLUSIVE';
export type BookingLockModeType = 'EXCLUSIVE' | 'SHARED_CAPACITY';

export interface FacilitySlotRecord {
  id: string;
  facility_id: string;
  slot_date: string | null;
  start_time: Date;
  end_time: Date;
  max_capacity: number;
  status: ManagedSlotStatus;
  block_reason: string | null;
  court_partition: CourtPartition;
  restricted_to_role: UserRole | null;
  min_batch_members: number | null;
  pricing_tier_label: string | null;
  public_rate_override: string | null;
  govt_rate_override: string | null;
  half_court_public_override: string | null;
  half_court_govt_override: string | null;
  weekend_public_rate_override: string | null;
  weekend_govt_rate_override: string | null;
  weekend_half_court_public_override: string | null;
  weekend_half_court_govt_override: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface FacilityWeeklyBlockRecord {
  id: string;
  facility_id: string;
  day_of_week: number;
  start_time: Date;
  end_time: Date;
  public_label: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

type AnyRecord = Record<string, any>;

function valuesMatch(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function matchesFilter(value: unknown, filter: unknown): boolean {
  if (filter === undefined) return true;
  if (filter === null) return value === null;
  if (filter instanceof Date) {
    return value instanceof Date && value.getTime() === filter.getTime();
  }
  if (typeof filter === 'object') {
    const f = filter as AnyRecord;
    if ('path' in f && Array.isArray(f.path)) {
      let cursor: unknown = value;
      for (const segment of f.path) {
        if (cursor && typeof cursor === 'object' && !Array.isArray(cursor)) {
          cursor = (cursor as AnyRecord)[String(segment)];
        } else {
          cursor = undefined;
          break;
        }
      }
      if ('array_contains' in f) {
        if (!Array.isArray(cursor)) return false;
        const target = f.array_contains;
        if (Array.isArray(target)) {
          if (!target.every((item) => cursor instanceof Array && cursor.some((el) => valuesMatch(el, item)))) {
            return false;
          }
        } else if (!cursor.some((el) => valuesMatch(el, target))) {
          return false;
        }
      }
      if ('equals' in f && !valuesMatch(cursor, f.equals)) {
        return false;
      }
      return true;
    }
    if ('in' in f && Array.isArray(f.in)) {
      if (!f.in.some((item) => valuesMatch(value, item))) return false;
    }
    if ('equals' in f && !valuesMatch(value, f.equals)) return false;
    if ('not' in f && valuesMatch(value, f.not)) return false;
    if ('contains' in f && typeof value === 'string') {
      const needle = String(f.contains);
      const hay = f.mode === 'insensitive' ? value.toLowerCase() : value;
      const target = f.mode === 'insensitive' ? needle.toLowerCase() : needle;
      if (!hay.includes(target)) return false;
    }
    if ('startsWith' in f && typeof value === 'string') {
      const prefix = String(f.startsWith);
      const hay = f.mode === 'insensitive' ? value.toLowerCase() : value;
      const target = f.mode === 'insensitive' ? prefix.toLowerCase() : prefix;
      if (!hay.startsWith(target)) return false;
    }
    const valComparable = value instanceof Date ? value.getTime() : value;
    if ('gte' in f) {
      if (valComparable === null || valComparable === undefined) return false;
      const bound = f.gte instanceof Date ? f.gte.getTime() : f.gte;
      if ((valComparable as any) < bound) return false;
    }
    if ('gt' in f) {
      if (valComparable === null || valComparable === undefined) return false;
      const bound = f.gt instanceof Date ? f.gt.getTime() : f.gt;
      if ((valComparable as any) <= bound) return false;
    }
    if ('lte' in f) {
      if (valComparable === null || valComparable === undefined) return false;
      const bound = f.lte instanceof Date ? f.lte.getTime() : f.lte;
      if ((valComparable as any) > bound) return false;
    }
    if ('lt' in f) {
      if (valComparable === null || valComparable === undefined) return false;
      const bound = f.lt instanceof Date ? f.lt.getTime() : f.lt;
      if ((valComparable as any) >= bound) return false;
    }
    return true;
  }
  return value === filter;
}

function matchesWhere(record: AnyRecord, where?: AnyRecord): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    if (key === 'AND') {
      const clauses = Array.isArray(condition) ? condition : [condition];
      if (!clauses.every((c) => matchesWhere(record, c))) return false;
      continue;
    }
    if (key === 'OR') {
      const clauses = Array.isArray(condition) ? condition : [condition];
      if (!clauses.some((c) => matchesWhere(record, c))) return false;
      continue;
    }
    if (!matchesFilter(record[key], condition)) return false;
  }
  return true;
}

function compareField(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function sortRecords<T extends AnyRecord>(records: T[], orderBy?: AnyRecord | AnyRecord[]): T[] {
  if (!orderBy) return records;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...records].sort((left, right) => {
    for (const spec of specs) {
      for (const [field, dir] of Object.entries(spec)) {
        const cmp = compareField(left[field], right[field]);
        if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
      }
    }
    return 0;
  });
}

function selectFields(record: AnyRecord | null, select?: AnyRecord): AnyRecord | null {
  if (!record) return null;
  if (!select) return { ...record };
  const projected: AnyRecord = {};
  for (const [key, enabled] of Object.entries(select)) {
    if (enabled) projected[key] = record[key];
  }
  return projected;
}

/**
 * In-memory Prisma-compatible data store seeded for local development
 * when `DATABASE_URL` is not configured.
 */
export function createInMemoryPrisma() {
  const users = new Map<string, AnyRecord>();
  const usedAdminReceiptNos = new Set<string>();
  let nextAdminReceiptSeq = 1;

  function allocateNextAdminReceiptNo(requested?: string | null): string {
    if (requested && typeof requested === 'string' && requested.trim().length > 0) {
      const clean = requested.trim();
      if (usedAdminReceiptNos.has(clean)) {
        throw new AppError(
          `Admin receipt number '${clean}' is already assigned to another member.`,
          409,
          'DUPLICATE_ADMIN_RECEIPT_NO'
        );
      }
      usedAdminReceiptNos.add(clean);
      const parsed = Number.parseInt(clean, 10);
      if (Number.isFinite(parsed) && parsed >= nextAdminReceiptSeq) {
        nextAdminReceiptSeq = parsed + 1;
      }
      return clean;
    }
    let candidate = String(nextAdminReceiptSeq).padStart(6, '0');
    nextAdminReceiptSeq += 1;
    while (usedAdminReceiptNos.has(candidate)) {
      candidate = String(nextAdminReceiptSeq).padStart(6, '0');
      nextAdminReceiptSeq += 1;
    }
    usedAdminReceiptNos.add(candidate);
    return candidate;
  }

  const facilities = new Map<string, AnyRecord>();
  const facilitySlots = new Map<string, FacilitySlotRecord>();
  const facilityWeeklyBlocks = new Map<string, FacilityWeeklyBlockRecord>();
  const tariffs = new Map<string, AnyRecord>();
  const memberships = new Map<string, AnyRecord>();
  const slotBookings = new Map<string, AnyRecord>();
  const authorityBlocks = new Map<string, AnyRecord>();
  const payments = new Map<string, AnyRecord>();
  const paymentWebhookEvents = new Map<string, AnyRecord>();
  const auditLogs: AnyRecord[] = [];
  const passwordResetTokens = new Map<string, AnyRecord>();

  // Deterministic FY-scoped GST receipt & booking ID counters (`KCP-<FY>-000001+`, <= 16 chars)
  const gstReceiptSeqByFy = new Map<string, number>();
  // Deterministic sequential Membership Pass ID counter (`KCP-MEM-000001+`)
  let nextMembershipPassSeq = 1;

  function syncGstReceiptCounterFromCode(code?: string | null): void {
    if (!code || typeof code !== 'string') return;
    const match = /^KCP-(\d{4})-(\d{6,})$/.exec(code.trim().toUpperCase());
    if (!match) return;
    const fy = match[1];
    const seqNum = Number.parseInt(match[2], 10);
    if (!Number.isFinite(seqNum) || seqNum < 1) return;
    const currentNext = gstReceiptSeqByFy.get(fy) ?? 1;
    if (seqNum >= currentNext) {
      gstReceiptSeqByFy.set(fy, seqNum + 1);
    }
  }

  function syncMembershipPassCounterFromCode(passCode?: string | null): void {
    if (!passCode || typeof passCode !== 'string') return;
    const match = /^KCP-MEM-(\d{6,})$/.exec(passCode.trim().toUpperCase());
    if (!match) return;
    const seqNum = Number.parseInt(match[1], 10);
    if (!Number.isFinite(seqNum) || seqNum < 1) return;
    if (seqNum >= nextMembershipPassSeq) {
      nextMembershipPassSeq = seqNum + 1;
    }
  }

  function allocateNextGstReceiptId(fyCode?: string): string {
    const cleanFy =
      typeof fyCode === 'string' && /^\d{4}$/.test(fyCode.trim())
        ? fyCode.trim()
        : getIndianFinancialYearCodeIst();
    let seq = gstReceiptSeqByFy.get(cleanFy) ?? 1;
    while (true) {
      const candidate = `KCP-${cleanFy}-${String(seq).padStart(6, '0')}`;
      seq += 1;
      const bookingCollision = Array.from(slotBookings.values()).some(
        (b) => b.booking_code === candidate
      );
      const paymentCollision = Array.from(payments.values()).some(
        (p) => p.receipt_no === candidate
      );
      if (!bookingCollision && !paymentCollision) {
        gstReceiptSeqByFy.set(cleanFy, seq);
        return candidate;
      }
    }
  }

  function allocateNextMembershipPassCode(): string {
    let seq = nextMembershipPassSeq;
    while (true) {
      const candidate = `KCP-MEM-${String(seq).padStart(6, '0')}`;
      seq += 1;
      const collision = Array.from(memberships.values()).some(
        (m) => m.pass_code === candidate
      );
      if (!collision) {
        nextMembershipPassSeq = seq;
        return candidate;
      }
    }
  }

  function resolveUserSelect(userId: string | null | undefined, spec?: AnyRecord) {
    if (!userId) return null;
    const found = users.get(userId) ?? null;
    return selectFields(found, spec?.select);
  }

  function projectRecord(
    record: AnyRecord | null,
    select?: AnyRecord,
    include?: AnyRecord
  ): AnyRecord | null {
    if (!record) return null;
    const copy: AnyRecord = { ...record };

    if (include) {
      if (include.facility && copy.facility_id) {
        const fac = facilities.get(copy.facility_id) ?? null;
        copy.facility = fac ? { ...fac } : null;
      }
      if (include.tariffs) {
        const tariffWhere =
          typeof include.tariffs === 'object' ? include.tariffs.where : undefined;
        copy.tariffs = Array.from(tariffs.values())
          .filter(
            (t) => t.facility_id === copy.id && matchesWhere(t, tariffWhere)
          )
          .map((t) => ({ ...t }));
      }
      if (include.facility_slots) {
        const slotWhere =
          typeof include.facility_slots === 'object' ? include.facility_slots.where : undefined;
        copy.facility_slots = sortRecords(
          Array.from(facilitySlots.values()).filter(
            (s) => s.facility_id === copy.id && matchesWhere(s, slotWhere)
          ),
          { start_time: 'asc' }
        ).map((s) => ({ ...s }));
      }
      if (include.weekly_blocks) {
        const wbWhere =
          typeof include.weekly_blocks === 'object' ? include.weekly_blocks.where : undefined;
        copy.weekly_blocks = sortRecords(
          Array.from(facilityWeeklyBlocks.values()).filter(
            (wb) => wb.facility_id === copy.id && matchesWhere(wb, wbWhere)
          ),
          [{ day_of_week: 'asc' }, { start_time: 'asc' }]
        ).map((wb) => ({ ...wb }));
      }
      if (include.user) {
        copy.user = resolveUserSelect(copy.user_id, include.user);
      }
      if (include.reviewed_by_officer) {
        copy.reviewed_by_officer = resolveUserSelect(
          copy.reviewed_by_officer_id,
          include.reviewed_by_officer
        );
      }
      if (include.created_by_officer) {
        copy.created_by_officer = resolveUserSelect(
          copy.created_by_officer_id,
          include.created_by_officer
        );
      }
      if (include.recorded_by_officer) {
        copy.recorded_by_officer = resolveUserSelect(
          copy.recorded_by_officer_id,
          include.recorded_by_officer
        );
      }
      if (include.officer) {
        copy.officer = resolveUserSelect(copy.officer_id, include.officer);
      }
      if (include.govtReviewedBy) {
        copy.govtReviewedBy = resolveUserSelect(copy.govtReviewedById, include.govtReviewedBy);
      }
    }

    return selectFields(copy, select);
  }

  function seedDefaultSlotsForFacility(fac: AnyRecord, facIndex: number, now: Date) {
    let slotSeq = 1;
    const pushSlot = (cfg: {
      start: string;
      end: string;
      maxCap: number;
      restrictedToRole?: UserRole | null;
      minBatchMembers?: number | null;
      tierLabel?: string | null;
      pub?: string | null;
      gov?: string | null;
      halfPub?: string | null;
      halfGov?: string | null;
      wkndPub?: string | null;
      wkndGov?: string | null;
      wkndHalfPub?: string | null;
      wkndHalfGov?: string | null;
    }) => {
      const slotId = `51000000-0000-4000-8000-${String(facIndex).padStart(4, '0')}${String(slotSeq).padStart(8, '0')}`;
      facilitySlots.set(slotId, {
        id: slotId,
        facility_id: fac.id,
        slot_date: null,
        start_time: parseTimeToDate(cfg.start),
        end_time: parseTimeToDate(cfg.end),
        max_capacity: cfg.maxCap,
        status: 'OPEN',
        block_reason: null,
        court_partition: CourtPartition.FULL,
        restricted_to_role: cfg.restrictedToRole ?? null,
        min_batch_members: cfg.minBatchMembers ?? null,
        pricing_tier_label: cfg.tierLabel ?? null,
        public_rate_override: cfg.pub ?? null,
        govt_rate_override: cfg.gov ?? null,
        half_court_public_override: cfg.halfPub ?? null,
        half_court_govt_override: cfg.halfGov ?? null,
        weekend_public_rate_override: cfg.wkndPub ?? null,
        weekend_govt_rate_override: cfg.wkndGov ?? null,
        weekend_half_court_public_override: cfg.wkndHalfPub ?? null,
        weekend_half_court_govt_override: cfg.wkndHalfGov ?? null,
        created_at: now,
        updated_at: now,
      });
      slotSeq += 1;
    };

    if (fac.code === FacilityCode.FOOTBALL_GROUND) {
      // Official DO No. 704/2025/KC: 16 hourly slots 06:00-22:00
      for (let hour = 6; hour < 22; hour += 1) {
        let tier = 'Morning';
        let rate = '2000.00';
        if (hour >= 10 && hour < 16) {
          tier = 'Daytime';
          rate = '1500.00';
        } else if (hour >= 16 && hour < 18) {
          tier = 'Late Afternoon';
          rate = '2500.00';
        } else if (hour >= 18) {
          tier = 'Floodlight Prime';
          rate = '5000.00';
        }
        pushSlot({
          start: minutesToTime(hour * 60),
          end: minutesToTime((hour + 1) * 60),
          maxCap: 1,
          tierLabel: tier,
          pub: rate,
          gov: rate,
        });
      }
      return;
    }

    if (fac.code === FacilityCode.POLICE_TURF) {
      // Official Kannur City Police Turf rate chart: 18 hourly slots 06:00-24:00 (Weekday + Weekend)
      for (let hour = 6; hour < 24; hour += 1) {
        let tier = 'Morning';
        let wkdyFull: string | null = null; // Inherits ₹1,000/hr from facility Base Tariff
        let wkdyHalf: string | null = null; // Inherits ₹750/hr from facility Base Tariff
        let wkndFull: string | null = '1200.00';
        let wkndHalf: string | null = '800.00';

        if (hour >= 10 && hour < 17) {
          tier = 'Daytime Off-Peak';
          wkdyFull = '450.00';
          wkdyHalf = '350.00';
          wkndFull = '500.00';
          wkndHalf = '375.00';
        } else if (hour === 17) {
          tier = 'Twilight';
          wkdyFull = '900.00';
          wkdyHalf = '700.00';
          wkndFull = '1000.00';
          wkndHalf = '750.00';
        } else if (hour >= 18) {
          tier = 'Floodlight Prime';
          wkdyFull = '3000.00';
          wkdyHalf = '1500.00';
          wkndFull = null; // Same ₹3,000 / ₹1,500 on weekends
          wkndHalf = null;
        }

        pushSlot({
          start: minutesToTime(hour * 60),
          end: minutesToTime((hour + 1) * 60),
          maxCap: 2,
          tierLabel: tier,
          pub: wkdyFull,
          gov: wkdyFull,
          halfPub: wkdyHalf,
          halfGov: wkdyHalf,
          wkndPub: wkndFull,
          wkndGov: wkndFull,
          wkndHalfPub: wkndHalf,
          wkndHalfGov: wkndHalf,
        });
      }
      return;
    }

    if (fac.code === FacilityCode.BADMINTON_COURT) {
      // Official DO No. 734/2026/KC: 7 exact 90-minute slots (Shared capacity 10, Min 8 to activate batch)
      const windows: Array<{
        start: string;
        end: string;
        label: string;
        rate: string;
        role: UserRole | null;
      }> = [
        { start: '05:00', end: '06:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '06:30', end: '08:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '08:00', end: '09:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '09:30', end: '11:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        {
          start: '17:30',
          end: '19:00',
          label: 'Govt Employees Reserved',
          rate: '600.00',
          role: UserRole.GOVT_PERSONNEL,
        },
        { start: '19:00', end: '20:30', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
        { start: '20:30', end: '22:00', label: 'Regular Monthly Batch', rate: '1000.00', role: null },
      ];
      for (const w of windows) {
        pushSlot({
          start: w.start,
          end: w.end,
          maxCap: 10,
          restrictedToRole: w.role,
          minBatchMembers: 8,
          tierLabel: w.label,
          pub: w.rate,
          gov: w.rate,
        });
      }
      return;
    }

    if (fac.code === FacilityCode.SYNTHETIC_TRACK) {
      pushSlot({
        start: '05:30',
        end: '09:00',
        maxCap: 40,
        tierLabel: 'Morning Shared Window',
      });
      pushSlot({
        start: '18:00',
        end: '21:00',
        maxCap: 40,
        tierLabel: 'Evening Shared Window',
      });
      return;
    }

    const startMins = timeToMinutes(formatDateToTime(fac.operating_start));
    const endMins = endTimeToMinutes(
      formatEndDateToTime(fac.operating_end, fac.operating_start),
      startMins
    );
    const step = fac.slot_duration_mins || 60;
    for (let current = startMins; current + step <= endMins; current += step) {
      pushSlot({
        start: minutesToTime(current),
        end: minutesToTime(current + step),
        maxCap: fac.max_capacity_per_slot ?? 1,
      });
    }
  }

  function seedInitialData() {
    const now = new Date();
    const todayStr = getTodayIstDateStr(now);
    const todayDate = parseDateOnly(todayStr);
    const tomorrowObj = new Date(todayDate);
    tomorrowObj.setUTCDate(tomorrowObj.getUTCDate() + 1);
    const threeMonthsOut = new Date(todayDate);
    threeMonthsOut.setUTCMonth(threeMonthsOut.getUTCMonth() + 3);

    const ids = {
      admin: '11111111-1111-4111-8111-111111111111',
      priya: '22222222-2222-4222-8222-222222222222',
      anand: '44444444-4444-4444-8444-444444444444',
      arjun: '66666666-6666-4666-8666-666666666666',
      kavya: '77777777-7777-4777-8777-777777777777',
      deepak: '88888888-8888-4888-8888-888888888888',
      rahul: '99999999-9999-4999-8999-999999999999',
      track: 'fac00000-0000-4000-8000-000000000001',
      football: 'fac00000-0000-4000-8000-000000000002',
      turf: 'fac00000-0000-4000-8000-000000000003',
      badminton: 'fac00000-0000-4000-8000-000000000004',
    };

    // Seeded member accounts receive clean sequential 6-digit locked receipt numbers starting from 000001
    const seedUsers = [
      {
        id: ids.priya,
        username: 'priya_mohan',
        password_hash: bcrypt.hashSync('PriyaSports@2026!', 10),
        full_name: 'Priya Mohan',
        email: 'priya.mohan@example.org',
        role: UserRole.PUBLIC,
        account_status: AccountStatus.ACTIVE,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.FEMALE,
        date_of_birth: '1995-04-14',
        parent_name: 'Mohanan Nair',
        present_address: 'Haritha Nagar, House No. 24, Near Pallikunnu Junction',
        city_locality: 'Pallikunnu, Kannur',
        pin_code: '670004',
        permanent_address: 'Haritha Nagar, House No. 24, Pallikunnu, Kannur 670004',
        designation: null,
        office_address: null,
        track_purpose: 'Daily fitness conditioning and 10K marathon preparation',
        is_registered_sportsperson: true,
        sport_discipline: 'Athletics',
        association_details: 'Kannur District Athletics Association',
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 3 * 86400000),
      },
      {
        id: ids.anand,
        username: 'si_anand',
        password_hash: bcrypt.hashSync('AnandPolice@2026!', 10),
        full_name: 'SI Anandakrishnan M.',
        email: 'si.anand@kerala.gov.in',
        role: UserRole.GOVT_PERSONNEL,
        account_status: AccountStatus.ACTIVE,
        govtVerificationStatus: GovtVerificationStatus.APPROVED,
        penNumber: '482915',
        govtDepartment: 'Kannur Town Police Station',
        govtSubmittedAt: new Date(now.getTime() - 2 * 86400000),
        govtReviewedAt: new Date(now.getTime() - 47 * 3600000),
        govtReviewedById: ids.admin,
        govtReviewNote: null,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.MALE,
        date_of_birth: '1991-08-28',
        parent_name: 'Madhavan Kutty',
        present_address: 'AR Police Camp Quarters, Flat 12-B',
        city_locality: 'Thottada, Kannur',
        pin_code: '670007',
        permanent_address: 'Sree Nilayam, Talap Road, Kannur 670002',
        designation: 'Sub-Inspector of Police',
        office_address: 'Kannur Town Police Station, Fort Road, Kannur 670001',
        track_purpose: 'Departmental physical fitness conditioning and endurance running',
        is_registered_sportsperson: false,
        sport_discipline: null,
        association_details: null,
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 2 * 86400000),
      },
      {
        id: ids.arjun,
        username: 'arjun_menon',
        password_hash: bcrypt.hashSync('ArjunSports@2026!', 10),
        full_name: 'Arjun Menon',
        email: 'arjun.menon@example.org',
        role: UserRole.PUBLIC,
        account_status: AccountStatus.ACTIVE,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.MALE,
        date_of_birth: '1998-11-05',
        parent_name: 'Ramesh Menon',
        present_address: 'Rose Villa, Civil Station Road',
        city_locality: 'South Bazaar, Kannur',
        pin_code: '670002',
        permanent_address: 'Rose Villa, Civil Station Road, South Bazaar, Kannur 670002',
        designation: null,
        office_address: null,
        track_purpose: 'Sprint drills and weekend turf football conditioning',
        is_registered_sportsperson: false,
        sport_discipline: null,
        association_details: null,
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 18 * 3600000),
      },
      {
        id: ids.rahul,
        username: 'cpo_rahul',
        password_hash: bcrypt.hashSync('RahulPolice@2026!', 10),
        full_name: 'CPO Rahul Vijayan',
        email: 'rahul.v@kerala.gov.in',
        role: UserRole.GOVT_PERSONNEL,
        account_status: AccountStatus.ACTIVE,
        govtVerificationStatus: GovtVerificationStatus.APPROVED,
        penNumber: '519342',
        govtDepartment: 'Armed Reserve Camp, Kannur',
        govtSubmittedAt: new Date(now.getTime() - 5 * 3600000),
        govtReviewedAt: new Date(now.getTime() - 4 * 3600000),
        govtReviewedById: ids.admin,
        govtReviewNote: null,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.MALE,
        date_of_birth: '1996-02-19',
        parent_name: 'Vijayan P.',
        present_address: 'Police Barracks Annex, Room 8',
        city_locality: 'Burnassery, Kannur',
        pin_code: '670013',
        permanent_address: 'Kairali House, Chirakkal, Kannur 670011',
        designation: 'Civil Police Officer',
        office_address: 'Armed Reserve Camp, Kannur 670007',
        track_purpose: 'Police athletics trials and endurance training',
        is_registered_sportsperson: true,
        sport_discipline: '400m & Football',
        association_details: 'Kerala Police Sports Wing',
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 5 * 3600000),
      },
      {
        id: ids.deepak,
        username: 'deepak_raj',
        password_hash: bcrypt.hashSync('DeepakSports@2026!', 10),
        full_name: 'Deepak Rajendran',
        email: 'deepak.raj@example.org',
        role: UserRole.PUBLIC,
        account_status: AccountStatus.ACTIVE,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.MALE,
        date_of_birth: '1993-09-22',
        parent_name: null,
        present_address: 'Green Park Apartments, 3rd Floor, Caltex Junction',
        city_locality: 'Thavakkara, Kannur',
        pin_code: '670002',
        permanent_address: 'Green Park Apartments, Thavakkara, Kannur 670002',
        designation: null,
        office_address: null,
        track_purpose: null,
        is_registered_sportsperson: false,
        sport_discipline: null,
        association_details: null,
        badminton_admission_paid: true,
        created_at: new Date(now.getTime() - 90 * 60000),
      },
      {
        id: ids.kavya,
        username: 'kavya_nair',
        password_hash: bcrypt.hashSync('KavyaSports@2026!', 10),
        full_name: 'Kavya S. Nair',
        email: 'kavya.nair@example.org',
        role: UserRole.PUBLIC,
        account_status: AccountStatus.ACTIVE,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.FEMALE,
        date_of_birth: '1999-07-03',
        parent_name: 'Suresh Nair',
        present_address: 'Sea Breeze Lane, House No. 9',
        city_locality: 'Payyambalam, Kannur',
        pin_code: '670001',
        permanent_address: 'Sea Breeze Lane, House No. 9, Payyambalam, Kannur 670001',
        designation: null,
        office_address: null,
        track_purpose: 'Morning cardio and badminton agility workouts',
        is_registered_sportsperson: false,
        sport_discipline: null,
        association_details: null,
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 25 * 60000),
      },
      {
        id: ids.admin,
        username: 'insp_rajeev',
        password_hash: bcrypt.hashSync('KcpAdmin@2026!', 10),
        full_name: 'Inspector Rajeev Kumar (Sports Admin)',
        email: 'insp.rajeev@kannurpolice.kerala.gov.in',
        role: UserRole.STAFF_ADMIN,
        account_status: AccountStatus.ACTIVE,
        ban_reason: null,
        profile_photo_url: null,
        gender: Gender.MALE,
        date_of_birth: '1984-06-12',
        parent_name: null,
        present_address: 'Police Officers Quarters, Block A-4',
        city_locality: 'Cantonment, Kannur',
        pin_code: '670013',
        permanent_address: 'Police Officers Quarters, Block A-4, Cantonment, Kannur 670013',
        designation: 'Inspector of Police (Sports Administration)',
        office_address: 'District Police Office, South Bazaar, Kannur 670002',
        track_purpose: null,
        is_registered_sportsperson: false,
        sport_discipline: null,
        association_details: null,
        badminton_admission_paid: false,
        created_at: new Date(now.getTime() - 30 * 86400000),
      },
    ];

    for (const u of seedUsers) {
      const assignedReceiptNo = allocateNextAdminReceiptNo();
      users.set(u.id, {
        ...u,
        govtVerificationStatus:
          (u as any).govtVerificationStatus ??
          (u.role === UserRole.GOVT_PERSONNEL
            ? GovtVerificationStatus.APPROVED
            : GovtVerificationStatus.NONE),
        penNumber: (u as any).penNumber ?? null,
        govtDepartment: (u as any).govtDepartment ?? null,
        govtSubmittedAt: (u as any).govtSubmittedAt ?? null,
        govtReviewedAt: (u as any).govtReviewedAt ?? null,
        govtReviewedById: (u as any).govtReviewedById ?? null,
        govtReviewNote: (u as any).govtReviewNote ?? null,
        photo_data_url: (u as any).photo_data_url ?? null,
        admin_receipt_no: assignedReceiptNo,
        badminton_admission_paid: Boolean(u.badminton_admission_paid),
        token_version: 0,
        must_change_password: false,
        notificationsReadAt: (u as any).notificationsReadAt ?? null,
        updated_at: u.created_at,
      });
    }

    const seedFacilities = [
      {
        id: ids.track,
        code: FacilityCode.SYNTHETIC_TRACK,
        name: 'Kannur City Police 8-Lane Synthetic Athletic Track',
        category: 'Athletic Track',
        court_count: 8,
        court_unit_label: 'Lanes',
        operational_status: 'ACTIVE' as FacilityOperationalStatus,
        max_capacity_per_slot: 40,
        slot_capacity: 40,
        booking_mode: 'MONTHLY_MEMBERSHIP_ONLY' as FacilityBookingMode,
        booking_lock_mode: 'SHARED_CAPACITY' as BookingLockModeType,
        gst_mode: 'EXCLUSIVE' as GstModeType,
        description:
          '400m 8-lane synthetic athletic track (DO No. 704/2025/KC). Shared non-blocking morning (5:30–9:00 AM) and evening (6:00–9:00 PM) windows; Inner Tracks 1–4 for active sportspersons, Outer Tracks 5–8 for walking/light exercise. Closed Friday mornings until 10:00 AM for Weekly Parade.',
        operating_start: parseTimeToDate('05:30'),
        operating_end: parseTimeToDate('21:00'),
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        monthly_member_cap: 300,
        is_partitionable: false,
      },
      {
        id: ids.football,
        code: FacilityCode.FOOTBALL_GROUND,
        name: 'Kannur Police Parade & Natural Turf Football Ground',
        category: 'Outdoor Grass Pitch',
        court_count: 1,
        court_unit_label: 'Full Pitch',
        operational_status: 'ACTIVE' as FacilityOperationalStatus,
        max_capacity_per_slot: 1,
        slot_capacity: 1,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        booking_lock_mode: 'EXCLUSIVE' as BookingLockModeType,
        gst_mode: 'EXCLUSIVE' as GstModeType,
        description:
          'Kannur City Police Parade Ground & Natural Turf Football Pitch (DO No. 704/2025/KC). Supports exclusive hourly football bookings (6:00 AM–10:00 PM), shared non-blocking 8-lane synthetic track walking/running, and full-day Athletic Meets (9:00 AM–6:00 PM). Entry prohibited Fridays until 10:00 AM for Weekly Parade.',
        operating_start: parseTimeToDate('06:00'),
        operating_end: parseTimeToDate('22:00'),
        slot_duration_mins: 60,
        daily_user_hour_cap: 4,
        monthly_member_cap: null,
        is_partitionable: false,
      },
      {
        id: ids.turf,
        code: FacilityCode.POLICE_TURF,
        name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
        category: 'Floodlit Artificial Turf',
        court_count: 2,
        court_unit_label: 'Half Courts',
        operational_status: 'ACTIVE' as FacilityOperationalStatus,
        max_capacity_per_slot: 2,
        slot_capacity: 2,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        booking_lock_mode: 'EXCLUSIVE' as BookingLockModeType,
        gst_mode: 'EXCLUSIVE' as GstModeType,
        description:
          'Official Kannur City Police Floodlit Artificial Football Turf (6:00 AM – 12:00 AM) with Weekday (Mon–Fri) & Weekend (Sat–Sun) Full and Half-Court rates. Exclusive lock per court or half-court.',
        operating_start: parseTimeToDate('06:00'),
        operating_end: parseTimeToDate('24:00'),
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        monthly_member_cap: null,
        is_partitionable: true,
      },
      {
        id: ids.badminton,
        code: FacilityCode.BADMINTON_COURT,
        name: 'Kannur Police Indoor Wooden Badminton Court Complex',
        category: 'Indoor Court Complex',
        court_count: 2,
        court_unit_label: 'Courts (Court 1 Police / Court 2 Allotted)',
        operational_status: 'ACTIVE' as FacilityOperationalStatus,
        max_capacity_per_slot: 10,
        slot_capacity: 10,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        booking_lock_mode: 'SHARED_CAPACITY' as BookingLockModeType,
        gst_mode: 'INCLUSIVE' as GstModeType,
        description:
          'Indoor wooden badminton complex (DO No. 734/2026/KC, rates inclusive of 18% GST). Court 1 reserved exclusively & free for Police Personnel/Staff; Court 2 allotted across seven 90-minute batches (max 10 members, min 8 to activate batch) plus dedicated 11:00 AM–5:30 PM Tournament Hire. Non-marking shoes mandatory.',
        operating_start: parseTimeToDate('05:00'),
        operating_end: parseTimeToDate('22:00'),
        slot_duration_mins: 90,
        daily_user_hour_cap: 4,
        monthly_member_cap: null,
        is_partitionable: false,
      },
    ];

    seedFacilities.forEach((f, idx) => {
      facilities.set(f.id, f);
      seedDefaultSlotsForFacility(f, idx + 1, now);
    });

    // Official Kannur City Police Parade Ground recurring weekly block:
    // Every Friday (day_of_week = 5) from 05:00 to 10:00 auto-blocked.
    const fridayParadeBlockId = '60000000-0000-4000-8000-000000000001';
    facilityWeeklyBlocks.set(fridayParadeBlockId, {
      id: fridayParadeBlockId,
      facility_id: ids.football,
      day_of_week: 5,
      start_time: parseTimeToDate('05:00'),
      end_time: parseTimeToDate('10:00'),
      public_label:
        'Weekly Friday Parade — Entry prohibited until 10:00 AM (DO No. 704/2025/KC)',
      is_active: true,
      created_at: now,
      updated_at: now,
    });

    const seedTariffs = [
      // Synthetic Track (DO No. 704/2025/KC: 6-Month Registration ₹2,000 Public / ₹1,500 Other Govt + 18% GST)
      { facility_id: ids.track, user_category: UserCategory.PUBLIC, booking_type: 'SIX_MONTH_PASS' as any, base_price: '2000.00', gst_percent: '18.00' },
      { facility_id: ids.track, user_category: UserCategory.GOVT_PERSONNEL, booking_type: 'SIX_MONTH_PASS' as any, base_price: '1500.00', gst_percent: '18.00' },
      { facility_id: ids.track, user_category: UserCategory.PUBLIC, booking_type: BookingType.MONTHLY_PASS, base_price: '333.33', gst_percent: '18.00' },
      { facility_id: ids.track, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.MONTHLY_PASS, base_price: '250.00', gst_percent: '18.00' },
      // Parade Ground / Football Ground (DO No. 704/2025/KC)
      { facility_id: ids.football, user_category: UserCategory.PUBLIC, booking_type: BookingType.FULL_COURT, base_price: '2000.00', gst_percent: '18.00' },
      { facility_id: ids.football, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.FULL_COURT, base_price: '2000.00', gst_percent: '18.00' },
      { facility_id: ids.football, user_category: UserCategory.PUBLIC, booking_type: 'ATHLETIC_MEET' as any, base_price: '15000.00', gst_percent: '18.00' },
      { facility_id: ids.football, user_category: UserCategory.GOVT_PERSONNEL, booking_type: 'ATHLETIC_MEET' as any, base_price: '7500.00', gst_percent: '18.00' },
      // Police Turf (Official Rate Chart Morning Mon-Fri Base; all 18 slots carry Mon-Fri & Sat-Sun tiers)
      { facility_id: ids.turf, user_category: UserCategory.PUBLIC, booking_type: BookingType.FULL_COURT, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.turf, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.FULL_COURT, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.turf, user_category: UserCategory.PUBLIC, booking_type: BookingType.HALF_COURT, base_price: '750.00', gst_percent: '18.00' },
      { facility_id: ids.turf, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.HALF_COURT, base_price: '750.00', gst_percent: '18.00' },
      // Indoor Badminton Court (DO No. 734/2026/KC, INCLUSIVE of 18% GST)
      { facility_id: ids.badminton, user_category: UserCategory.PUBLIC, booking_type: BookingType.FULL_COURT, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.FULL_COURT, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.PUBLIC, booking_type: BookingType.MONTHLY_PASS, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.GOVT_PERSONNEL, booking_type: BookingType.MONTHLY_PASS, base_price: '600.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.PUBLIC, booking_type: 'ADMISSION_FEE' as any, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.GOVT_PERSONNEL, booking_type: 'ADMISSION_FEE' as any, base_price: '1000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.PUBLIC, booking_type: 'TOURNAMENT_HIRE' as any, base_price: '3000.00', gst_percent: '18.00' },
      { facility_id: ids.badminton, user_category: UserCategory.GOVT_PERSONNEL, booking_type: 'TOURNAMENT_HIRE' as any, base_price: '2000.00', gst_percent: '18.00' },
    ];

    seedTariffs.forEach((t, idx) => {
      const id = `tar00000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`;
      tariffs.set(id, { id, ...t, is_active: true });
    });

    const seedFy = getIndianFinancialYearCodeIst(now);

    const priyaPassId = '10000000-0000-4000-8000-000000000001';

    memberships.set(priyaPassId, {
      id: priyaPassId,
      pass_code: 'KCP-MEM-000001',
      user_id: ids.priya,
      facility_id: ids.track,
      duration_months: 3,
      start_date: todayDate,
      end_date: threeMonthsOut,
      session_window: 'MORNING',
      govt_service_proof_url: null,
      track_purpose: 'Daily fitness conditioning and 10K marathon preparation',
      is_registered_sportsperson: true,
      sport_discipline: 'Athletics',
      association_details: 'Kannur District Athletics Association',
      declaration_accepted: true,
      status: MembershipStatus.ACTIVE,
      base_fee: '1500.00',
      concession_discount: '0.00',
      taxable_subtotal: '1500.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '270.00',
      total_paid: '1770.00',
      reviewed_by_officer_id: null,
      officer_remarks: 'Activated via self-service online GST checkout.',
      id_card_saved_at: new Date(now.getTime() - 2 * 86400000),
      created_at: new Date(now.getTime() - 2 * 86400000),
    });

    const anandPassId = '10000000-0000-4000-8000-000000000002';
    memberships.set(anandPassId, {
      id: anandPassId,
      pass_code: 'KCP-MEM-000002',
      user_id: ids.anand,
      facility_id: ids.track,
      duration_months: 6,
      start_date: null,
      end_date: null,
      session_window: 'BOTH',
      govt_service_proof_url: null,
      track_purpose: 'Departmental physical fitness conditioning and endurance running',
      is_registered_sportsperson: false,
      sport_discipline: null,
      association_details: null,
      declaration_accepted: true,
      is_police_waiver: false,
      status: MembershipStatus.APPROVED_UNPAID,
      base_fee: '3000.00',
      concession_discount: '1500.00',
      taxable_subtotal: '1500.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '270.00',
      total_paid: null,
      reviewed_by_officer_id: null,
      officer_remarks: 'Ready for fee settlement.',
      id_card_saved_at: new Date(now.getTime() - 86400000),
      created_at: new Date(now.getTime() - 86400000),
    });

    // Seeded RENEWAL_NEEDED member (Arjun Menon, #000003): 6-Month Synthetic Track pass expired 10 days ago
    const arjunExpiredEnd = new Date(todayDate);
    arjunExpiredEnd.setUTCDate(arjunExpiredEnd.getUTCDate() - 10);
    const arjunExpiredStart = new Date(arjunExpiredEnd);
    arjunExpiredStart.setUTCMonth(arjunExpiredStart.getUTCMonth() - 6);
    const arjunPassId = '10000000-0000-4000-8000-000000000003';
    memberships.set(arjunPassId, {
      id: arjunPassId,
      pass_code: 'KCP-MEM-000003',
      user_id: ids.arjun,
      facility_id: ids.track,
      duration_months: 6,
      start_date: arjunExpiredStart,
      end_date: arjunExpiredEnd,
      session_window: 'MORNING',
      govt_service_proof_url: null,
      track_purpose: 'Sprint drills and weekend turf football conditioning',
      is_registered_sportsperson: false,
      sport_discipline: null,
      association_details: null,
      declaration_accepted: true,
      is_police_waiver: false,
      status: MembershipStatus.EXPIRED,
      base_fee: '2000.00',
      concession_discount: '0.00',
      taxable_subtotal: '2000.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '360.00',
      total_paid: '2360.00',
      reviewed_by_officer_id: null,
      officer_remarks: '6-month Synthetic Track pass expired — renewal required.',
      id_card_saved_at: new Date(now.getTime() - 189 * 86400000),
      created_at: new Date(now.getTime() - 190 * 86400000),
    });

    // Seeded EXPIRING_SOON member (Kavya S. Nair, #000006): 6-Month Synthetic Track pass with 3 days left
    const kavyaExpiringEnd = new Date(todayDate);
    kavyaExpiringEnd.setUTCDate(kavyaExpiringEnd.getUTCDate() + 3);
    const kavyaExpiringStart = new Date(kavyaExpiringEnd);
    kavyaExpiringStart.setUTCMonth(kavyaExpiringStart.getUTCMonth() - 6);
    const kavyaPassId = '10000000-0000-4000-8000-000000000004';
    memberships.set(kavyaPassId, {
      id: kavyaPassId,
      pass_code: 'KCP-MEM-000004',
      user_id: ids.kavya,
      facility_id: ids.track,
      duration_months: 6,
      start_date: kavyaExpiringStart,
      end_date: kavyaExpiringEnd,
      session_window: 'EVENING',
      govt_service_proof_url: null,
      track_purpose: 'Morning cardio and badminton agility workouts',
      is_registered_sportsperson: false,
      sport_discipline: null,
      association_details: null,
      declaration_accepted: true,
      is_police_waiver: false,
      status: MembershipStatus.ACTIVE,
      base_fee: '2000.00',
      concession_discount: '0.00',
      taxable_subtotal: '2000.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '360.00',
      total_paid: '2360.00',
      reviewed_by_officer_id: null,
      officer_remarks: 'Active 6-month Synthetic Track pass — expiring in 3 days.',
      id_card_saved_at: new Date(now.getTime() - 176 * 86400000),
      created_at: new Date(now.getTime() - 177 * 86400000),
    });

    // Seeded RENEWAL_NEEDED Monthly Indoor Badminton Batch member (Deepak Rajendran, #000005)
    const deepakExpiredEnd = new Date(todayDate);
    deepakExpiredEnd.setUTCDate(deepakExpiredEnd.getUTCDate() - 4);
    const deepakExpiredStart = new Date(deepakExpiredEnd);
    deepakExpiredStart.setUTCMonth(deepakExpiredStart.getUTCMonth() - 1);
    const deepakPassId = '10000000-0000-4000-8000-000000000005';
    memberships.set(deepakPassId, {
      id: deepakPassId,
      pass_code: 'KCP-MEM-000005',
      user_id: ids.deepak,
      facility_id: ids.badminton,
      duration_months: 1,
      start_date: deepakExpiredStart,
      end_date: deepakExpiredEnd,
      session_window: 'EVENING',
      govt_service_proof_url: null,
      track_purpose: 'Monthly Indoor Badminton 19:00-20:30 batch',
      is_registered_sportsperson: false,
      sport_discipline: null,
      association_details: null,
      declaration_accepted: true,
      is_police_waiver: false,
      status: MembershipStatus.EXPIRED,
      base_fee: '1000.00',
      concession_discount: '0.00',
      taxable_subtotal: '847.46',
      gst_rate: '18.00',
      gst_mode: 'INCLUSIVE' as GstModeType,
      gst_amount: '152.54',
      total_paid: '1000.00',
      reviewed_by_officer_id: null,
      officer_remarks: 'Monthly Indoor Badminton batch expired — renewal needed.',
      id_card_saved_at: new Date(now.getTime() - 34 * 86400000),
      created_at: new Date(now.getTime() - 35 * 86400000),
    });

    const turfBookingId = '20000000-0000-4000-8000-000000000001';

    slotBookings.set(turfBookingId, {
      id: turfBookingId,
      booking_code: `KCP-${seedFy}-000002`,
      user_id: ids.priya,
      facility_id: ids.turf,
      booking_date: todayDate,
      start_time: parseTimeToDate('18:00'),
      end_time: parseTimeToDate('19:00'),
      court_partition: CourtPartition.HALF_A,
      base_fee: '800.00',
      concession_discount: '0.00',
      taxable_subtotal: '800.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '144.00',
      total_amount: '944.00',
      total_paid: '944.00',
      status: SlotBookingStatus.CONFIRMED,
      created_at: new Date(now.getTime() - 7200000),
    });

    const badmintonBookingId = '20000000-0000-4000-8000-000000000002';
    slotBookings.set(badmintonBookingId, {
      id: badmintonBookingId,
      booking_code: `KCP-${seedFy}-000008`,
      user_id: ids.anand,
      facility_id: ids.badminton,
      booking_date: tomorrowObj,
      start_time: parseTimeToDate('07:00'),
      end_time: parseTimeToDate('08:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '400.00',
      concession_discount: '150.00',
      taxable_subtotal: '250.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '45.00',
      total_amount: '295.00',
      total_paid: null,
      status: SlotBookingStatus.PENDING_PAYMENT,
      created_at: new Date(now.getTime() - 1800000),
    });

    slotBookings.set('20000000-0000-4000-8000-000000000003', {
      id: '20000000-0000-4000-8000-000000000003',
      booking_code: `KCP-${seedFy}-000003`,
      user_id: ids.anand,
      facility_id: ids.football,
      booking_date: todayDate,
      start_time: parseTimeToDate('06:00'),
      end_time: parseTimeToDate('07:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '2000.00',
      concession_discount: '800.00',
      taxable_subtotal: '1200.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '216.00',
      total_amount: '1416.00',
      total_paid: '1416.00',
      status: SlotBookingStatus.CONFIRMED,
      created_at: new Date(now.getTime() - 5 * 3600000),
    });

    slotBookings.set('20000000-0000-4000-8000-000000000004', {
      id: '20000000-0000-4000-8000-000000000004',
      booking_code: `KCP-${seedFy}-000004`,
      user_id: ids.kavya,
      facility_id: ids.badminton,
      booking_date: todayDate,
      start_time: parseTimeToDate('08:00'),
      end_time: parseTimeToDate('09:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '400.00',
      concession_discount: '0.00',
      taxable_subtotal: '400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '72.00',
      total_amount: '472.00',
      total_paid: '472.00',
      status: SlotBookingStatus.CONFIRMED,
      created_at: new Date(now.getTime() - 4 * 3600000),
    });

    slotBookings.set('20000000-0000-4000-8000-000000000005', {
      id: '20000000-0000-4000-8000-000000000005',
      booking_code: `KCP-${seedFy}-000005`,
      user_id: ids.arjun,
      facility_id: ids.turf,
      booking_date: todayDate,
      start_time: parseTimeToDate('17:00'),
      end_time: parseTimeToDate('18:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '1400.00',
      concession_discount: '0.00',
      taxable_subtotal: '1400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '252.00',
      total_amount: '1652.00',
      total_paid: '1652.00',
      status: SlotBookingStatus.CONFIRMED,
      created_at: new Date(now.getTime() - 3 * 3600000),
    });

    slotBookings.set('20000000-0000-4000-8000-000000000006', {
      id: '20000000-0000-4000-8000-000000000006',
      booking_code: `KCP-${seedFy}-000006`,
      user_id: ids.deepak,
      facility_id: ids.badminton,
      booking_date: todayDate,
      start_time: parseTimeToDate('19:00'),
      end_time: parseTimeToDate('20:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '400.00',
      concession_discount: '0.00',
      taxable_subtotal: '400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '72.00',
      total_amount: '472.00',
      total_paid: '472.00',
      status: SlotBookingStatus.CONFIRMED,
      created_at: new Date(now.getTime() - 90 * 60000),
    });

    slotBookings.set('20000000-0000-4000-8000-000000000007', {
      id: '20000000-0000-4000-8000-000000000007',
      booking_code: `KCP-${seedFy}-000007`,
      user_id: ids.rahul,
      facility_id: ids.football,
      booking_date: todayDate,
      start_time: parseTimeToDate('20:00'),
      end_time: parseTimeToDate('21:00'),
      court_partition: CourtPartition.FULL,
      base_fee: '2000.00',
      concession_discount: '800.00',
      taxable_subtotal: '1200.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      gst_amount: '216.00',
      total_amount: '1416.00',
      total_paid: null,
      status: SlotBookingStatus.PENDING_PAYMENT,
      created_at: new Date(now.getTime() - 45 * 60000),
    });

    const blockId1 = '30000000-0000-4000-8000-000000000001';
    authorityBlocks.set(blockId1, {
      id: blockId1,
      facility_id: ids.football,
      block_date: tomorrowObj,
      start_time: parseTimeToDate('06:00'),
      end_time: parseTimeToDate('07:00'),
      court_partition: CourtPartition.FULL,
      internal_reason: 'District Armed Reserve ceremonial parade rehearsal',
      block_type: 'RESERVED_DEPARTMENT' as ManagedSlotStatus,
      created_by_officer_id: ids.admin,
      is_active: true,
      created_at: now,
    });

    const blockId2 = '30000000-0000-4000-8000-000000000002';
    authorityBlocks.set(blockId2, {
      id: blockId2,
      facility_id: ids.turf,
      block_date: todayDate,
      start_time: parseTimeToDate('10:00'),
      end_time: parseTimeToDate('11:00'),
      court_partition: CourtPartition.FULL,
      internal_reason: 'Routine turf brushing and net tension inspection',
      block_type: 'BLOCKED_MAINTENANCE' as ManagedSlotStatus,
      created_by_officer_id: ids.admin,
      is_active: true,
      created_at: now,
    });

    const blockId3 = '30000000-0000-4000-8000-000000000003';
    authorityBlocks.set(blockId3, {
      id: blockId3,
      facility_id: ids.turf,
      block_date: todayDate,
      start_time: parseTimeToDate('06:00'),
      end_time: parseTimeToDate('07:00'),
      court_partition: CourtPartition.FULL,
      internal_reason: 'Kannur Armed Reserve morning squad fitness drill',
      block_type: 'RESERVED_DEPARTMENT' as ManagedSlotStatus,
      created_by_officer_id: ids.admin,
      is_active: true,
      created_at: now,
    });

    payments.set('50000000-0000-4000-8000-000000000001', {
      id: '50000000-0000-4000-8000-000000000001',
      receipt_no: `KCP-${seedFy}-000001`,
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: priyaPassId,
      user_id: ids.priya,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      base_fee: '1500.00',
      concession_discount: '0.00',
      taxable_subtotal: '1500.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '1500.00',
      gst_amount: '270.00',
      total_amount: '1770.00',
      total_paid: '1770.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: null,
      created_at: new Date(now.getTime() - 28 * 3600000),
    });

    payments.set('50000000-0000-4000-8000-000000000002', {
      id: '50000000-0000-4000-8000-000000000002',
      receipt_no: `KCP-${seedFy}-000002`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: turfBookingId,
      user_id: ids.priya,
      payment_mode: PaymentMode.OFFICE_RECEIPT,
      base_fee: '800.00',
      concession_discount: '0.00',
      taxable_subtotal: '800.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '800.00',
      gst_amount: '144.00',
      total_amount: '944.00',
      total_paid: '944.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: ids.admin,
      created_at: new Date(now.getTime() - 6 * 3600000),
    });

    payments.set('50000000-0000-4000-8000-000000000003', {
      id: '50000000-0000-4000-8000-000000000003',
      receipt_no: `KCP-${seedFy}-000003`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: '20000000-0000-4000-8000-000000000003',
      user_id: ids.anand,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      base_fee: '2000.00',
      concession_discount: '800.00',
      taxable_subtotal: '1200.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '1200.00',
      gst_amount: '216.00',
      total_amount: '1416.00',
      total_paid: '1416.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: null,
      created_at: new Date(now.getTime() - 5 * 3600000),
    });

    payments.set('50000000-0000-4000-8000-000000000004', {
      id: '50000000-0000-4000-8000-000000000004',
      receipt_no: `KCP-${seedFy}-000004`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: '20000000-0000-4000-8000-000000000004',
      user_id: ids.kavya,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      base_fee: '400.00',
      concession_discount: '0.00',
      taxable_subtotal: '400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '400.00',
      gst_amount: '72.00',
      total_amount: '472.00',
      total_paid: '472.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: null,
      created_at: new Date(now.getTime() - 4 * 3600000),
    });

    payments.set('50000000-0000-4000-8000-000000000005', {
      id: '50000000-0000-4000-8000-000000000005',
      receipt_no: `KCP-${seedFy}-000005`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: '20000000-0000-4000-8000-000000000005',
      user_id: ids.arjun,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      base_fee: '1400.00',
      concession_discount: '0.00',
      taxable_subtotal: '1400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '1400.00',
      gst_amount: '252.00',
      total_amount: '1652.00',
      total_paid: '1652.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: null,
      created_at: new Date(now.getTime() - 3 * 3600000),
    });

    payments.set('50000000-0000-4000-8000-000000000006', {
      id: '50000000-0000-4000-8000-000000000006',
      receipt_no: `KCP-${seedFy}-000006`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: '20000000-0000-4000-8000-000000000006',
      user_id: ids.deepak,
      payment_mode: PaymentMode.OFFICE_RECEIPT,
      base_fee: '400.00',
      concession_discount: '0.00',
      taxable_subtotal: '400.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '400.00',
      gst_amount: '72.00',
      total_amount: '472.00',
      total_paid: '472.00',
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: ids.admin,
      created_at: new Date(now.getTime() - 90 * 60000),
    });

    payments.set('50000000-0000-4000-8000-000000000007', {
      id: '50000000-0000-4000-8000-000000000007',
      receipt_no: `KCP-${seedFy}-000007`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: '20000000-0000-4000-8000-000000000007',
      user_id: ids.rahul,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      base_fee: '2000.00',
      concession_discount: '800.00',
      taxable_subtotal: '1200.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '1200.00',
      gst_amount: '216.00',
      total_amount: '1416.00',
      total_paid: '1416.00',
      status: PaymentStatus.PENDING_RECONCILIATION,
      recorded_by_officer_id: null,
      created_at: new Date(now.getTime() - 45 * 60000),
    });

    payments.set('50000000-0000-4000-8000-000000000008', {
      id: '50000000-0000-4000-8000-000000000008',
      receipt_no: `KCP-${seedFy}-000008`,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: badmintonBookingId,
      user_id: ids.anand,
      payment_mode: PaymentMode.OFFICE_RECEIPT,
      base_fee: '400.00',
      concession_discount: '150.00',
      taxable_subtotal: '250.00',
      gst_rate: '18.00',
      gst_mode: 'EXCLUSIVE' as GstModeType,
      base_amount: '250.00',
      gst_amount: '45.00',
      total_amount: '295.00',
      total_paid: '295.00',
      status: PaymentStatus.PENDING_RECONCILIATION,
      recorded_by_officer_id: ids.admin,
      created_at: new Date(now.getTime() - 25 * 60000),
    });

    // Advance deterministic counters immediately after seeding so live IDs continue consecutively
    for (const m of memberships.values()) {
      syncMembershipPassCounterFromCode(m.pass_code);
    }
    for (const b of slotBookings.values()) {
      syncGstReceiptCounterFromCode(b.booking_code);
    }
    for (const p of payments.values()) {
      syncGstReceiptCounterFromCode(p.receipt_no);
    }

    const seededAuditEntries: AnyRecord[] = [
      {
        id: '40000000-0000-4000-8000-000000000001',
        officer_id: ids.admin,
        action_category: 'SYSTEM_SEED',
        action_description:
          'Initialized Kannur City Police Sports Facilities directory with 4 facilities, 12 tariff schedules, and recurring daily time slots.',
        target_ref_id: 'KCP-SPORTS-CORE',
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'SYSTEM',
          facilities_seeded: seedFacilities.map((f) => f.code),
          reason: 'Initial sports complex directory and tariff schedule bootstrap.',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 36 * 3600000),
      },
      {
        id: '40000000-0000-4000-8000-000000000002',
        officer_id: ids.admin,
        action_category: 'FACILITY_UPDATED',
        action_description:
          "Officer 'insp_rajeev' verified tariff schedule for 'Kannur Police Indoor Wooden Badminton Court Complex' (BADMINTON_COURT).",
        target_ref_id: FacilityCode.BADMINTON_COURT,
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'FACILITY',
          facility_id: ids.badminton,
          facility_code: FacilityCode.BADMINTON_COURT,
          facility_name: 'Kannur Police Indoor Wooden Badminton Court Complex',
          public_rate: 400,
          govt_rate: 250,
          updated_fields: ['public_rate', 'govt_rate', 'operating_hours'],
          reason: 'Confirmed Public (₹400/hr) and Govt/Police concession (₹250/hr) tariff rates.',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 18 * 3600000),
      },
      {
        id: '40000000-0000-4000-8000-000000000003',
        officer_id: ids.admin,
        action_category: 'FACILITY_SLOT_BLOCKED',
        action_description: `Officer 'insp_rajeev' marked slot 05:00-06:00 on 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)' (${todayStr}) as RESERVED_DEPARTMENT. Reason: Kannur Armed Reserve morning squad fitness drill`,
        target_ref_id: blockId3,
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'SLOT',
          block_id: blockId3,
          facility_code: FacilityCode.POLICE_TURF,
          facility_name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
          date: todayStr,
          start_time: '05:00',
          end_time: '06:00',
          block_type: 'RESERVED_DEPARTMENT',
          block_status: 'RESERVED_DEPARTMENT',
          reason: 'Kannur Armed Reserve morning squad fitness drill',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 8 * 3600000),
      },
      {
        id: '40000000-0000-4000-8000-000000000004',
        officer_id: ids.admin,
        action_category: 'FACILITY_SLOT_BLOCKED',
        action_description: `Officer 'insp_rajeev' marked slot 10:00-11:00 on 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)' (${todayStr}) as BLOCKED_MAINTENANCE. Reason: Routine turf brushing and net tension inspection`,
        target_ref_id: blockId2,
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'SLOT',
          block_id: blockId2,
          facility_code: FacilityCode.POLICE_TURF,
          facility_name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
          date: todayStr,
          start_time: '10:00',
          end_time: '11:00',
          block_type: 'BLOCKED_MAINTENANCE',
          block_status: 'BLOCKED_MAINTENANCE',
          reason: 'Routine turf brushing and net tension inspection',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 7 * 3600000),
      },
      {
        id: '40000000-0000-4000-8000-000000000005',
        officer_id: ids.admin,
        action_category: 'OFFICE_RECEIPT_PAYMENT',
        action_description: `Officer 'insp_rajeev' recorded OFFICE_RECEIPT 'KCP-${seedFy}-000002' (INR 944.00) for SLOT_BOOKING 'KCP-${seedFy}-000002'.`,
        target_ref_id: `KCP-${seedFy}-000002`,
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'PAYMENT',
          receipt_no: `KCP-${seedFy}-000002`,
          pass_or_booking_code: `KCP-${seedFy}-000002`,
          facility_code: FacilityCode.POLICE_TURF,
          facility_name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
          payment_mode: PaymentMode.OFFICE_RECEIPT,
          base_amount: '800.00',
          gst_amount: '144.00',
          total_amount: '944.00',
          reason: 'Verified office receipt settlement for Police Turf half-court slot.',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 6 * 3600000),
      },
      {
        id: '40000000-0000-4000-8000-000000000006',
        officer_id: ids.admin,
        action_category: 'OFFICE_RECEIPT_PAYMENT',
        action_description: `Officer 'insp_rajeev' recorded OFFICE_RECEIPT 'KCP-${seedFy}-000006' (INR 472.00) for SLOT_BOOKING 'KCP-${seedFy}-000006'.`,
        target_ref_id: `KCP-${seedFy}-000006`,
        details: {
          officer_username: 'insp_rajeev',
          officer_role: UserRole.STAFF_ADMIN,
          target_entity: 'PAYMENT',
          receipt_no: `KCP-${seedFy}-000006`,
          pass_or_booking_code: `KCP-${seedFy}-000006`,
          facility_code: FacilityCode.BADMINTON_COURT,
          facility_name: 'Kannur Police Indoor Wooden Badminton Court Complex',
          payment_mode: PaymentMode.OFFICE_RECEIPT,
          base_amount: '400.00',
          gst_amount: '72.00',
          total_amount: '472.00',
          reason: 'Recorded counter payment receipt for Indoor Badminton Court slot.',
        },
        ip_address: '127.0.0.1',
        created_at: new Date(now.getTime() - 90 * 60000),
      },
    ];

    for (const entry of seededAuditEntries) {
      auditLogs.push(
        Object.freeze({
          ...entry,
          details: Object.freeze({ ...(entry.details ?? {}) }),
        })
      );
    }
  }

  seedInitialData();

  const rejectAuditMutation = async (operation: string) => {
    throw new AppError(
      `SECURITY VIOLATION: audit_logs is append-only; ${operation} is strictly prohibited.`,
      403,
      'AUDIT_LOG_IMMUTABLE'
    );
  };

  const client: AnyRecord = {
    user: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = users.get(where.id) ?? null;
        else if (where?.admin_receipt_no) {
          const targetNo = String(where.admin_receipt_no).trim();
          found =
            Array.from(users.values()).find((u) => u.admin_receipt_no === targetNo) ?? null;
        } else if (where?.username) {
          const normalizedUsername = String(where.username).trim().toLowerCase();
          found =
            Array.from(users.values()).find(
              (u) => String(u.username ?? '').trim().toLowerCase() === normalizedUsername
            ) ?? null;
        } else if (where?.email) {
          const normalizedEmail = String(where.email).trim().toLowerCase();
          found =
            Array.from(users.values()).find(
              (u) => u.email && String(u.email).trim().toLowerCase() === normalizedEmail
            ) ?? null;
        }
        return projectRecord(found, select, include);
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(users.values()).filter((u) => matchesWhere(u, where));
        return sortRecords(list, orderBy).map((u) => projectRecord(u, select, include));
      },
      count: async ({ where }: AnyRecord = {}) =>
        Array.from(users.values()).filter((u) => matchesWhere(u, where)).length,
      updateMany: async ({ where, data }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, existing] of users.entries()) {
          if (matchesWhere(existing, where)) {
            users.set(id, { ...existing, ...data, updated_at: new Date() });
            count += 1;
          }
        }
        return { count };
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const now = new Date();
        const normalizedUsername = String(data.username).trim().toLowerCase();
        const normalizedEmail =
          typeof data.email === 'string' && data.email.trim().length > 0
            ? data.email.trim().toLowerCase()
            : null;
        const assignedAdminReceiptNo = allocateNextAdminReceiptNo(data.admin_receipt_no ?? null);
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          admin_receipt_no: assignedAdminReceiptNo,
          username: normalizedUsername,
          password_hash: data.password_hash,
          full_name: data.full_name,
          email: normalizedEmail,
          role: data.role ?? UserRole.PUBLIC,
          account_status: data.account_status ?? AccountStatus.ACTIVE,
          govtVerificationStatus: data.govtVerificationStatus ?? GovtVerificationStatus.NONE,
          penNumber: data.penNumber ?? null,
          govtDepartment: data.govtDepartment ?? null,
          govtSubmittedAt: data.govtSubmittedAt ?? null,
          govtReviewedAt: data.govtReviewedAt ?? null,
          govtReviewedById: data.govtReviewedById ?? null,
          govtReviewNote: data.govtReviewNote ?? null,
          ban_reason: data.ban_reason ?? null,
          profile_photo_url: data.profile_photo_url ?? null,
          photo_data_url: data.photo_data_url ?? null,
          gender: data.gender ?? null,
          date_of_birth: data.date_of_birth ?? null,
          parent_name: data.parent_name ?? null,
          present_address: data.present_address ?? null,
          city_locality: data.city_locality ?? null,
          pin_code: data.pin_code ?? null,
          permanent_address: data.permanent_address ?? null,
          designation: data.designation ?? null,
          office_address: data.office_address ?? null,
          track_purpose: data.track_purpose ?? null,
          is_registered_sportsperson: data.is_registered_sportsperson ?? false,
          sport_discipline: data.sport_discipline ?? null,
          association_details: data.association_details ?? null,
          badminton_admission_paid: data.badminton_admission_paid ?? false,
          token_version: data.token_version ?? 0,
          must_change_password: data.must_change_password ?? false,
          notificationsReadAt: data.notificationsReadAt ?? null,
          created_at: now,
          updated_at: now,
        };
        users.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = users.get(where.id);
        if (!existing) throw new Error(`User '${where.id}' not found`);
        const resolvedData: AnyRecord = { ...data };
        if (
          resolvedData.admin_receipt_no !== undefined &&
          resolvedData.admin_receipt_no !== existing.admin_receipt_no
        ) {
          throw new AppError(
            'SECURITY VIOLATION: admin_receipt_no is permanently locked to the member and cannot be modified or reassigned.',
            403,
            'ADMIN_RECEIPT_NO_LOCKED'
          );
        }
        delete resolvedData.admin_receipt_no;
        if (resolvedData.email !== undefined) {
          resolvedData.email =
            typeof resolvedData.email === 'string' && resolvedData.email.trim().length > 0
              ? resolvedData.email.trim().toLowerCase()
              : null;
        }
        if (
          resolvedData.token_version &&
          typeof resolvedData.token_version === 'object' &&
          'increment' in resolvedData.token_version
        ) {
          resolvedData.token_version =
            Number(existing.token_version ?? 0) + Number(resolvedData.token_version.increment);
        }
        const updated: AnyRecord = { ...existing, ...resolvedData, updated_at: new Date() };
        users.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
    },

    facility: {
      findUnique: async ({ where, include, select }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = facilities.get(where.id) ?? null;
        else if (where?.code) {
          found = Array.from(facilities.values()).find((f) => f.code === where.code) ?? null;
        }
        return projectRecord(found, select, include);
      },
      findMany: async ({ where, include, select, orderBy }: AnyRecord = {}) => {
        const list = Array.from(facilities.values()).filter((f) => matchesWhere(f, where));
        return sortRecords(list, orderBy).map((f) => projectRecord(f, select, include));
      },
      create: async ({ data, include, select }: AnyRecord) => {
        const record: AnyRecord = {
          id: data.id ?? crypto.randomUUID(),
          code: data.code,
          name: data.name,
          category: data.category ?? 'Sports Facility',
          court_count: data.court_count ?? 1,
          court_unit_label: data.court_unit_label ?? 'Courts',
          operational_status: data.operational_status ?? 'ACTIVE',
          max_capacity_per_slot: data.max_capacity_per_slot ?? data.slot_capacity ?? 1,
          slot_capacity: data.slot_capacity ?? data.max_capacity_per_slot ?? 1,
          booking_mode: data.booking_mode ?? 'HOURLY_SLOTS',
          booking_lock_mode: data.booking_lock_mode ?? 'EXCLUSIVE',
          gst_mode: data.gst_mode ?? 'EXCLUSIVE',
          description: data.description ?? '',
          operating_start: data.operating_start,
          operating_end: data.operating_end,
          slot_duration_mins: data.slot_duration_mins ?? 60,
          daily_user_hour_cap: data.daily_user_hour_cap ?? 2,
          monthly_member_cap: data.monthly_member_cap ?? null,
          is_partitionable: data.is_partitionable ?? false,
        };
        facilities.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, include, select }: AnyRecord) => {
        let existing: AnyRecord | undefined;
        if (where?.id) existing = facilities.get(where.id);
        else if (where?.code) {
          existing = Array.from(facilities.values()).find((f) => f.code === where.code);
        }
        if (!existing) throw new Error(`Facility '${where?.id ?? where?.code}' not found`);
        const updated = { ...existing, ...data };
        facilities.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
      delete: async ({ where }: AnyRecord) => {
        const existing = where?.id ? facilities.get(where.id) : null;
        if (!existing) throw new Error(`Facility '${where?.id}' not found`);
        facilities.delete(existing.id);
        return { ...existing };
      },
    },

    facilitySlot: {
      findUnique: async ({ where, include, select }: AnyRecord) => {
        const found = where?.id ? facilitySlots.get(where.id) ?? null : null;
        return projectRecord(found, select, include);
      },
      findMany: async ({ where, include, select, orderBy }: AnyRecord = {}) => {
        const list = Array.from(facilitySlots.values()).filter((s) => matchesWhere(s, where));
        return sortRecords(list, orderBy ?? { start_time: 'asc' }).map((s) =>
          projectRecord(s, select, include)
        );
      },
      create: async ({ data, include, select }: AnyRecord) => {
        const now = new Date();
        const record: FacilitySlotRecord = {
          id: data.id ?? crypto.randomUUID(),
          facility_id: data.facility_id,
          slot_date: data.slot_date ?? null,
          start_time: data.start_time,
          end_time: data.end_time,
          max_capacity: data.max_capacity ?? 1,
          status: data.status ?? 'OPEN',
          block_reason: data.block_reason ?? null,
          court_partition: data.court_partition ?? CourtPartition.FULL,
          restricted_to_role: data.restricted_to_role ?? null,
          min_batch_members: data.min_batch_members ?? null,
          pricing_tier_label: data.pricing_tier_label ?? null,
          public_rate_override: data.public_rate_override ?? null,
          govt_rate_override: data.govt_rate_override ?? null,
          half_court_public_override: data.half_court_public_override ?? null,
          half_court_govt_override: data.half_court_govt_override ?? null,
          weekend_public_rate_override: data.weekend_public_rate_override ?? null,
          weekend_govt_rate_override: data.weekend_govt_rate_override ?? null,
          weekend_half_court_public_override: data.weekend_half_court_public_override ?? null,
          weekend_half_court_govt_override: data.weekend_half_court_govt_override ?? null,
          created_at: now,
          updated_at: now,
        };
        facilitySlots.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, include, select }: AnyRecord) => {
        const existing = facilitySlots.get(where.id);
        if (!existing) throw new Error(`FacilitySlot '${where.id}' not found`);
        const updated: FacilitySlotRecord = {
          ...existing,
          ...data,
          updated_at: new Date(),
        };
        facilitySlots.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
      delete: async ({ where }: AnyRecord) => {
        const existing = facilitySlots.get(where.id);
        if (!existing) throw new Error(`FacilitySlot '${where.id}' not found`);
        facilitySlots.delete(existing.id);
        return { ...existing };
      },
      deleteMany: async ({ where }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, slot] of facilitySlots.entries()) {
          if (matchesWhere(slot, where)) {
            facilitySlots.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },

    facilityWeeklyBlock: {
      findUnique: async ({ where, include, select }: AnyRecord) => {
        const found = where?.id ? facilityWeeklyBlocks.get(where.id) ?? null : null;
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, include, select, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(facilityWeeklyBlocks.values()).filter((wb) => matchesWhere(wb, where)),
          orderBy ?? [{ day_of_week: 'asc' }, { start_time: 'asc' }]
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, include, select, orderBy }: AnyRecord = {}) => {
        const list = Array.from(facilityWeeklyBlocks.values()).filter((wb) =>
          matchesWhere(wb, where)
        );
        return sortRecords(
          list,
          orderBy ?? [{ day_of_week: 'asc' }, { start_time: 'asc' }]
        ).map((wb) => projectRecord(wb, select, include));
      },
      create: async ({ data, include, select }: AnyRecord) => {
        const now = new Date();
        const record: FacilityWeeklyBlockRecord = {
          id: data.id ?? crypto.randomUUID(),
          facility_id: data.facility_id,
          day_of_week: Number(data.day_of_week),
          start_time: data.start_time,
          end_time: data.end_time,
          public_label: String(data.public_label),
          is_active: data.is_active ?? true,
          created_at: now,
          updated_at: now,
        };
        facilityWeeklyBlocks.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, include, select }: AnyRecord) => {
        const existing = facilityWeeklyBlocks.get(where.id);
        if (!existing) throw new Error(`FacilityWeeklyBlock '${where.id}' not found`);
        const updated: FacilityWeeklyBlockRecord = {
          ...existing,
          ...data,
          updated_at: new Date(),
        };
        facilityWeeklyBlocks.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
      delete: async ({ where }: AnyRecord) => {
        const existing = facilityWeeklyBlocks.get(where.id);
        if (!existing) throw new Error(`FacilityWeeklyBlock '${where.id}' not found`);
        facilityWeeklyBlocks.delete(existing.id);
        return { ...existing };
      },
      deleteMany: async ({ where }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, wb] of facilityWeeklyBlocks.entries()) {
          if (matchesWhere(wb, where)) {
            facilityWeeklyBlocks.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },

    tariff: {
      findUnique: async ({ where }: AnyRecord) => {
        if (where?.id) return tariffs.get(where.id) ? { ...tariffs.get(where.id)! } : null;
        if (where?.uq_tariff_facility_category_type) {
          const { facility_id, user_category, booking_type } =
            where.uq_tariff_facility_category_type;
          const match = Array.from(tariffs.values()).find(
            (t) =>
              t.facility_id === facility_id &&
              t.user_category === user_category &&
              t.booking_type === booking_type
          );
          return match ? { ...match } : null;
        }
        return null;
      },
      findMany: async ({ where, orderBy }: AnyRecord = {}) =>
        sortRecords(
          Array.from(tariffs.values()).filter((t) => matchesWhere(t, where)),
          orderBy
        ).map((t) => ({ ...t })),
      create: async ({ data }: AnyRecord) => {
        const record: AnyRecord = {
          id: data.id ?? crypto.randomUUID(),
          facility_id: data.facility_id,
          user_category: data.user_category,
          booking_type: data.booking_type,
          base_price: data.base_price,
          gst_percent: data.gst_percent ?? '18.00',
          is_active: data.is_active ?? true,
        };
        tariffs.set(record.id, record);
        return { ...record };
      },
      update: async ({ where, data }: AnyRecord) => {
        const existing = tariffs.get(where.id);
        if (!existing) throw new Error(`Tariff '${where.id}' not found`);
        const updated = { ...existing, ...data };
        tariffs.set(updated.id, updated);
        return { ...updated };
      },
      upsert: async ({ where, update, create }: AnyRecord) => {
        const key = where?.uq_tariff_facility_category_type;
        const existing = key
          ? Array.from(tariffs.values()).find(
              (t) =>
                t.facility_id === key.facility_id &&
                t.user_category === key.user_category &&
                t.booking_type === key.booking_type
            )
          : where?.id
            ? tariffs.get(where.id)
            : undefined;
        if (existing) {
          const updated = { ...existing, ...update };
          tariffs.set(updated.id, updated);
          return { ...updated };
        }
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          facility_id: create.facility_id,
          user_category: create.user_category,
          booking_type: create.booking_type,
          base_price: create.base_price,
          gst_percent: create.gst_percent ?? '18.00',
          is_active: create.is_active ?? true,
        };
        tariffs.set(record.id, record);
        return { ...record };
      },
    },

    membership: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = memberships.get(where.id) ?? null;
        else if (where?.pass_code) {
          found =
            Array.from(memberships.values()).find((m) => m.pass_code === where.pass_code) ?? null;
        }
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(memberships.values()).filter((m) => matchesWhere(m, where)),
          orderBy
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(memberships.values()).filter((m) => matchesWhere(m, where));
        return sortRecords(list, orderBy).map((m) => projectRecord(m, select, include));
      },
      count: async ({ where }: AnyRecord = {}) =>
        Array.from(memberships.values()).filter((m) => matchesWhere(m, where)).length,
      create: async ({ data, select, include }: AnyRecord) => {
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          pass_code: data.pass_code,
          user_id: data.user_id,
          facility_id: data.facility_id,
          duration_months: data.duration_months,
          start_date: data.start_date ?? null,
          end_date: data.end_date ?? null,
          session_window: data.session_window,
          govt_service_proof_url: data.govt_service_proof_url ?? null,
          track_purpose: data.track_purpose ?? null,
          is_registered_sportsperson: data.is_registered_sportsperson ?? false,
          sport_discipline: data.sport_discipline ?? null,
          association_details: data.association_details ?? null,
          declaration_accepted: data.declaration_accepted ?? false,
          is_police_waiver: data.is_police_waiver ?? false,
          status: data.status ?? MembershipStatus.PENDING_APPROVAL,
          base_fee: data.base_fee ?? null,
          concession_discount: data.concession_discount ?? null,
          taxable_subtotal: data.taxable_subtotal ?? null,
          gst_rate: data.gst_rate ?? null,
          gst_mode: data.gst_mode ?? 'EXCLUSIVE',
          gst_amount: data.gst_amount ?? null,
          total_paid: data.total_paid ?? null,
          reviewed_by_officer_id: data.reviewed_by_officer_id ?? null,
          officer_remarks: data.officer_remarks ?? null,
          id_card_saved_at: data.id_card_saved_at ?? null,
          created_at: new Date(),
        };
        memberships.set(record.id, record);
        syncMembershipPassCounterFromCode(record.pass_code);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = memberships.get(where.id);
        if (!existing) throw new Error(`Membership '${where.id}' not found`);
        const updated = { ...existing, ...data };
        memberships.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
    },

    slotBooking: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = slotBookings.get(where.id) ?? null;
        else if (where?.booking_code) {
          found =
            Array.from(slotBookings.values()).find((b) => b.booking_code === where.booking_code) ??
            null;
        }
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(slotBookings.values()).filter((b) => matchesWhere(b, where)),
          orderBy
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(slotBookings.values()).filter((b) => matchesWhere(b, where));
        return sortRecords(list, orderBy).map((b) => projectRecord(b, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          booking_code: data.booking_code,
          user_id: data.user_id,
          facility_id: data.facility_id,
          booking_date: data.booking_date,
          start_time: data.start_time,
          end_time: data.end_time,
          court_partition: data.court_partition ?? CourtPartition.FULL,
          activity_mode: data.activity_mode ?? 'REGULAR',
          pricing_tier_label: data.pricing_tier_label ?? null,
          base_fee: data.base_fee ?? null,
          concession_discount: data.concession_discount ?? null,
          taxable_subtotal: data.taxable_subtotal ?? null,
          gst_rate: data.gst_rate ?? null,
          gst_mode: data.gst_mode ?? 'EXCLUSIVE',
          gst_amount: data.gst_amount ?? null,
          security_deposit: data.security_deposit ?? null,
          admission_fee: data.admission_fee ?? null,
          total_amount: data.total_amount,
          total_paid: data.total_paid ?? null,
          status: data.status ?? SlotBookingStatus.PENDING_PAYMENT,
          holdExpiresAt: data.holdExpiresAt ?? null,
          created_at: new Date(),
        };
        slotBookings.set(record.id, record);
        syncGstReceiptCounterFromCode(record.booking_code);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = slotBookings.get(where.id);
        if (!existing) throw new Error(`SlotBooking '${where.id}' not found`);
        const updated = { ...existing, ...data };
        slotBookings.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
      updateMany: async ({ where, data }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, b] of slotBookings.entries()) {
          if (matchesWhere(b, where)) {
            slotBookings.set(id, { ...b, ...data });
            count += 1;
          }
        }
        return { count };
      },
    },

    authorityBlock: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        const found = where?.id ? authorityBlocks.get(where.id) ?? null : null;
        return projectRecord(found, select, include);
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(authorityBlocks.values()).filter((blk) =>
          matchesWhere(blk, where)
        );
        return sortRecords(list, orderBy).map((blk) => projectRecord(blk, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          facility_id: data.facility_id,
          block_date: data.block_date,
          start_time: data.start_time,
          end_time: data.end_time,
          court_partition: data.court_partition ?? CourtPartition.FULL,
          internal_reason: data.internal_reason,
          block_type: data.block_type ?? null,
          created_by_officer_id: data.created_by_officer_id,
          is_active: data.is_active ?? true,
          created_at: new Date(),
        };
        authorityBlocks.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = authorityBlocks.get(where.id);
        if (!existing) throw new Error(`AuthorityBlock '${where.id}' not found`);
        const updated = { ...existing, ...data };
        authorityBlocks.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
    },

    payment: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = payments.get(where.id) ?? null;
        else if (where?.receipt_no) {
          found =
            Array.from(payments.values()).find((p) => p.receipt_no === where.receipt_no) ?? null;
        } else if (where?.gatewayOrderId) {
          found =
            Array.from(payments.values()).find(
              (p) => p.gatewayOrderId && p.gatewayOrderId === where.gatewayOrderId
            ) ?? null;
        } else if (where?.gatewayPaymentId) {
          found =
            Array.from(payments.values()).find(
              (p) => p.gatewayPaymentId && p.gatewayPaymentId === where.gatewayPaymentId
            ) ?? null;
        }
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(payments.values()).filter((p) => matchesWhere(p, where)),
          orderBy
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(payments.values()).filter((p) => matchesWhere(p, where));
        return sortRecords(list, orderBy).map((p) => projectRecord(p, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        if (data.gatewayOrderId) {
          const dupOrder = Array.from(payments.values()).find(
            (p) => p.gatewayOrderId === data.gatewayOrderId
          );
          if (dupOrder) {
            throw new Error(`Unique constraint failed on gatewayOrderId: ${data.gatewayOrderId}`);
          }
        }
        if (data.gatewayPaymentId) {
          const dupPay = Array.from(payments.values()).find(
            (p) => p.gatewayPaymentId === data.gatewayPaymentId
          );
          if (dupPay) {
            throw new Error(
              `Unique constraint failed on gatewayPaymentId: ${data.gatewayPaymentId}`
            );
          }
        }
        const record: AnyRecord = {
          id: crypto.randomUUID(),
          receipt_no: data.receipt_no,
          member_admin_receipt_no: data.member_admin_receipt_no ?? null,
          reference_type: data.reference_type,
          reference_id: data.reference_id,
          user_id: data.user_id,
          payment_mode: data.payment_mode,
          payment_channel: data.payment_channel ?? null,
          external_reference_no: data.external_reference_no ?? null,
          notes: data.notes ?? null,
          base_fee: data.base_fee ?? null,
          concession_discount: data.concession_discount ?? null,
          taxable_subtotal: data.taxable_subtotal ?? null,
          gst_rate: data.gst_rate ?? null,
          gst_mode: data.gst_mode ?? 'EXCLUSIVE',
          base_amount: data.base_amount,
          gst_amount: data.gst_amount,
          security_deposit: data.security_deposit ?? null,
          admission_fee: data.admission_fee ?? null,
          total_amount: data.total_amount,
          total_paid: data.total_paid ?? data.total_amount,
          status: data.status ?? PaymentStatus.SETTLED,
          gatewayProvider: data.gatewayProvider ?? null,
          gatewayOrderId: data.gatewayOrderId ?? null,
          gatewayPaymentId: data.gatewayPaymentId ?? null,
          gatewaySignature: data.gatewaySignature ?? null,
          gatewayRefundId: data.gatewayRefundId ?? null,
          refundedAmount: data.refundedAmount ?? null,
          refundStatus: data.refundStatus ?? 'NONE',
          refundedAt: data.refundedAt ?? null,
          recorded_by_officer_id: data.recorded_by_officer_id ?? null,
          created_at: new Date(),
        };
        payments.set(record.id, record);
        syncGstReceiptCounterFromCode(record.receipt_no);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = where?.id
          ? payments.get(where.id)
          : where?.receipt_no
            ? Array.from(payments.values()).find((p) => p.receipt_no === where.receipt_no)
            : where?.gatewayOrderId
              ? Array.from(payments.values()).find(
                  (p) => p.gatewayOrderId === where.gatewayOrderId
                )
              : where?.gatewayPaymentId
                ? Array.from(payments.values()).find(
                    (p) => p.gatewayPaymentId === where.gatewayPaymentId
                  )
                : undefined;
        if (!existing) {
          throw new Error(
            `Payment '${where?.id ?? where?.receipt_no ?? where?.gatewayOrderId ?? where?.gatewayPaymentId}' not found`
          );
        }
        const updated = { ...existing, ...data };
        payments.set(updated.id, updated);
        syncGstReceiptCounterFromCode(updated.receipt_no);
        return projectRecord(updated, select, include);
      },
      updateMany: async ({ where, data }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, p] of payments.entries()) {
          if (matchesWhere(p, where)) {
            payments.set(id, { ...p, ...data });
            count += 1;
          }
        }
        return { count };
      },
      deleteMany: async ({ where }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, p] of payments.entries()) {
          if (matchesWhere(p, where)) {
            payments.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },

    paymentWebhookEvent: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) found = paymentWebhookEvents.get(where.id) ?? null;
        else if (where?.eventId) {
          found =
            Array.from(paymentWebhookEvents.values()).find((e) => e.eventId === where.eventId) ??
            null;
        }
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(paymentWebhookEvents.values()).filter((e) => matchesWhere(e, where)),
          orderBy
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(paymentWebhookEvents.values()).filter((e) =>
          matchesWhere(e, where)
        );
        return sortRecords(list, orderBy).map((e) => projectRecord(e, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const existing = Array.from(paymentWebhookEvents.values()).find(
          (e) => e.eventId === data.eventId
        );
        if (existing) {
          throw new Error(`Unique constraint failed on eventId: ${data.eventId}`);
        }
        const record: AnyRecord = {
          id: data.id ?? crypto.randomUUID(),
          eventId: data.eventId,
          provider: data.provider,
          eventType: data.eventType,
          processedAt: data.processedAt ?? new Date(),
        };
        paymentWebhookEvents.set(record.id, record);
        return projectRecord(record, select, include);
      },
      upsert: async ({ where, create: createData, update: updateData, select, include }: AnyRecord) => {
        const existing = where?.eventId
          ? Array.from(paymentWebhookEvents.values()).find((e) => e.eventId === where.eventId)
          : where?.id
            ? paymentWebhookEvents.get(where.id)
            : undefined;
        if (existing) {
          const updated = { ...existing, ...updateData };
          paymentWebhookEvents.set(updated.id, updated);
          return projectRecord(updated, select, include);
        }
        const record: AnyRecord = {
          id: createData.id ?? crypto.randomUUID(),
          eventId: createData.eventId,
          provider: createData.provider,
          eventType: createData.eventType,
          processedAt: createData.processedAt ?? new Date(),
        };
        paymentWebhookEvents.set(record.id, record);
        return projectRecord(record, select, include);
      },
      deleteMany: async ({ where }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, evt] of paymentWebhookEvents.entries()) {
          if (matchesWhere(evt, where)) {
            paymentWebhookEvents.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },

    auditLog: {
      findMany: async ({ where, select, include, orderBy, take }: AnyRecord = {}) => {
        const list = auditLogs.filter((a) => matchesWhere(a, where));
        const sorted = sortRecords(list, orderBy);
        const sliced =
          typeof take === 'number' && take >= 0 ? sorted.slice(0, take) : sorted;
        return sliced.map((a) => projectRecord(a, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const safeDetails =
          data.details && typeof data.details === 'object'
            ? Object.freeze({ ...data.details })
            : {};
        const record: AnyRecord = Object.freeze({
          id: crypto.randomUUID(),
          officer_id: data.officer_id,
          action_category: data.action_category,
          action_description: data.action_description,
          target_ref_id: data.target_ref_id ?? null,
          details: safeDetails,
          ip_address: data.ip_address,
          created_at: new Date(),
        });
        auditLogs.push(record);
        return projectRecord(record, select, include);
      },
      update: () => rejectAuditMutation('UPDATE'),
      updateMany: () => rejectAuditMutation('UPDATE'),
      upsert: () => rejectAuditMutation('UPSERT'),
      delete: () => rejectAuditMutation('DELETE'),
      deleteMany: () => rejectAuditMutation('DELETE'),
    },

    passwordResetToken: {
      findUnique: async ({ where, select, include }: AnyRecord) => {
        let found: AnyRecord | null = null;
        if (where?.id) {
          found = passwordResetTokens.get(where.id) ?? null;
        } else if (where?.token_hash) {
          found =
            Array.from(passwordResetTokens.values()).find(
              (t) => t.token_hash === where.token_hash
            ) ?? null;
        }
        return projectRecord(found, select, include);
      },
      findFirst: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = sortRecords(
          Array.from(passwordResetTokens.values()).filter((t) => matchesWhere(t, where)),
          orderBy
        );
        return list.length > 0 ? projectRecord(list[0], select, include) : null;
      },
      findMany: async ({ where, select, include, orderBy }: AnyRecord = {}) => {
        const list = Array.from(passwordResetTokens.values()).filter((t) => matchesWhere(t, where));
        return sortRecords(list, orderBy).map((t) => projectRecord(t, select, include));
      },
      create: async ({ data, select, include }: AnyRecord) => {
        const record: AnyRecord = {
          id: data.id ?? crypto.randomUUID(),
          user_id: data.user_id,
          token_hash: data.token_hash,
          expires_at: data.expires_at,
          used_at: data.used_at ?? null,
          created_at: new Date(),
        };
        passwordResetTokens.set(record.id, record);
        return projectRecord(record, select, include);
      },
      update: async ({ where, data, select, include }: AnyRecord) => {
        const existing = where?.id
          ? passwordResetTokens.get(where.id)
          : Array.from(passwordResetTokens.values()).find(
              (t) => t.token_hash === where?.token_hash
            );
        if (!existing) throw new Error(`PasswordResetToken not found`);
        const updated = { ...existing, ...data };
        passwordResetTokens.set(updated.id, updated);
        return projectRecord(updated, select, include);
      },
      updateMany: async ({ where, data }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, token] of passwordResetTokens.entries()) {
          if (matchesWhere(token, where)) {
            passwordResetTokens.set(id, { ...token, ...data });
            count += 1;
          }
        }
        return { count };
      },
      delete: async ({ where }: AnyRecord) => {
        const existing = where?.id ? passwordResetTokens.get(where.id) : null;
        if (!existing) throw new Error(`PasswordResetToken not found`);
        passwordResetTokens.delete(existing.id);
        return { ...existing };
      },
      deleteMany: async ({ where }: AnyRecord = {}) => {
        let count = 0;
        for (const [id, token] of passwordResetTokens.entries()) {
          if (matchesWhere(token, where)) {
            passwordResetTokens.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },

    $nextGstReceiptId: async (fyCode?: string) => allocateNextGstReceiptId(fyCode),
    $nextMembershipPassCode: async () => allocateNextMembershipPassCode(),
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    $transaction: async (callback: (tx: AnyRecord) => Promise<unknown>) => callback(client),
    $disconnect: async () => undefined,
  };

  return client;
}

export const inMemoryPrisma = createInMemoryPrisma();
