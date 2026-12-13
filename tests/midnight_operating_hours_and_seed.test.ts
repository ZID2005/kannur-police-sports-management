import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  doTimeRangesOverlap,
  endTimeToMinutes,
  formatDateOnly,
  formatEndDateToTime,
  getTodayIstDateStr,
  normalizeEndTimeString,
  parseDateOnly,
  parseTimeToDate,
} from '../src/utils/time';
import { runSeed } from '../prisma/seed';

let activeDb = createInMemoryPrisma();

vi.mock('../src/config/database', () => ({
  get prisma() {
    return activeDb;
  },
  isUsingInMemoryDb: true,
}));

import app from '../src/app';

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'];
}

function getFutureDateStr(daysAhead: number): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + daysAhead);
  return formatDateOnly(dt);
}

describe('Midnight Close Time (00:00 / 24:00), Migration SQL & Seed PostgreSQL Audit', () => {
  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('ships a new Prisma migration allowing TIME 00:00:00 midnight close times on facilities and time-range tables', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'prisma/migrations/20261210000000_allow_midnight_close_time/migration.sql'
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');

    // Uses the real PostgreSQL column names ("operating_start", "operating_end"), never non-existent open_time/close_time
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "chk_facilities_operating_hours"');
    expect(sql).toContain('ADD CONSTRAINT "chk_facilities_operating_hours"');
    expect(sql).toContain('"operating_end" > "operating_start"');
    expect(sql).toContain(
      `("operating_end" = TIME '00:00:00' AND "operating_start" > TIME '00:00:00')`
    );
    expect(sql).not.toMatch(/\bclose_time\b|\bopen_time\b/);

    // Also covers the 23:00-00:00 slot, weekly block, booking, and authority block constraints
    expect(sql).toContain('"chk_facility_slots_time_range"');
    expect(sql).toContain('"chk_facility_weekly_blocks_time_range"');
    expect(sql).toContain('"chk_slot_bookings_time_range"');
    expect(sql).toContain('"chk_authority_blocks_time_range"');
  });

  it('handles both in-memory (1970-01-02T00:00Z) and real PostgreSQL TIME 00:00:00 (1970-01-01T00:00Z) end times cleanly', () => {
    const pgStart23 = new Date('1970-01-01T23:00:00.000Z');
    const pgMidnight = new Date('1970-01-01T00:00:00.000Z');
    const memMidnight = new Date('1970-01-02T00:00:00.000Z');
    const pgStart22 = new Date('1970-01-01T22:00:00.000Z');

    expect(formatEndDateToTime(pgMidnight, pgStart23)).toBe('24:00');
    expect(formatEndDateToTime(memMidnight, pgStart23)).toBe('24:00');
    expect(formatEndDateToTime(pgMidnight, pgMidnight)).toBe('00:00');

    expect(endTimeToMinutes('00:00', 360)).toBe(1440);
    expect(endTimeToMinutes('24:00', 360)).toBe(1440);
    expect(endTimeToMinutes('00:00', 0)).toBe(0);
    expect(endTimeToMinutes('24:00', 0)).toBe(0);
    expect(normalizeEndTimeString('00:00', '06:00')).toBe('24:00');
    expect(normalizeEndTimeString('24:00', '06:00')).toBe('24:00');

    // Overlap check between real PostgreSQL 23:00-00:00 and in-memory 23:00-24:00
    expect(doTimeRangesOverlap(pgStart23, pgMidnight, pgStart23, memMidnight)).toBe(true);
    expect(doTimeRangesOverlap(pgStart23, pgMidnight, pgStart23, pgMidnight)).toBe(true);
    // Adjacent 22:00-23:00 must NOT overlap 23:00-00:00
    expect(doTimeRangesOverlap(pgStart22, pgStart23, pgStart23, pgMidnight)).toBe(false);
    // 00:00-01:00 must NOT overlap 23:00-00:00
    expect(
      doTimeRangesOverlap(
        pgMidnight,
        new Date('1970-01-01T01:00:00.000Z'),
        pgStart23,
        pgMidnight
      )
    ).toBe(false);
  });

  it('allows creating and updating facilities with 00:00 or 24:00 midnight close times and rejects 00:00-00:00 or inverted hours', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Create facility with operating_start: 06:00, operating_end: 00:00 -> 18 hourly slots up to 24:00
    const createRes = await request(app)
      .post('/api/admin/facilities')
      .set('Cookie', adminCookie)
      .send({
        name: 'Kannur Police Night Futsal Arena',
        category: 'Floodlit Artificial Turf',
        court_count: 1,
        court_unit_label: 'Court',
        operational_status: 'ACTIVE',
        max_capacity_per_slot: 1,
        operating_start: '06:00',
        operating_end: '00:00',
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        public_rate: 1200,
        govt_rate: 800,
        description: 'Floodlit futsal court open daily until midnight.',
      });

    expect(createRes.status).toBe(201);
    const created = createRes.body.data.facility;
    expect(created.operating_start).toBe('06:00');
    expect(created.operating_end).toBe('24:00');
    expect(created.slots).toHaveLength(18);
    expect(created.slots[17].start_time).toBe('23:00');
    expect(created.slots[17].end_time).toBe('24:00');

    // 2. Update POLICE_TURF with operating_end: '00:00' -> succeeds cleanly
    const updateMidnightRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF')
      .set('Cookie', adminCookie)
      .send({
        operating_start: '06:00',
        operating_end: '00:00',
      });
    expect(updateMidnightRes.status).toBe(200);
    expect(updateMidnightRes.body.data.facility.operating_end).toBe('24:00');

    // 3. Reject 00:00 -> 00:00 and inverted 22:00 -> 06:00
    const zeroSpanRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF')
      .set('Cookie', adminCookie)
      .send({
        operating_start: '00:00',
        operating_end: '00:00',
      });
    expect(zeroSpanRes.status).toBe(400);
    expect(zeroSpanRes.body.errorCode).toBe('INVALID_OPERATING_HOURS');

    const invertedRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF')
      .set('Cookie', adminCookie)
      .send({
        operating_start: '22:00',
        operating_end: '06:00',
      });
    expect(invertedRes.status).toBe(400);
    expect(invertedRes.body.errorCode).toBe('INVALID_OPERATING_HOURS');
  });

  it('supports booking, overlap detection, pricing, authority blocks, and facility edits when PostgreSQL returns TIME 00:00:00 as 1970-01-01T00:00Z', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookie = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getFutureDateStr(12);

    // Mutate stored POLICE_TURF facility and its 23:00-24:00 slot to PostgreSQL's 1970-01-01T00:00:00.000Z representation
    const pgMidnight = new Date('1970-01-01T00:00:00.000Z');
    const turf = await activeDb.facility.findUnique({ where: { code: 'POLICE_TURF' } });
    expect(turf).toBeTruthy();
    await activeDb.facility.update({
      where: { id: turf!.id },
      data: { operating_end: pgMidnight },
    });

    const turfSlots = await activeDb.facilitySlot.findMany({ where: { facility_id: turf!.id } });
    const lastSlot = turfSlots.find((s) => s.start_time.getUTCHours() === 23);
    expect(lastSlot).toBeTruthy();
    await activeDb.facilitySlot.update({
      where: { id: lastSlot!.id },
      data: { end_time: pgMidnight },
    });

    // 1. Admin update without touching operating_end still succeeds (no false INVALID_OPERATING_HOURS)
    const editRes = await request(app)
      .patch(`/api/admin/facilities/${turf!.id}`)
      .set('Cookie', adminCookie)
      .send({ name: 'Kannur Police Floodlit Turf (Verified PG Midnight)' });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.facility.operating_end).toBe('24:00');

    // 2. Public & Admin slot listing return all 18 slots with final 23:00-24:00 at Floodlight Prime rate
    const publicSlotsRes = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${targetDate}`
    );
    expect(publicSlotsRes.status).toBe(200);
    expect(publicSlotsRes.body.data.facility.operating_end).toBe('24:00');
    expect(publicSlotsRes.body.data.slots).toHaveLength(18);
    expect(publicSlotsRes.body.data.slots[17]).toMatchObject({
      start_time: '23:00',
      end_time: '24:00',
      effective_public_rate: 3000,
      effective_half_court_public_rate: 1500,
    });

    const adminSlotsRes = await request(app)
      .get(`/api/admin/facilities/POLICE_TURF/slots?date=${targetDate}`)
      .set('Cookie', adminCookie);
    expect(adminSlotsRes.status).toBe(200);
    expect(adminSlotsRes.body.data.slots).toHaveLength(18);
    expect(adminSlotsRes.body.data.slots[17].end_time).toBe('24:00');

    // 3. Citizen reserves 23:00-00:00 (explicit '00:00' end_time) -> succeeds with 1-hour Floodlight Prime pricing
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '23:00',
        end_time: '00:00',
        court_partition: 'HALF_A',
      });
    expect(reserveRes.status).toBe(201);
    expect(reserveRes.body.data.booking.end_time_formatted).toBe('24:00');
    expect(reserveRes.body.data.booking.duration_hours).toBe(1);
    expect(reserveRes.body.data.booking.pricing_breakdown.base_fee).toBe('1500.00');

    // Simulate PostgreSQL storing booking.end_time as 1970-01-01T00:00:00.000Z
    await activeDb.slotBooking.update({
      where: { id: reserveRes.body.data.booking.id },
      data: { end_time: pgMidnight },
    });

    // 4. Another user attempting overlapping HALF_A 23:00-00:00 MUST get 409 SLOT_ALREADY_BOOKED
    const conflictRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '23:00',
        end_time: '00:00',
        court_partition: 'HALF_A',
      });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.errorCode).toBe('SLOT_ALREADY_BOOKED');

    // 5. Officer authority block on 23:00-00:00 HALF_B succeeds cleanly
    const blockRes = await request(app)
      .post('/api/admin/slots/block')
      .set('Cookie', adminCookie)
      .send({
        facility_code: 'POLICE_TURF',
        block_date: targetDate,
        start_time: '23:00',
        end_time: '00:00',
        court_partition: 'HALF_B',
        internal_reason: 'Late night floodlight inspection',
      });
    expect(blockRes.status).toBe(201);
    expect(blockRes.body.data.authority_block.end_time_formatted).toBe('24:00');
  });

  it('runs prisma/seed.ts cleanly and idempotently twice while respecting PostgreSQL CHECK constraints, triggers, and $queryRawUnsafe setval calls', async () => {
    const baseDb = createInMemoryPrisma();
    // Clear pre-seeded data to simulate a brand-new empty PostgreSQL database
    const rawFacilities = await baseDb.facility.findMany();
    expect(rawFacilities.length).toBeGreaterThan(0);

    // Build a fresh empty PostgreSQL-enforcing mock client
    const facilities = new Map<string, any>();
    const tariffs = new Map<string, any>();
    const facilitySlots = new Map<string, any>();
    const weeklyBlocks = new Map<string, any>();
    const users = new Map<string, any>();
    const memberships = new Map<string, any>();
    const payments = new Map<string, any>();
    const auditLogs: any[] = [];
    const executeRawCalls: string[] = [];
    const queryRawCalls: string[] = [];
    let idSeq = 1;
    const nextUuid = () => `00000000-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`;

    const toPgTime = (d: Date): string =>
      `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;

    const assertPgMidnightCheck = (start: Date, end: Date, constraintName: string) => {
      const s = toPgTime(start);
      const e = toPgTime(end);
      const passes = e > s || (e === '00:00:00' && s > '00:00:00');
      if (!passes) {
        throw new Error(`PostgreSQL CHECK constraint violated: ${constraintName} (${s} -> ${e})`);
      }
    };

    const pgMockClient: any = {
      facility: {
        upsert: async ({ where, update, create }: any) => {
          const existing = Array.from(facilities.values()).find((f) => f.code === where.code);
          const payload = existing ? { ...existing, ...update } : { id: nextUuid(), ...create };
          assertPgMidnightCheck(
            payload.operating_start,
            payload.operating_end,
            'chk_facilities_operating_hours'
          );
          // Simulate PostgreSQL TIME(0) discarding date component (1970-01-01)
          const stored = {
            ...payload,
            operating_start: parseTimeToDate(toPgTime(payload.operating_start).slice(0, 5)),
            operating_end: new Date(`1970-01-01T${toPgTime(payload.operating_end)}.000Z`),
          };
          facilities.set(stored.id, stored);
          return stored;
        },
      },
      tariff: {
        upsert: async ({ where, update, create }: any) => {
          const key = where.uq_tariff_facility_category_type;
          const mapKey = `${key.facility_id}|${key.user_category}|${key.booking_type}`;
          const existing = tariffs.get(mapKey);
          const stored = existing ? { ...existing, ...update } : { id: nextUuid(), ...create };
          if (Number(stored.base_price) < 0) throw new Error('chk_tariffs_base_price');
          if (Number(stored.gst_percent) < 0 || Number(stored.gst_percent) > 100) {
            throw new Error('chk_tariffs_gst_percent');
          }
          tariffs.set(mapKey, stored);
          return stored;
        },
      },
      facilitySlot: {
        findMany: async ({ where }: any) =>
          Array.from(facilitySlots.values()).filter(
            (s) => s.facility_id === where.facility_id && s.slot_date === where.slot_date
          ),
        delete: async ({ where }: any) => {
          facilitySlots.delete(where.id);
        },
        update: async ({ where, data }: any) => {
          const existing = facilitySlots.get(where.id);
          const next = { ...existing, ...data };
          assertPgMidnightCheck(next.start_time, next.end_time, 'chk_facility_slots_time_range');
          const stored = {
            ...next,
            end_time: new Date(`1970-01-01T${toPgTime(next.end_time)}.000Z`),
          };
          facilitySlots.set(where.id, stored);
          return stored;
        },
        create: async ({ data }: any) => {
          assertPgMidnightCheck(data.start_time, data.end_time, 'chk_facility_slots_time_range');
          const stored = {
            id: nextUuid(),
            ...data,
            end_time: new Date(`1970-01-01T${toPgTime(data.end_time)}.000Z`),
          };
          facilitySlots.set(stored.id, stored);
          return stored;
        },
      },
      facilityWeeklyBlock: {
        findMany: async ({ where }: any) =>
          Array.from(weeklyBlocks.values()).filter(
            (b) => b.facility_id === where.facility_id && b.day_of_week === where.day_of_week
          ),
        update: async ({ where, data }: any) => {
          const existing = weeklyBlocks.get(where.id);
          const stored = { ...existing, ...data };
          assertPgMidnightCheck(
            stored.start_time,
            stored.end_time,
            'chk_facility_weekly_blocks_time_range'
          );
          weeklyBlocks.set(where.id, stored);
          return stored;
        },
        create: async ({ data }: any) => {
          assertPgMidnightCheck(
            data.start_time,
            data.end_time,
            'chk_facility_weekly_blocks_time_range'
          );
          const stored = { id: nextUuid(), ...data };
          weeklyBlocks.set(stored.id, stored);
          return stored;
        },
      },
      user: {
        upsert: async ({ where, update, create }: any) => {
          const existing = Array.from(users.values()).find((u) => u.username === where.username);
          if (existing) {
            // Enforce trg_users_lock_admin_receipt_no
            if (
              update.admin_receipt_no !== undefined &&
              update.admin_receipt_no !== existing.admin_receipt_no
            ) {
              throw new Error('SECURITY VIOLATION: users.admin_receipt_no is permanently locked');
            }
            const stored = { ...existing, ...update };
            users.set(stored.id, stored);
            return stored;
          }
          // Enforce unique email & admin_receipt_no
          for (const u of users.values()) {
            if (create.email && u.email === create.email) throw new Error('users_email_key');
            if (u.admin_receipt_no === create.admin_receipt_no) {
              throw new Error('users_admin_receipt_no_key');
            }
          }
          const stored = { id: nextUuid(), ...create };
          users.set(stored.id, stored);
          return stored;
        },
      },
      membership: {
        upsert: async ({ where, update, create }: any) => {
          const existing = Array.from(memberships.values()).find(
            (m) => m.pass_code === where.pass_code
          );
          const stored = existing ? { ...existing, ...update } : { id: nextUuid(), ...create };
          if (stored.duration_months < 1 || stored.duration_months > 6) {
            throw new Error('chk_memberships_duration_months');
          }
          if (stored.start_date && stored.end_date && stored.end_date < stored.start_date) {
            throw new Error('chk_memberships_dates');
          }
          memberships.set(stored.id, stored);
          return stored;
        },
      },
      payment: {
        findFirst: async ({ where }: any) =>
          Array.from(payments.values()).find(
            (p) =>
              p.reference_type === where.reference_type && p.reference_id === where.reference_id
          ) ?? null,
        upsert: async ({ where, update, create }: any) => {
          const existing = Array.from(payments.values()).find(
            (p) => p.receipt_no === where.receipt_no
          );
          const stored = existing ? { ...existing, ...update } : { id: nextUuid(), ...create };
          const expectedTotal =
            Number(stored.base_amount) +
            Number(stored.gst_amount) +
            Number(stored.security_deposit ?? 0);
          if (Math.abs(Number(stored.total_amount) - expectedTotal) > 0.001) {
            throw new Error('chk_payments_amounts');
          }
          payments.set(stored.id, stored);
          return stored;
        },
      },
      auditLog: {
        findFirst: async ({ where }: any) =>
          auditLogs.find((a) => a.action_category === where.action_category) ?? null,
        create: async ({ data }: any) => {
          const stored = { id: nextUuid(), ...data };
          auditLogs.push(stored);
          return stored;
        },
        update: async () => {
          throw new Error('SECURITY VIOLATION: audit_logs is append-only');
        },
        delete: async () => {
          throw new Error('SECURITY VIOLATION: audit_logs is append-only');
        },
      },
      $executeRawUnsafe: async (sql: string) => {
        // Prisma 5 forbids SELECT queries in $executeRawUnsafe; enforce that strictly!
        if (/^\s*SELECT\b/i.test(sql)) {
          throw new Error('$executeRawUnsafe must not be used for SELECT queries (use $queryRawUnsafe)');
        }
        executeRawCalls.push(sql);
        return 0;
      },
      $queryRawUnsafe: async (sql: string) => {
        queryRawCalls.push(sql);
        return [{ setval: 1 }];
      },
    };

    // First seed on fresh DB
    await runSeed(pgMockClient);
    expect(facilities.size).toBe(4);
    expect(tariffs.size).toBe(20);
    expect(facilitySlots.size).toBe(43); // 2 + 16 + 18 + 7
    expect(weeklyBlocks.size).toBe(1);
    expect(users.size).toBe(4);
    expect(memberships.size).toBe(2);
    expect(payments.size).toBe(2);
    expect(auditLogs.length).toBe(1);
    expect(executeRawCalls.length).toBe(1); // CREATE SEQUENCE IF NOT EXISTS
    expect(queryRawCalls.length).toBe(4); // user_admin_receipt_seq, membership_pass_seq, fySeqName, gst_receipt_seq

    // Second seed (idempotency check)
    await runSeed(pgMockClient);
    expect(facilities.size).toBe(4);
    expect(tariffs.size).toBe(20);
    expect(facilitySlots.size).toBe(43);
    expect(weeklyBlocks.size).toBe(1);
    expect(users.size).toBe(4);
    expect(memberships.size).toBe(2);
    expect(payments.size).toBe(2);
    expect(auditLogs.length).toBe(1); // No duplicate SYSTEM_SEED rows
  }, 30000);

  it('renders BOOKING & RECEIPT ID strip exactly once in BookingReceiptDrawer and BookingReceiptCard without admin_receipt_no', () => {
    const drawerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend/src/components/bookings/BookingReceiptDrawer.tsx'),
      'utf8'
    );
    const cardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend/src/components/bookings/BookingReceiptCard.tsx'),
      'utf8'
    );

    const drawerMatches = drawerSrc.match(/t\('Booking & Receipt ID'/g) ?? [];
    const cardMatches = cardSrc.match(/t\('Booking & Receipt ID'/g) ?? [];
    expect(drawerMatches).toHaveLength(1);
    expect(cardMatches).toHaveLength(1);

    // Ensure zero admin_receipt_no property access or leakage in public receipt UI
    expect(drawerSrc).not.toMatch(/receipt\.admin_receipt_no|adminReceiptNo/);
    expect(cardSrc).not.toMatch(/receipt\.admin_receipt_no|adminReceiptNo/);
  });
});
