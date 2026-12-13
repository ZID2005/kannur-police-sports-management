import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from '../src/utils/time';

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

function getFutureDateIst(daysAhead = 5): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + daysAhead);
  return formatDateOnly(dt);
}

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  return Array.isArray(cookies) ? cookies : [cookies];
}

describe('Govt / Police PEN Verification & Approval-Gate Workflow', () => {
  const futureDate = getFutureDateIst(6);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('requires a valid 6-digit penNumber on GOVT_PERSONNEL signup and creates a PENDING user', async () => {
    // Missing penNumber -> 400
    const missingPen = await request(app).post('/api/auth/register').send({
      username: 'officer_no_pen',
      full_name: 'SI Unverified',
      email: 'nopen@kerala.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
    });
    expect(missingPen.status).toBe(400);
    expect(missingPen.body.errorCode).toBe('VALIDATION_ERROR');

    // Invalid 5-digit penNumber -> 400
    const shortPen = await request(app).post('/api/auth/register').send({
      username: 'officer_short_pen',
      full_name: 'SI Short Pen',
      email: 'shortpen@kerala.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '12345',
    });
    expect(shortPen.status).toBe(400);
    expect(shortPen.body.errorCode).toBe('VALIDATION_ERROR');

    // Invalid non-numeric penNumber -> 400
    const alphaPen = await request(app).post('/api/auth/register').send({
      username: 'officer_alpha_pen',
      full_name: 'SI Alpha Pen',
      email: 'alphapen@kerala.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '12AB56',
    });
    expect(alphaPen.status).toBe(400);
    expect(alphaPen.body.errorCode).toBe('VALIDATION_ERROR');

    // Valid 6-digit penNumber (with surrounding spaces trimmed) + optional govtDepartment -> 201 PENDING
    const validSignup = await request(app).post('/api/auth/register').send({
      username: 'si_deepu_k',
      full_name: 'SI Deepu Krishnan',
      email: 'si.deepu@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: ' 642819 ',
      govtDepartment: 'Kannur Town Police Station',
    });

    expect(validSignup.status).toBe(201);
    expect(validSignup.body.data.user.role).toBe('GOVT_PERSONNEL');
    expect(validSignup.body.data.user.govtVerificationStatus).toBe('PENDING');
    expect(validSignup.body.data.user.penNumber).toBe('642819');
    expect(validSignup.body.data.user.govtDepartment).toBe('Kannur Town Police Station');
    expect(validSignup.body.data.user.govtReviewNote).toBeNull();

    // Verify GET /api/auth/me exposes the verification fields cleanly
    const cookie = validSignup.headers['set-cookie'];
    const meRes = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.govtVerificationStatus).toBe('PENDING');
    expect(meRes.body.data.user.penNumber).toBe('642819');
    expect(meRes.body.data.user.govtDepartment).toBe('Kannur Town Police Station');
    expect(meRes.body.data.user.govtReviewNote).toBeNull();

    // General Public signup needs no PEN and receives instant access (govtVerificationStatus = NONE)
    const publicSignup = await request(app).post('/api/auth/register').send({
      username: 'citizen_instant',
      full_name: 'Nikhil Varma',
      email: 'nikhil.varma@example.org',
      password: 'CitizenPass@2026!',
      role: 'PUBLIC',
    });
    expect(publicSignup.status).toBe(201);
    expect(publicSignup.body.data.user.role).toBe('PUBLIC');
    expect(publicSignup.body.data.user.govtVerificationStatus).toBe('NONE');
    expect(publicSignup.body.data.user.penNumber).toBeNull();
  });

  it('blocks PENDING users (HTTP 403) from creating bookings, enrolling/renewing memberships, and settling payments', async () => {
    const signupRes = await request(app).post('/api/auth/register').send({
      username: 'pending_cpo',
      full_name: 'CPO Vishnu Das',
      email: 'cpo.vishnu@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '731904',
      govtDepartment: 'Valapattanam Police Station',
    });
    expect(signupRes.status).toBe(201);
    const pendingCookie = signupRes.headers['set-cookie'];

    const expectedMsg = 'Your Govt / Police PEN verification is pending admin approval.';

    // 1. Booking creation blocked
    const bookingRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pendingCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(bookingRes.status).toBe(403);
    expect(bookingRes.body.message).toBe(expectedMsg);

    // 2. Membership enrollment (/apply and /enroll) blocked
    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', pendingCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(applyRes.status).toBe(403);
    expect(applyRes.body.message).toBe(expectedMsg);

    const enrollRes = await request(app)
      .post('/api/memberships/enroll')
      .set('Cookie', pendingCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(enrollRes.status).toBe(403);
    expect(enrollRes.body.message).toBe(expectedMsg);

    // 3. Membership renewal blocked
    const renewRes = await request(app)
      .post('/api/memberships/11111111-1111-4111-8111-111111111111/renew')
      .set('Cookie', pendingCookie)
      .send({});
    expect(renewRes.status).toBe(403);
    expect(renewRes.body.message).toBe(expectedMsg);

    // 4. Payment initiation blocked
    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', pendingCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: '22222222-2222-4222-8222-222222222222',
      });
    expect(settleRes.status).toBe(403);
    expect(settleRes.body.message).toBe(expectedMsg);

    // 5. Non-admin cannot access Staff Admin approvals queue
    const nonAdminApprovals = await request(app)
      .get('/api/admin/approvals?status=PENDING')
      .set('Cookie', pendingCookie);
    expect(nonAdminApprovals.status).toBe(403);
  });

  it('allows STAFF_ADMIN to approve a pending officer, audit-logs the approval, and immediately unlocks bookings & memberships at GOVT_PERSONNEL tariffs', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const signupRes = await request(app).post('/api/auth/register').send({
      username: 'asi_manoj_pen',
      full_name: 'ASI Manoj Kumar',
      email: 'asi.manoj@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '598210',
      govtDepartment: 'Kannur City Traffic Unit',
    });
    expect(signupRes.status).toBe(201);
    const officerId = signupRes.body.data.user.id;
    const officerCookie = signupRes.headers['set-cookie'];

    // Pending queue lists the officer with pendingCount = 1
    const pendingQueue = await request(app)
      .get('/api/admin/approvals?status=PENDING')
      .set('Cookie', adminCookie);
    expect(pendingQueue.status).toBe(200);
    expect(pendingQueue.body.data.pendingCount).toBe(1);
    expect(pendingQueue.body.data.approvals).toHaveLength(1);
    expect(pendingQueue.body.data.approvals[0]).toMatchObject({
      id: officerId,
      full_name: 'ASI Manoj Kumar',
      email: 'asi.manoj@keralapolice.gov.in',
      username: 'asi_manoj_pen',
      penNumber: '598210',
      govtDepartment: 'Kannur City Traffic Unit',
      govtVerificationStatus: 'PENDING',
    });

    // Admin approves the officer
    const approveRes = await request(app)
      .post(`/api/admin/approvals/${officerId}/approve`)
      .set('Cookie', adminCookie)
      .send({});
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.pendingCount).toBe(0);
    expect(approveRes.body.data.user.govtVerificationStatus).toBe('APPROVED');
    expect(approveRes.body.data.user.role).toBe('GOVT_PERSONNEL');
    expect(approveRes.body.data.user.govtReviewNote).toBeNull();

    // Verify /api/auth/me immediately reflects APPROVED without re-login
    const meRes = await request(app).get('/api/auth/me').set('Cookie', officerCookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.govtVerificationStatus).toBe('APPROVED');

    // Immediately unlocks 6-month Synthetic Track membership at GOVT_PERSONNEL tariff (₹1,500 + 18% GST = ₹1,770)
    const trackApply = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', officerCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(trackApply.status).toBe(201);
    expect(trackApply.body.data.membership.status).toBe('APPROVED_UNPAID');
    expect(trackApply.body.data.membership.pricing_breakdown).toMatchObject({
      base_fee: '2000.00',
      concession_discount: '500.00',
      concession_percent: 25,
      taxable_subtotal: '1500.00',
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    // Immediately unlocks court booking & payment settlement
    const bookRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', officerCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: futureDate,
        start_time: '17:30',
        end_time: '19:00',
        court_partition: 'FULL',
      });
    expect(bookRes.status).toBe(201);
    expect(bookRes.body.data.booking.user_category).toBe('GOVT_PERSONNEL');

    // Audit log recorded GOVT_PEN_APPROVED
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action_category=GOVT_PEN_APPROVED')
      .set('Cookie', adminCookie);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.audit_logs.some((l: any) => l.target_ref_id === officerId)).toBe(
      true
    );

    // Admin can revoke approved officer back to PUBLIC / NONE
    const revokeRes = await request(app)
      .post(`/api/admin/approvals/${officerId}/revoke`)
      .set('Cookie', adminCookie)
      .send({ note: 'Reassigned out of district' });
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.data.user.role).toBe('PUBLIC');
    expect(revokeRes.body.data.user.govtVerificationStatus).toBe('NONE');

    const meAfterRevoke = await request(app).get('/api/auth/me').set('Cookie', officerCookie);
    expect(meAfterRevoke.status).toBe(200);
    expect(meAfterRevoke.body.data.user.role).toBe('PUBLIC');
    expect(meAfterRevoke.body.data.user.govtVerificationStatus).toBe('NONE');
  });

  it('records decline reason on decline, lets user resubmit PEN or switch to PUBLIC for instant access', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // User A: declined -> updates & resubmits PEN -> approved by admin
    const regA = await request(app).post('/api/auth/register').send({
      username: 'officer_resubmit',
      full_name: 'SCPO Harish Nair',
      email: 'harish.nair@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '000111',
      govtDepartment: 'Kannur Rural HQ',
    });
    expect(regA.status).toBe(201);
    const userAId = regA.body.data.user.id;
    const cookieA = regA.headers['set-cookie'];

    // Admin declines with reason
    const declineRes = await request(app)
      .post(`/api/admin/approvals/${userAId}/decline`)
      .set('Cookie', adminCookie)
      .send({ note: 'Invalid PEN number' });
    expect(declineRes.status).toBe(200);
    expect(declineRes.body.data.user.govtVerificationStatus).toBe('DECLINED');
    expect(declineRes.body.data.user.govtReviewNote).toBe('Invalid PEN number');

    // Declined user sees reason in /api/auth/me and remains blocked (403) from booking
    const meDeclined = await request(app).get('/api/auth/me').set('Cookie', cookieA);
    expect(meDeclined.status).toBe(200);
    expect(meDeclined.body.data.user.govtVerificationStatus).toBe('DECLINED');
    expect(meDeclined.body.data.user.govtReviewNote).toBe('Invalid PEN number');

    const blockedDeclined = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', cookieA)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '08:00',
        end_time: '09:00',
      });
    expect(blockedDeclined.status).toBe(403);
    expect(blockedDeclined.body.message).toBe(
      'Your Govt / Police PEN verification is pending admin approval.'
    );

    // Declined user cannot resubmit invalid PEN
    const badResubmit = await request(app)
      .patch('/api/users/me/pen-resubmit')
      .set('Cookie', cookieA)
      .send({ penNumber: '123' });
    expect(badResubmit.status).toBe(400);

    // Declined user updates PEN & department -> resets cleanly to PENDING and clears old decline note
    const resubmitRes = await request(app)
      .patch('/api/users/me/pen-resubmit')
      .set('Cookie', cookieA)
      .send({
        penNumber: '654321',
        govtDepartment: 'Kannur Town Police Station',
      });
    expect(resubmitRes.status).toBe(200);
    expect(resubmitRes.body.data.user.govtVerificationStatus).toBe('PENDING');
    expect(resubmitRes.body.data.user.penNumber).toBe('654321');
    expect(resubmitRes.body.data.user.govtDepartment).toBe('Kannur Town Police Station');
    expect(resubmitRes.body.data.user.govtReviewNote).toBeNull();

    // Admin approves resubmitted officer -> clears note and unlocks access
    const approveA = await request(app)
      .post(`/api/admin/approvals/${userAId}/approve`)
      .set('Cookie', adminCookie)
      .send({});
    expect(approveA.status).toBe(200);
    expect(approveA.body.data.user.govtVerificationStatus).toBe('APPROVED');
    expect(approveA.body.data.user.govtReviewNote).toBeNull();

    // User B: declined -> chooses "Continue as General Public" -> immediately unlocks portal at PUBLIC tariffs
    const regB = await request(app).post('/api/auth/register').send({
      username: 'officer_switch_public',
      full_name: 'Anoop Chandran',
      email: 'anoop.chandran@example.org',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '999000',
    });
    expect(regB.status).toBe(201);
    const userBId = regB.body.data.user.id;
    const cookieB = regB.headers['set-cookie'];

    await request(app)
      .post(`/api/admin/approvals/${userBId}/decline`)
      .set('Cookie', adminCookie)
      .send({ note: 'PEN not found in SPARK directory' })
      .expect(200);

    const switchRes = await request(app)
      .post('/api/users/me/switch-to-public')
      .set('Cookie', cookieB);
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.data.user.role).toBe('PUBLIC');
    expect(switchRes.body.data.user.govtVerificationStatus).toBe('NONE');
    expect(switchRes.body.data.user.penNumber).toBeNull();
    expect(switchRes.body.data.user.govtReviewNote).toBeNull();

    const updatedCookieB = switchRes.headers['set-cookie'] ?? cookieB;

    // User B can immediately enroll in Synthetic Track at standard General Public tariff (₹2,000 + 18% GST = ₹2,360)
    const pubTrackRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', updatedCookieB)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'EVENING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(pubTrackRes.status).toBe(201);
    expect(pubTrackRes.body.data.membership.status).toBe('APPROVED_UNPAID');
    expect(pubTrackRes.body.data.membership.pricing_breakdown).toMatchObject({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });
  });
});
