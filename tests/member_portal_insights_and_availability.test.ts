import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { formatDateOnly } from '../src/utils/time';
import {
  computeHomeMonthlyActivity,
  computeMemberActivityInsights,
  computeTrackMembershipProgress,
} from '../frontend/src/utils/memberActivity';
import {
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '../frontend/src/utils/userAccess';
import {
  buildBookingIcsContent,
  buildCalendarFilename,
  DEFAULT_SPORTS_COMPLEX_LOCATION,
} from '../frontend/src/utils/calendarExport';
import type { ApiMembership, ApiSlotBooking } from '../frontend/src/api/client';

let activeDb = createInMemoryPrisma();

vi.mock('../src/config/database', () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (activeDb as any)[prop];
      },
    }
  ),
}));

import app from '../src/app';

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({
    username,
    password,
  });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'];
}

function getFutureDate(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return formatDateOnly(d);
}

describe('GET /api/facilities/:code/availability-summary', () => {
  const startDate = getFutureDate(5);
  const day2Date = getFutureDate(6);
  const day3Date = getFutureDate(7);
  const day4Date = getFutureDate(8);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('returns accurate OPEN, FILLING_FAST, FULL, and UNAVAILABLE statuses across booked slots, Admin-blocked slots, and Maintenance/Closed venues', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // Create a compact 4-slot custom venue (06:00 - 10:00, 60m slots) so every status transition is exact & clean
    const createRes = await request(app)
      .post('/api/admin/facilities')
      .set('Cookie', adminCookie)
      .send({
        name: 'Kannur Police Mini Tennis Court',
        code: 'MINI_TENNIS',
        category: 'Outdoor Court',
        court_count: 1,
        court_unit_label: 'Court',
        max_capacity_per_slot: 1,
        operating_start: '06:00',
        operating_end: '10:00',
        slot_duration_mins: 60,
        daily_user_hour_cap: 4,
        booking_mode: 'HOURLY_SLOTS',
        public_rate: 500,
        govt_rate: 300,
        description: '4-slot morning outdoor court for availability summary testing.',
      });
    expect(createRes.status).toBe(201);
    const customFacility = createRes.body.data.facility;
    expect(customFacility.slots).toHaveLength(4);

    // Register a member to book slots
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'avail_tester',
      password: 'AvailPass@2026!',
      full_name: 'Aravind K.',
      role: 'PUBLIC',
    });
    expect(regRes.status).toBe(201);
    const memberCookie = regRes.headers['set-cookie'];

    // Day 1 (startDate): 0 booked -> 4/4 open -> OPEN
    // Day 2 (day2Date): 3 booked -> 1/4 open (25% <= 40%) -> FILLING_FAST
    for (const startTime of ['06:00', '07:00', '08:00']) {
      await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'MINI_TENNIS',
          booking_date: day2Date,
          start_time: startTime,
        })
        .expect(201);
    }

    // Day 3 (day3Date): all 4 booked -> 0/4 open -> FULL
    for (const startTime of ['06:00', '07:00', '08:00', '09:00']) {
      await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'MINI_TENNIS',
          booking_date: day3Date,
          start_time: startTime,
        })
        .expect(201);
    }

    // Day 4 (day4Date): all 4 slots Admin-blocked -> 0/4 open, all blocked -> UNAVAILABLE
    for (const slot of customFacility.slots) {
      await request(app)
        .patch(`/api/admin/facilities/${customFacility.id}/slots/${slot.id}/block`)
        .set('Cookie', adminCookie)
        .send({
          blocked: true,
          date: day4Date,
          block_status: 'BLOCKED_MAINTENANCE',
          reason: 'Synthetic court resurfacing',
        })
        .expect(200);
    }

    // Public (unauthenticated) call to GET /api/facilities/:code/availability-summary
    const summaryRes = await request(app).get(
      `/api/facilities/MINI_TENNIS/availability-summary?start_date=${startDate}&days=7`
    );

    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.success).toBe(true);
    expect(summaryRes.body.data.days).toBe(7);
    expect(summaryRes.body.data.start_date).toBe(startDate);
    expect(summaryRes.body.data.summary).toHaveLength(7);

    // Ensure confidential internal_reason is never leaked in public summary
    expect(JSON.stringify(summaryRes.body)).not.toContain('Synthetic court resurfacing');

    const [d1, d2, d3, d4, d5] = summaryRes.body.data.summary;
    expect(d1).toEqual({ date: startDate, open_slots: 4, total_slots: 4, status: 'OPEN' });
    expect(d2).toEqual({ date: day2Date, open_slots: 1, total_slots: 4, status: 'FILLING_FAST' });
    expect(d3).toEqual({ date: day3Date, open_slots: 0, total_slots: 4, status: 'FULL' });
    expect(d4).toEqual({ date: day4Date, open_slots: 0, total_slots: 4, status: 'UNAVAILABLE' });
    expect(d5.status).toBe('OPEN');
    expect(d5.open_slots).toBe(4);

    // Toggle venue to MAINTENANCE -> every day must report 0 open_slots and UNAVAILABLE
    await request(app)
      .patch(`/api/admin/facilities/${customFacility.id}/status`)
      .set('Cookie', adminCookie)
      .send({ operational_status: 'MAINTENANCE', reason: 'Floodlight maintenance' })
      .expect(200);

    const maintRes = await request(app).get(
      `/api/facilities/MINI_TENNIS/availability-summary?start_date=${startDate}&days=3`
    );
    expect(maintRes.status).toBe(200);
    expect(maintRes.body.data.facility.operational_status).toBe('MAINTENANCE');
    expect(maintRes.body.data.summary).toHaveLength(3);
    expect(
      maintRes.body.data.summary.every(
        (d: any) => d.open_slots === 0 && d.total_slots === 4 && d.status === 'UNAVAILABLE'
      )
    ).toBe(true);

    // Toggle venue to CLOSED -> every day must report 0 open_slots and UNAVAILABLE
    await request(app)
      .patch(`/api/admin/facilities/${customFacility.id}/status`)
      .set('Cookie', adminCookie)
      .send({ operational_status: 'CLOSED', reason: 'Public holiday closure' })
      .expect(200);

    const closedRes = await request(app).get(
      `/api/facilities/MINI_TENNIS/availability-summary?start_date=${startDate}&days=3`
    );
    expect(closedRes.status).toBe(200);
    expect(closedRes.body.data.facility.operational_status).toBe('CLOSED');
    expect(
      closedRes.body.data.summary.every(
        (d: any) => d.open_slots === 0 && d.total_slots === 4 && d.status === 'UNAVAILABLE'
      )
    ).toBe(true);
  });

  it('defaults to 7 days, allows max 14 days, and rejects invalid days, invalid dates, and unknown facilities', async () => {
    // Default days = 7
    const defaultRes = await request(app).get(
      `/api/facilities/POLICE_TURF/availability-summary?start_date=${startDate}`
    );
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body.data.days).toBe(7);
    expect(defaultRes.body.data.summary).toHaveLength(7);

    // Max 14 days succeeds
    const maxRes = await request(app).get(
      `/api/facilities/POLICE_TURF/availability-summary?start_date=${startDate}&days=14`
    );
    expect(maxRes.status).toBe(200);
    expect(maxRes.body.data.days).toBe(14);
    expect(maxRes.body.data.summary).toHaveLength(14);

    // Rejects days > 14, days = 0, negative days, float days, non-numeric days
    for (const badDays of ['0', '-2', '15', '30', '3.5', 'abc', '']) {
      const res = await request(app).get(
        `/api/facilities/POLICE_TURF/availability-summary?start_date=${startDate}&days=${badDays}`
      );
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('VALIDATION_ERROR');
    }

    // Rejects invalid date format and impossible calendar dates
    for (const badDate of ['2026-02-30', '2026-13-01', '22-11-2026', 'not-a-date']) {
      const res = await request(app).get(
        `/api/facilities/POLICE_TURF/availability-summary?start_date=${badDate}&days=7`
      );
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('VALIDATION_ERROR');
    }

    // Unknown facility returns 404
    const notFoundRes = await request(app).get(
      `/api/facilities/NON_EXISTENT_VENUE/availability-summary?start_date=${startDate}&days=7`
    );
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body.errorCode).toBe('FACILITY_NOT_FOUND');
  });
});

function makeMockBooking(overrides: Partial<ApiSlotBooking>): ApiSlotBooking {
  return {
    ...overrides,
    id: overrides.id ?? 'bk-1',
    booking_code: overrides.booking_code ?? 'KCP-SLT-2026-1001',
    user_id: overrides.user_id ?? 'u-1',
    facility_id: overrides.facility_id ?? 'fac-turf',
    booking_date: overrides.booking_date ?? '2026-11-22T00:00:00.000Z',
    start_time: overrides.start_time ?? '1970-01-01T18:00:00.000Z',
    end_time: overrides.end_time ?? '1970-01-01T19:00:00.000Z',
    court_partition: overrides.court_partition ?? 'FULL',
    total_amount: overrides.total_amount ?? '1062.00',
    status: overrides.status ?? 'CONFIRMED',
    created_at: overrides.created_at ?? '2026-11-20T10:00:00.000Z',
    booking_date_formatted: overrides.booking_date_formatted ?? '2026-11-22',
    start_time_formatted: overrides.start_time_formatted ?? '18:00',
    end_time_formatted: overrides.end_time_formatted ?? '19:00',
    pricing_breakdown: overrides.pricing_breakdown,
    facility: overrides.facility ?? {
      id: 'fac-turf',
      code: 'POLICE_TURF',
      name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
    },
  };
}

describe('Member Activity Aggregation & Track Membership Progress Helpers', () => {
  // Reference time: 22 Nov 2026, 15:00 IST
  const refDate = new Date('2026-11-22T15:00:00+05:30');

  it('aggregates 6-month buckets, venue mix percentages (core + custom venues), and Govt/Police concession savings accurately', () => {
    const bookings: ApiSlotBooking[] = [
      // June 2026 (oldest bucket) - 2 hours Police Turf (confirmed, past)
      makeMockBooking({
        id: 'b1',
        booking_date_formatted: '2026-06-14',
        start_time_formatted: '06:00',
        end_time_formatted: '08:00',
        pricing_breakdown: {
          base_fee: '2800.00',
          concession_discount: '1000.00',
          concession_percent: 35.7,
          taxable_subtotal: '1800.00',
          gst_rate: 18,
          gst_amount: '324.00',
          final_total_paid: '2124.00',
        },
        facility: { id: 'f1', code: 'POLICE_TURF', name: 'Police Turf' },
      }),
      // September 2026 - 1 hour Badminton (confirmed, past)
      makeMockBooking({
        id: 'b2',
        booking_date_formatted: '2026-09-10',
        start_time_formatted: '17:00',
        end_time_formatted: '18:00',
        pricing_breakdown: {
          base_fee: '400.00',
          concession_discount: '150.00',
          concession_percent: 37.5,
          taxable_subtotal: '250.00',
          gst_rate: 18,
          gst_amount: '45.00',
          final_total_paid: '295.00',
        },
        facility: { id: 'f2', code: 'BADMINTON_COURT', name: 'Badminton Court' },
      }),
      // November 2026 - 1 hour Police Turf (confirmed, upcoming today at 18:00 IST)
      makeMockBooking({
        id: 'b3',
        booking_date_formatted: '2026-11-22',
        start_time_formatted: '18:00',
        end_time_formatted: '19:00',
        pricing_breakdown: {
          base_fee: '1400.00',
          concession_discount: '500.00',
          concession_percent: 35.7,
          taxable_subtotal: '900.00',
          gst_rate: 18,
          gst_amount: '162.00',
          final_total_paid: '1062.00',
        },
        facility: { id: 'f1', code: 'POLICE_TURF', name: 'Police Turf' },
      }),
      // November 2026 - 1 hour custom Admin-created venue (confirmed, upcoming tomorrow)
      makeMockBooking({
        id: 'b4',
        booking_date_formatted: '2026-11-23',
        start_time_formatted: '07:00',
        end_time_formatted: '08:00',
        pricing_breakdown: {
          base_fee: '600.00',
          concession_discount: '200.00',
          concession_percent: 33.3,
          taxable_subtotal: '400.00',
          gst_rate: 18,
          gst_amount: '72.00',
          final_total_paid: '472.00',
        },
        facility: {
          id: 'f9',
          code: 'BASKETBALL_ARENA',
          name: 'Kannur Police Floodlit Basketball Arena',
        },
      }),
      // Cancelled booking must be excluded from all metrics
      makeMockBooking({
        id: 'b5',
        status: 'CANCELLED',
        booking_date_formatted: '2026-11-24',
        start_time_formatted: '09:00',
        end_time_formatted: '11:00',
        pricing_breakdown: {
          base_fee: '2000.00',
          concession_discount: '800.00',
          concession_percent: 40,
          taxable_subtotal: '1200.00',
          gst_rate: 18,
          gst_amount: '216.00',
          final_total_paid: '1416.00',
        },
        facility: { id: 'f3', code: 'FOOTBALL_GROUND', name: 'Football Ground' },
      }),
      // Pending future booking counts toward upcoming active, not confirmed hours/concession
      makeMockBooking({
        id: 'b6',
        status: 'PENDING_PAYMENT',
        booking_date_formatted: '2026-11-25',
        start_time_formatted: '08:00',
        end_time_formatted: '09:00',
        pricing_breakdown: {
          base_fee: '400.00',
          concession_discount: '150.00',
          concession_percent: 37.5,
          taxable_subtotal: '250.00',
          gst_rate: 18,
          gst_amount: '45.00',
          final_total_paid: '295.00',
        },
        facility: { id: 'f2', code: 'BADMINTON_COURT', name: 'Badminton Court' },
      }),
    ];

    const memberships: ApiMembership[] = [
      {
        id: 'm1',
        pass_code: 'KCP-GOV-2026-1234',
        user_id: 'u-1',
        facility_id: 'fac-track',
        duration_months: 3,
        session_window: 'MORNING',
        start_date: '2026-11-01T00:00:00.000Z',
        end_date: '2027-01-30T00:00:00.000Z',
        status: 'ACTIVE',
        govt_service_proof_url: null,
        reviewed_by_officer_id: null,
        officer_remarks: null,
        created_at: '2026-11-01T00:00:00.000Z',
        updated_at: '2026-11-01T00:00:00.000Z',
        pricing_breakdown: {
          base_fee: '1500.00',
          concession_discount: '750.00',
          concession_percent: 50,
          taxable_subtotal: '750.00',
          gst_rate: 18,
          gst_amount: '135.00',
          final_total_paid: '885.00',
        },
      },
    ];

    const result = computeMemberActivityInsights({
      bookings,
      memberships,
      userRole: 'GOVT_PERSONNEL',
      referenceDate: refDate,
    });

    expect(result.hasActivity).toBe(true);
    expect(result.isGovtAccount).toBe(true);
    expect(result.totalConfirmedBookings).toBe(4);
    expect(result.pendingPaymentBookingsCount).toBe(1);
    expect(result.totalHoursBooked).toBe(5); // 2 + 1 + 1 + 1
    expect(result.completedSessions).toBe(2); // June + Sep
    expect(result.upcomingActiveBookings).toBe(3); // b3 (18:00 today) + b4 (tomorrow) + b6 (pending)
    // Concession saved = 1000 + 150 + 500 + 200 (bookings) + 750 (active membership) = 2600
    expect(result.concessionSavedInr).toBe(2600);

    // 6-Month buckets: Jun, Jul, Aug, Sep, Oct, Nov 2026
    expect(result.monthlyActivity).toHaveLength(6);
    expect(result.monthlyActivity.map((m) => m.monthKey)).toEqual([
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(result.monthlyActivity[0]).toMatchObject({
      shortLabel: 'Jun',
      fullLabel: 'June 2026',
      bookingsCount: 1,
      hoursBooked: 2,
    });
    expect(result.monthlyActivity[3]).toMatchObject({
      shortLabel: 'Sep',
      bookingsCount: 1,
      hoursBooked: 1,
    });
    expect(result.monthlyActivity[5]).toMatchObject({
      shortLabel: 'Nov',
      fullLabel: 'November 2026',
      bookingsCount: 2,
      hoursBooked: 2,
    });
    expect(result.maxMonthlyBookings).toBe(2);
    expect(result.maxMonthlyHours).toBe(2);

    // Venue Mix percentages: Police Turf 2/4 (50%), Badminton 1/4 (25%), Custom Basketball 1/4 (25%)
    expect(result.venueMix).toHaveLength(3);
    expect(result.venueMix[0]).toMatchObject({
      facilityCode: 'POLICE_TURF',
      shortLabel: 'Police Turf',
      bookingsCount: 2,
      hoursBooked: 3,
      percentage: 50,
    });
    const customVenue = result.venueMix.find((v) => v.facilityCode === 'BASKETBALL_ARENA');
    expect(customVenue).toBeDefined();
    expect(customVenue?.shortLabel).toBe('Floodlit Basketball Arena');
    expect(customVenue?.percentage).toBe(25);
    expect(customVenue?.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it('handles new PUBLIC user empty state and computes Track Membership days remaining cleanly', () => {
    const emptyInsights = computeMemberActivityInsights({
      bookings: [],
      memberships: [],
      userRole: 'PUBLIC',
      referenceDate: refDate,
    });

    expect(emptyInsights.hasActivity).toBe(false);
    expect(emptyInsights.isGovtAccount).toBe(false);
    expect(emptyInsights.totalHoursBooked).toBe(0);
    expect(emptyInsights.upcomingActiveBookings).toBe(0);
    expect(emptyInsights.completedSessions).toBe(0);
    expect(emptyInsights.monthlyActivity).toHaveLength(6);
    expect(emptyInsights.venueMix).toEqual([]);

    const progress = computeTrackMembershipProgress(
      {
        id: 'm-track',
        pass_code: 'KCP-PUB-2026-5050',
        user_id: 'u-pub',
        facility_id: 'fac-track',
        duration_months: 1,
        session_window: 'MORNING',
        start_date: '2026-11-14T00:00:00.000Z',
        end_date: '2026-12-14T00:00:00.000Z',
        status: 'ACTIVE',
        govt_service_proof_url: null,
        reviewed_by_officer_id: null,
        officer_remarks: null,
        created_at: '2026-11-14T00:00:00.000Z',
        updated_at: '2026-11-14T00:00:00.000Z',
      },
      refDate
    );

    expect(progress.totalDays).toBe(30);
    expect(progress.daysRemaining).toBe(22);
    expect(progress.daysElapsed).toBe(8);
    expect(progress.percentRemaining).toBe(73);
    expect(progress.sessionLabel).toBe('Morning Session');
    expect(progress.expiryDateLabel).toBe('14 Dec 2026');
    expect(progress.isExpiringSoon).toBe(false);
  });

  it('separates TRACK_CHECKIN visits into Synthetic Track while keeping Football Ground bookings under Football Ground', () => {
    const mixedBookings: ApiSlotBooking[] = [
      // TRACK_CHECKIN stored on FOOTBALL_GROUND facility record (morning track visit)
      makeMockBooking({
        id: 'trk-1',
        booking_code: 'KCP-SLT-2026-9001',
        booking_date_formatted: '2026-11-20',
        start_time_formatted: '05:30',
        end_time_formatted: '09:00',
        activity_mode: 'TRACK_CHECKIN',
        total_amount: '0.00',
        facility: {
          id: 'fac-football',
          code: 'FOOTBALL_GROUND',
          name: 'Kannur Police Parade & Natural Turf Football Ground',
        },
      }),
      // TRACK_CHECKIN evening visit
      makeMockBooking({
        id: 'trk-2',
        booking_code: 'KCP-SLT-2026-9002',
        booking_date_formatted: '2026-11-21',
        start_time_formatted: '18:00',
        end_time_formatted: '21:00',
        activity_mode: 'TRACK_CHECKIN',
        total_amount: '0.00',
        facility: {
          id: 'fac-football',
          code: 'FOOTBALL_GROUND',
          name: 'Kannur Police Parade & Natural Turf Football Ground',
        },
      }),
      // Regular hourly Football Ground booking
      makeMockBooking({
        id: 'fb-1',
        booking_code: 'KCP-SLT-2026-9003',
        booking_date_formatted: '2026-11-21',
        start_time_formatted: '16:00',
        end_time_formatted: '18:00',
        activity_mode: 'REGULAR',
        total_amount: '5900.00',
        facility: {
          id: 'fac-football',
          code: 'FOOTBALL_GROUND',
          name: 'Kannur Police Parade & Natural Turf Football Ground',
        },
      }),
      // Athletic Meet full-day booking stays under Football Ground
      makeMockBooking({
        id: 'fb-2',
        booking_code: 'KCP-SLT-2026-9004',
        booking_date_formatted: '2026-11-24',
        start_time_formatted: '09:00',
        end_time_formatted: '18:00',
        activity_mode: 'ATHLETIC_MEET',
        total_amount: '22700.00',
        facility: {
          id: 'fac-football',
          code: 'FOOTBALL_GROUND',
          name: 'Kannur Police Parade & Natural Turf Football Ground',
        },
      }),
    ];

    const insights = computeMemberActivityInsights({
      bookings: mixedBookings,
      memberships: [],
      userRole: 'PUBLIC',
      referenceDate: refDate,
    });

    expect(insights.totalConfirmedBookings).toBe(4);
    expect(insights.venueMix).toHaveLength(2);

    const trackBucket = insights.venueMix.find((v) => v.facilityCode === 'SYNTHETIC_TRACK');
    const footballBucket = insights.venueMix.find((v) => v.facilityCode === 'FOOTBALL_GROUND');

    expect(trackBucket).toBeDefined();
    expect(footballBucket).toBeDefined();

    expect(trackBucket).toMatchObject({
      facilityCode: 'SYNTHETIC_TRACK',
      facilityName: 'Kannur City Police 8-Lane Synthetic Athletic Track',
      shortLabel: 'Synthetic Track',
      bookingsCount: 2,
      hoursBooked: 6.5, // 3.5h morning + 3h evening
      percentage: 50,
    });

    expect(footballBucket).toMatchObject({
      facilityCode: 'FOOTBALL_GROUND',
      shortLabel: 'Football Ground',
      bookingsCount: 2,
      hoursBooked: 11, // 2h regular + 9h athletic meet
      percentage: 50,
    });

    // Ensure distinct colors in Venue Mix strip
    expect(trackBucket?.color).not.toBe(footballBucket?.color);
  });

  it('computes THIS MONTH Home activity accurately: CONFIRMED-only, IST month boundaries, decimal multi-hour sums, and future IST Coming up', () => {
    // Current time: 12 Dec 2026, 15:00 IST (morning 06:00-07:00 today is past; 18:00-19:30 today is upcoming)
    const decRef = new Date('2026-12-12T15:00:00+05:30');

    const testBookings: ApiSlotBooking[] = [
      // 1. Current month, PAST earlier today (06:00-08:00 = 2h) -> counts in Bookings & Hours booked, NOT Coming up
      makeMockBooking({
        id: 'cur-past-today',
        booking_code: 'KCP-SLT-2026-1001',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-12-12',
        start_time_formatted: '06:00',
        end_time_formatted: '08:00',
      }),
      // 2. Current month, UPCOMING later today (18:00-19:30 = 1.5h) -> counts in Bookings, Hours booked, AND Coming up
      makeMockBooking({
        id: 'cur-upcoming-today',
        booking_code: 'KCP-SLT-2026-1002',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-12-12',
        start_time_formatted: '18:00',
        end_time_formatted: '19:30',
      }),
      // 3. Current month, UPCOMING later in month (06:00-06:30 = 0.5h) -> verifies sub-hour slots & clean decimal (2 + 1.5 + 0.5 = 4)
      makeMockBooking({
        id: 'cur-upcoming-half',
        booking_code: 'KCP-SLT-2026-1003',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-12-20',
        start_time_formatted: '06:00',
        end_time_formatted: '06:30',
      }),
      // 4. Current month, IN PROGRESS at 15:00 IST (14:30-15:45 = 1.25h) -> end 15:45 > 15:00, counts in Bookings, Hours (+1.25 = 5.25), & Coming up
      makeMockBooking({
        id: 'cur-live-now',
        booking_code: 'KCP-SLT-2026-1004',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-12-12',
        start_time_formatted: '14:30',
        end_time_formatted: '15:45',
      }),
      // 5. NEXT month CONFIRMED (Jan 2027, 3h) -> counts in Coming up, MUST NOT inflate THIS MONTH Bookings or Hours
      makeMockBooking({
        id: 'next-month-confirmed',
        booking_code: 'KCP-SLT-2027-2001',
        status: 'CONFIRMED',
        booking_date_formatted: '2027-01-05',
        start_time_formatted: '07:00',
        end_time_formatted: '10:00',
      }),
      // 6. PREVIOUS month CONFIRMED -> excluded from both THIS MONTH & Coming up
      makeMockBooking({
        id: 'prev-month-confirmed',
        booking_code: 'KCP-SLT-2026-0901',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-11-28',
        start_time_formatted: '08:00',
        end_time_formatted: '10:00',
      }),
      // 7. Non-confirmed statuses (PENDING_PAYMENT, CANCELLED, REFUNDED, HOLD_EXPIRED) -> all completely excluded
      makeMockBooking({
        id: 'ignored-pending',
        status: 'PENDING_PAYMENT',
        booking_date_formatted: '2026-12-18',
        start_time_formatted: '09:00',
        end_time_formatted: '11:00',
      }),
      makeMockBooking({
        id: 'ignored-cancelled',
        status: 'CANCELLED',
        booking_date_formatted: '2026-12-19',
        start_time_formatted: '09:00',
        end_time_formatted: '11:00',
      }),
      makeMockBooking({
        id: 'ignored-refunded',
        status: 'REFUNDED',
        booking_date_formatted: '2026-12-14',
        start_time_formatted: '09:00',
        end_time_formatted: '10:00',
      }),
      makeMockBooking({
        id: 'ignored-hold-expired',
        status: 'HOLD_EXPIRED' as any,
        booking_date_formatted: '2026-12-21',
        start_time_formatted: '10:00',
        end_time_formatted: '12:00',
      }),
    ];

    const summary = computeHomeMonthlyActivity({
      bookings: testBookings,
      referenceDate: decRef,
    });

    expect(summary.monthKey).toBe('2026-12');
    expect(summary.bookingsCount).toBe(4); // cur-past-today + cur-upcoming-today + cur-upcoming-half + cur-live-now
    expect(summary.hoursBooked).toBe(5.25); // 2 + 1.5 + 0.5 + 1.25 (clean decimal sum, not Math.round)
    expect(summary.comingUpCount).toBe(4); // cur-live-now + cur-upcoming-today + cur-upcoming-half + next-month-confirmed
    expect(summary.upcomingConfirmedBookings.map((b) => b.id)).toEqual([
      'cur-live-now',
      'cur-upcoming-today',
      'cur-upcoming-half',
      'next-month-confirmed',
    ]);
  });

  it('uses IST month boundary instead of UTC on the 1st of a month (00:00–05:29 IST) and preserves clean decimals like 1.5h', () => {
    // 2026-11-30T20:00:00.000Z === 2026-12-01 01:30 AM IST (already December in IST, still Nov in UTC!)
    const istDecFirstAtMidnightUtcPrev = new Date('2026-11-30T20:00:00.000Z');

    const boundaryBookings: ApiSlotBooking[] = [
      // Past November booking (yesterday in IST, today in UTC) -> MUST NOT bleed into Dec IST "THIS MONTH"
      makeMockBooking({
        id: 'nov-30',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-11-30',
        start_time_formatted: '19:00',
        end_time_formatted: '21:00',
      }),
      // Dec 1 06:00-07:30 booking -> 1.5 hours in December (THIS MONTH) & Coming up
      makeMockBooking({
        id: 'dec-01',
        status: 'CONFIRMED',
        booking_date_formatted: '2026-12-01',
        start_time_formatted: '06:00',
        end_time_formatted: '07:30',
      }),
    ];

    const summary = computeHomeMonthlyActivity({
      bookings: boundaryBookings,
      referenceDate: istDecFirstAtMidnightUtcPrev,
    });

    expect(summary.monthKey).toBe('2026-12');
    expect(summary.bookingsCount).toBe(1);
    expect(summary.hoursBooked).toBe(1.5);
    expect(summary.comingUpCount).toBe(1);
    expect(summary.upcomingConfirmedBookings[0].id).toBe('dec-01');
  });

  it('keeps today’s 23:00–00:00 midnight Police Turf booking in Upcoming Active until past midnight IST', () => {
    const midnightTurfBooking = makeMockBooking({
      id: 'turf-midnight',
      booking_code: 'KCP-SLT-2026-8801',
      status: 'CONFIRMED',
      booking_date_formatted: '2026-11-22',
      start_time_formatted: '23:00',
      end_time_formatted: '00:00',
      facility: {
        id: 'fac-turf',
        code: 'POLICE_TURF',
        name: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
      },
    });

    // At 15:00 IST on 22 Nov 2026 -> 23:00–00:00 tonight must be Upcoming Active, not Completed
    const afternoonResult = computeMemberActivityInsights({
      bookings: [midnightTurfBooking],
      memberships: [],
      userRole: 'PUBLIC',
      referenceDate: new Date('2026-11-22T15:00:00+05:30'),
    });
    expect(afternoonResult.upcomingActiveBookings).toBe(1);
    expect(afternoonResult.completedSessions).toBe(0);

    // At 23:30 IST (mid-session) on 22 Nov 2026 -> still Upcoming Active
    const midSessionResult = computeMemberActivityInsights({
      bookings: [midnightTurfBooking],
      memberships: [],
      userRole: 'PUBLIC',
      referenceDate: new Date('2026-11-22T23:30:00+05:30'),
    });
    expect(midSessionResult.upcomingActiveBookings).toBe(1);
    expect(midSessionResult.completedSessions).toBe(0);

    // After midnight at 00:05 IST on 23 Nov 2026 -> transitions to Completed Sessions
    const postMidnightResult = computeMemberActivityInsights({
      bookings: [midnightTurfBooking],
      memberships: [],
      userRole: 'PUBLIC',
      referenceDate: new Date('2026-11-23T00:05:00+05:30'),
    });
    expect(postMidnightResult.upcomingActiveBookings).toBe(0);
    expect(postMidnightResult.completedSessions).toBe(1);
  });

  it('validates isVerifiedGovtUser and isTrackPassEffectivelyActive access helpers strictly', () => {
    expect(isVerifiedGovtUser({ role: 'GOVT_PERSONNEL', govtVerificationStatus: 'APPROVED' })).toBe(true);
    expect(isVerifiedGovtUser({ role: 'GOVT_PERSONNEL', govtVerificationStatus: 'PENDING' })).toBe(false);
    expect(isVerifiedGovtUser({ role: 'GOVT_PERSONNEL', govtVerificationStatus: 'DECLINED' })).toBe(false);
    expect(isVerifiedGovtUser({ role: 'STAFF_ADMIN', govtVerificationStatus: 'APPROVED' })).toBe(false);
    expect(isVerifiedGovtUser({ role: 'PUBLIC' })).toBe(false);

    const baseMembership: ApiMembership = {
      id: 'm-check',
      pass_code: 'KCP-TRK-2026-1',
      user_id: 'u-1',
      facility_id: 'fac-track',
      duration_months: 6,
      session_window: 'MORNING',
      start_date: '2026-06-01T00:00:00.000Z',
      end_date: '2026-12-01T00:00:00.000Z',
      status: 'ACTIVE',
      renewal_status: 'ACTIVE',
      govt_service_proof_url: null,
      reviewed_by_officer_id: null,
      officer_remarks: null,
      created_at: '2026-06-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
    };
    expect(isTrackPassEffectivelyActive(baseMembership)).toBe(true);
    expect(isTrackPassEffectivelyActive({ ...baseMembership, renewal_status: 'RENEWAL_NEEDED' })).toBe(false);
    expect(isTrackPassEffectivelyActive({ ...baseMembership, status: 'EXPIRED' })).toBe(false);
  });
});

describe('RFC 5545 Calendar Export (.ics) Utility', () => {
  it('generates a valid RFC 5545 .ics event with Asia/Kolkata IST VTIMEZONE, venue, partition, ref ID, and location', () => {
    const ics = buildBookingIcsContent({
      bookingReference: 'KCP-SLT-2026-3001',
      venueName: 'Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s)',
      courtModeLabel: 'Half Court A (5s)',
      courtPartition: 'HALF_A',
      bookingDateIso: '2026-11-22',
      startTime: '18:00',
      endTime: '19:00',
      receiptNo: 'RCP-KCP-2026-9901',
      status: 'CONFIRMED',
      dtStamp: new Date('2026-11-22T09:30:00.000Z'),
    });

    // Strict CRLF line endings per RFC 5545
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics).not.toMatch(/(?<!\r)\n/);

    // Verify no line exceeds 75 octets
    const lines = ics.split('\r\n').filter(Boolean);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }

    // Unfold lines per RFC 5545 Section 3.1 to assert semantic properties
    const unfolded = ics.replace(/\r\n[ \t]/g, '');

    expect(unfolded).toContain('BEGIN:VCALENDAR\r\n');
    expect(unfolded).toContain('VERSION:2.0\r\n');
    expect(unfolded).toContain('BEGIN:VTIMEZONE\r\n');
    expect(unfolded).toContain('TZID:Asia/Kolkata\r\n');
    expect(unfolded).toContain('TZOFFSETFROM:+0530\r\n');
    expect(unfolded).toContain('TZOFFSETTO:+0530\r\n');
    expect(unfolded).toContain('TZNAME:IST\r\n');
    expect(unfolded).toContain('UID:KCP-SLT-2026-3001@sports.kannurpolice.kerala.gov.in\r\n');
    expect(unfolded).toContain('DTSTAMP:20261122T093000Z\r\n');
    expect(unfolded).toContain('DTSTART;TZID=Asia/Kolkata:20261122T180000\r\n');
    expect(unfolded).toContain('DTEND;TZID=Asia/Kolkata:20261122T190000\r\n');
    expect(unfolded).toContain(`LOCATION:${DEFAULT_SPORTS_COMPLEX_LOCATION}\r\n`);
    expect(unfolded).toContain('STATUS:CONFIRMED\r\n');
    expect(unfolded).toContain(
      'SUMMARY:Kannur Police Floodlit Artificial Football Turf (7s / Dual 5s) — Half Court A (5s) (KCP-SLT-2026-3001)\r\n'
    );
    expect(unfolded).toContain('Booking Reference ID: KCP-SLT-2026-3001');
    expect(unfolded).toContain('Court / Mode: Half Court A (5s)');
    expect(unfolded).toContain('Receipt Number: RCP-KCP-2026-9901');
    expect(unfolded).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');

    expect(buildCalendarFilename('KCP-SLT-2026-3001')).toBe('KCP-SLT-2026-3001.ics');
  });

  it('escapes RFC 5545 special characters and falls back cleanly to human-readable dateLabel & timeSlotLabel', () => {
    const ics = buildBookingIcsContent({
      bookingReference: 'KCP-SLT-2026-4410',
      venueName: 'Badminton Arena; Court 1, Indoor',
      courtModeLabel: 'Full Court',
      dateLabel: 'Mon, 23 Nov 2026',
      timeSlotLabel: '07:00 AM – 08:00 AM',
      status: 'PENDING_PAYMENT',
      dtStamp: new Date('2026-11-22T10:00:00.000Z'),
    });

    const unfolded = ics.replace(/\r\n[ \t]/g, '');
    expect(unfolded).toContain('DTSTART;TZID=Asia/Kolkata:20261123T070000\r\n');
    expect(unfolded).toContain('DTEND;TZID=Asia/Kolkata:20261123T080000\r\n');
    expect(unfolded).toContain('STATUS:TENTATIVE\r\n');
    expect(unfolded).toContain('SUMMARY:Badminton Arena\\; Court 1\\, Indoor — Full Court (KCP-SLT-2026-4410)\r\n');
  });
});
