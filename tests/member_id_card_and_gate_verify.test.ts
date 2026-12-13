import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { env } from '../src/config/env';
import {
  computeCompactIdCardQrSignature,
  isCompactIdCardQrSignatureValid,
} from '../src/utils/idCardQr';
import {
  addCalendarMonthsUtc,
  computeMembershipRenewalStatus,
} from '../src/utils/membershipRenewal';
import {
  calculateAgeYearsIst,
  formatDateOnly,
  getTodayIstDateStr,
  parseDateOnly,
} from '../src/utils/time';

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
  isUsingInMemoryDb: true,
}));

import app from '../src/app';

async function loginAs(identifier: string, password: string): Promise<string[]> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ identifier, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  expect(cookies).toBeDefined();
  return Array.isArray(cookies) ? cookies : [cookies];
}

function assertNoAdminReceiptLeak(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('admin_receipt_no');
  expect(serialized).not.toContain('member_admin_receipt_no');
}

// Valid tiny 1x1 JPEG base64 Data URL (< 1KB)
const SAMPLE_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

// Valid tiny 1x1 PNG base64 Data URL (< 1KB)
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('3D Member ID Card, Mandatory Save Gate, Signed QR & Admin Gate Verification', () => {
  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. Newly enrolled membership starts with id_card_saved_at=null and pending_id_card_save; marking saved unlocks gate and enforces 403 for cross-user calls', async () => {
    // Pre-seeded demo member (priya_mohan) must NOT be locked out
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const priyaMe = await request(app).get('/api/auth/me').set('Cookie', priyaCookie);
    expect(priyaMe.status).toBe(200);
    expect(priyaMe.body.data.pending_id_card_save).toBeNull();
    assertNoAdminReceiptLeak(priyaMe.body);

    // Register a brand-new citizen who has NO membership yet -> pending_id_card_save must be null
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'new_track_runner',
      email: 'new.runner@example.org',
      password: 'RunnerPass@2026!',
      full_name: 'Nikhil Krishnan',
      role: 'PUBLIC',
      gender: 'MALE',
      date_of_birth: '1997-08-15',
      present_address: 'Fort Road, House 12',
      city_locality: 'Kannur',
      pin_code: '670001',
    });
    expect(regRes.status).toBe(201);
    const memberCookie = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    const meBeforeEnroll = await request(app).get('/api/auth/me').set('Cookie', memberCookie);
    expect(meBeforeEnroll.status).toBe(200);
    expect(meBeforeEnroll.body.data.pending_id_card_save).toBeNull();

    // Enroll & settle instant Synthetic Track membership
    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(applyRes.status).toBe(201);
    const membershipId = applyRes.body.data.membership.id as string;
    const passCode = applyRes.body.data.membership.pass_code as string;
    expect(applyRes.body.data.membership.id_card_saved_at).toBeNull();

    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', memberCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: membershipId,
      });
    expect(settleRes.status).toBe(201);

    // GET /api/auth/me must now report pending_id_card_save for the newly enrolled membership
    const meAfterEnroll = await request(app).get('/api/auth/me').set('Cookie', memberCookie);
    expect(meAfterEnroll.status).toBe(200);
    expect(meAfterEnroll.body.data.pending_id_card_save).toEqual({
      membership_id: membershipId,
      pass_code: passCode,
    });
    assertNoAdminReceiptLeak(meAfterEnroll.body);

    // Cross-user attempt by another member (priya_mohan) to mark Nikhil's ID card saved -> HTTP 403
    const crossUserSave = await request(app)
      .post(`/api/memberships/${membershipId}/id-card-saved`)
      .set('Cookie', priyaCookie)
      .send({});
    expect(crossUserSave.status).toBe(403);
    expect(crossUserSave.body.errorCode).toBe('FORBIDDEN_MEMBERSHIP_ACCESS');

    // Owner marks ID card saved -> sets id_card_saved_at and clears pending_id_card_save immediately
    const ownerSaveRes = await request(app)
      .post(`/api/memberships/${membershipId}/id-card-saved`)
      .set('Cookie', memberCookie)
      .send({});
    expect(ownerSaveRes.status).toBe(200);
    expect(ownerSaveRes.body.data.id_card_saved_at).toBeTruthy();
    expect(ownerSaveRes.body.data.membership.id_card_saved_at).toBeTruthy();
    expect(ownerSaveRes.body.data.pending_id_card_save).toBeNull();
    assertNoAdminReceiptLeak(ownerSaveRes.body);

    // Subsequent GET /api/auth/me confirms pending_id_card_save is cleared
    const meAfterSave = await request(app).get('/api/auth/me').set('Cookie', memberCookie);
    expect(meAfterSave.status).toBe(200);
    expect(meAfterSave.body.data.pending_id_card_save).toBeNull();
  });

  it('2. GET /api/memberships/:id/id-card & /my return signed qr_token, qr_verification_url, renewal_status, and NEVER leak admin_receipt_no', async () => {
    const kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');

    const myRes = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
    expect(myRes.status).toBe(200);
    assertNoAdminReceiptLeak(myRes.body);

    const kavyaPass = myRes.body.data.memberships[0];
    expect(kavyaPass.pass_code).toBe('KCP-MEM-000004');
    expect(kavyaPass.full_name).toBe('Kavya S. Nair');
    expect(kavyaPass.renewal_status).toBe('EXPIRING_SOON');
    expect(kavyaPass.days_remaining).toBe(3);
    expect(kavyaPass.session_slot).toContain('Evening');
    expect(kavyaPass.valid_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(kavyaPass.valid_until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(kavyaPass.qr_token).toBeTruthy();
    expect(kavyaPass.qr_verification_url).toContain('/admin/verify-pass?token=');
    expect(kavyaPass.renewal_fee_preview).toBeTruthy();

    // Confirm compact HMAC-SHA256 QR token format (`kcp1.<passCode>.<16-char base64url>`) and short URL
    expect(kavyaPass.qr_token).toMatch(/^kcp1\.KCP-MEM-000004\.[A-Za-z0-9_-]{16}$/);
    expect(kavyaPass.qr_verification_url.length).toBeLessThan(120);
    const [, parsedCode, parsedSig] = String(kavyaPass.qr_token).split('.');
    expect(parsedCode).toBe('KCP-MEM-000004');
    expect(
      isCompactIdCardQrSignatureValid({
        membershipId: kavyaPass.id,
        userId: kavyaPass.user_id,
        passCode: parsedCode,
        signature: parsedSig,
      })
    ).toBe(true);
    expect(parsedSig).toBe(
      computeCompactIdCardQrSignature({
        membershipId: kavyaPass.id,
        userId: kavyaPass.user_id,
        passCode: 'KCP-MEM-000004',
      })
    );

    // GET /api/memberships/:membershipId/id-card returns full owner ID card data without admin_receipt_no
    const idCardRes = await request(app)
      .get(`/api/memberships/${kavyaPass.id}/id-card`)
      .set('Cookie', kavyaCookie);
    expect(idCardRes.status).toBe(200);
    assertNoAdminReceiptLeak(idCardRes.body);
    expect(idCardRes.body.data.id_card).toMatchObject({
      membership_id: kavyaPass.id,
      pass_code: 'KCP-MEM-000004',
      full_name: 'Kavya S. Nair',
      renewal_status: 'EXPIRING_SOON',
      days_remaining: 3,
      qr_token: expect.any(String),
      qr_verification_url: expect.stringContaining('/admin/verify-pass?token='),
    });

    // Cross-user access to another member's ID card endpoint is strictly forbidden (HTTP 403)
    const crossUserIdCard = await request(app)
      .get(`/api/memberships/${kavyaPass.id}/id-card`)
      .set('Cookie', priyaCookie);
    expect(crossUserIdCard.status).toBe(403);
    expect(crossUserIdCard.body.errorCode).toBe('FORBIDDEN_MEMBERSHIP_ACCESS');
  });

  it('3. Admin Gate Verification enforces 401/403 RBAC, rejects tampered QR tokens (400 INVALID_QR_TOKEN), and returns full member + locked receipt for STAFF_ADMIN', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T13:30:00.000Z')); // Monday 19:00 IST (EVENING open window)
    activeDb = createInMemoryPrisma();

    const kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const kavyaMy = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
    const qrToken = kavyaMy.body.data.memberships[0].qr_token as string;

    // 1. Unauthenticated QR scan -> HTTP 401 (zero citizen PII leaked to random scanners)
    const unauthRes = await request(app).get(
      `/api/admin/verify-pass?token=${encodeURIComponent(qrToken)}`
    );
    expect(unauthRes.status).toBe(401);
    expect(JSON.stringify(unauthRes.body)).not.toContain('Kavya');
    expect(JSON.stringify(unauthRes.body)).not.toContain('Payyambalam');

    // 2. Non-admin PUBLIC member -> HTTP 403
    const publicForbidden = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(qrToken)}`)
      .set('Cookie', kavyaCookie);
    expect(publicForbidden.status).toBe(403);

    // 3. Non-admin GOVT_PERSONNEL -> HTTP 403
    const govtForbidden = await request(app)
      .get(`/api/admin/verify-pass?code=KCP-MEM-000004`)
      .set('Cookie', govtCookie);
    expect(govtForbidden.status).toBe(403);

    // 4. Tampered QR token -> HTTP 400 INVALID_QR_TOKEN
    const tamperedToken = `${qrToken.slice(0, -4)}XXXX`;
    const tamperedRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(tamperedToken)}`)
      .set('Cookie', adminCookie);
    expect(tamperedRes.status).toBe(400);
    expect(tamperedRes.body.errorCode).toBe('INVALID_QR_TOKEN');

    // 5. Regular login session JWT passed as QR token (missing purpose: MEMBER_ID_CARD_QR) -> HTTP 400 INVALID_QR_TOKEN
    const sessionJwtMatch = String(kavyaCookie[0]).match(/kcp_session=([^;]+)/);
    expect(sessionJwtMatch).toBeTruthy();
    const wrongPurposeRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(sessionJwtMatch![1])}`)
      .set('Cookie', adminCookie);
    expect(wrongPurposeRes.status).toBe(400);
    expect(wrongPurposeRes.body.errorCode).toBe('INVALID_QR_TOKEN');

    // 6. STAFF_ADMIN verifying valid signed QR token -> full live member dossier + locked 6-digit receipt no
    const verifiedQrRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(qrToken)}`)
      .set('Cookie', adminCookie);
    expect(verifiedQrRes.status).toBe(200);
    expect(verifiedQrRes.body.data.verification_method).toBe('SIGNED_QR');
    expect(verifiedQrRes.body.data.gate_decision).toBe('EXPIRING_SOON');

    const expectedAge = calculateAgeYearsIst('1999-07-03');
    expect(verifiedQrRes.body.data.member).toMatchObject({
      full_name: 'Kavya S. Nair',
      username: 'kavya_nair',
      email: 'kavya.nair@example.org',
      dob: '1999-07-03',
      age: expectedAge,
      gender: 'FEMALE',
      residential_address: 'Sea Breeze Lane, House No. 9, Payyambalam, Kannur, 670001',
      admin_receipt_no: '000006',
    });
    expect(verifiedQrRes.body.data.membership).toMatchObject({
      pass_code: 'KCP-MEM-000004',
      renewal_status: 'EXPIRING_SOON',
      days_remaining: 3,
      days_overdue: 0,
    });
    expect(verifiedQrRes.body.data.membership.renewal_fee_preview).toBeTruthy();

    // 7. Manual gate lookup by Pass Code (?code=KCP-MEM-000003) works for STAFF_ADMIN
    const manualRes = await request(app)
      .get('/api/admin/verify-pass?code=kcp-mem-000003')
      .set('Cookie', adminCookie);
    expect(manualRes.status).toBe(200);
    expect(manualRes.body.data.verification_method).toBe('MANUAL_PASS_CODE');
    expect(manualRes.body.data.gate_decision).toBe('ACCESS_HOLD_RENEWAL_NEEDED');
    expect(manualRes.body.data.member.full_name).toBe('Arjun Menon');
    expect(manualRes.body.data.member.admin_receipt_no).toBe('000003');
    expect(manualRes.body.data.membership.renewal_status).toBe('RENEWAL_NEEDED');
  });

  it('4. Live renewal sync: scanning the exact same QR token before and after online renewal AND admin on-site renewal flips gate verification to ACTIVE', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T01:30:00.000Z')); // Monday 07:00 IST (MORNING open window for Arjun)
    activeDb = createInMemoryPrisma();

    const arjunCookie = await loginAs('arjun_menon', 'ArjunSports@2026!');
    let kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');
    let adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // Part A: Online renewal (Arjun Menon — currently expired RENEWAL_NEEDED)
    const arjunMy = await request(app).get('/api/memberships/my').set('Cookie', arjunCookie);
    const arjunPass = arjunMy.body.data.memberships[0];
    const arjunSavedQrToken = arjunPass.qr_token as string;

    const arjunBeforeScan = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(arjunSavedQrToken)}`)
      .set('Cookie', adminCookie);
    expect(arjunBeforeScan.status).toBe(200);
    expect(arjunBeforeScan.body.data.gate_decision).toBe('ACCESS_HOLD_RENEWAL_NEEDED');
    expect(arjunBeforeScan.body.data.membership.renewal_status).toBe('RENEWAL_NEEDED');

    // Member renews online
    const onlineRenewRes = await request(app)
      .post(`/api/memberships/${arjunPass.id}/renew`)
      .set('Cookie', arjunCookie)
      .send({});
    expect(onlineRenewRes.status).toBe(200);
    assertNoAdminReceiptLeak(onlineRenewRes.body);

    const expectedArjunValidUntil = formatDateOnly(
      addCalendarMonthsUtc(parseDateOnly(getTodayIstDateStr()), 6)
    );

    // Re-scan the EXACT SAME pre-renewal saved QR token -> immediately flips to ACTIVE!
    const arjunAfterScan = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(arjunSavedQrToken)}`)
      .set('Cookie', adminCookie);
    expect(arjunAfterScan.status).toBe(200);
    expect(arjunAfterScan.body.data.gate_decision).toBe('ENTRY_APPROVED');
    expect(arjunAfterScan.body.data.membership.renewal_status).toBe('ACTIVE');
    expect(arjunAfterScan.body.data.membership.valid_until).toBe(expectedArjunValidUntil);
    expect(arjunAfterScan.body.data.membership.days_overdue).toBe(0);
    expect(
      computeMembershipRenewalStatus(arjunAfterScan.body.data.membership.valid_until).renewal_status
    ).toBe('ACTIVE');

    // Part B: Admin on-site UPI renewal (Kavya S. Nair — EVENING window)
    vi.setSystemTime(new Date('2026-12-14T13:30:00.000Z')); // Monday 19:00 IST (EVENING open window for Kavya)
    kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');
    adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const kavyaMy = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
    const kavyaPass = kavyaMy.body.data.memberships[0];
    const kavyaSavedQrToken = kavyaPass.qr_token as string;
    const kavyaOldValidUntil = kavyaPass.valid_until as string;

    const kavyaBeforeScan = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(kavyaSavedQrToken)}`)
      .set('Cookie', adminCookie);
    expect(kavyaBeforeScan.status).toBe(200);
    expect(kavyaBeforeScan.body.data.gate_decision).toBe('EXPIRING_SOON');
    expect(kavyaBeforeScan.body.data.membership.renewal_status).toBe('EXPIRING_SOON');

    // Gate officer records on-site Department UPI renewal
    const onsiteRenewRes = await request(app)
      .post(`/api/admin/memberships/${kavyaPass.id}/renew`)
      .set('Cookie', adminCookie)
      .send({
        payment_method: 'UPI_ONSITE',
        reference_no: 'UTR-GATE-2026-9911',
        notes: 'Renewed directly from Admin Gate Verify screen',
      });
    expect(onsiteRenewRes.status).toBe(200);

    const expectedKavyaExtendedUntil = formatDateOnly(
      addCalendarMonthsUtc(parseDateOnly(kavyaOldValidUntil), 6)
    );

    // Re-scan Kavya's EXACT SAME pre-renewal saved QR token -> flips to ENTRY_APPROVED + ACTIVE
    const kavyaAfterScan = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(kavyaSavedQrToken)}`)
      .set('Cookie', adminCookie);
    expect(kavyaAfterScan.status).toBe(200);
    expect(kavyaAfterScan.body.data.gate_decision).toBe('ENTRY_APPROVED');
    expect(kavyaAfterScan.body.data.membership.renewal_status).toBe('ACTIVE');
    expect(kavyaAfterScan.body.data.membership.valid_until).toBe(expectedKavyaExtendedUntil);
  });

  it('5. Optional photo upload via PATCH /api/auth/me accepts valid compressed data URL, syncs to ID Card & Gate Verify, and rejects invalid MIME types or oversized (>75KB) payloads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T01:30:00.000Z')); // Monday 07:00 IST (MORNING open window)
    activeDb = createInMemoryPrisma();

    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Valid compressed JPEG data URL -> accepted
    const uploadJpeg = await request(app)
      .patch('/api/auth/me')
      .set('Cookie', priyaCookie)
      .send({ photo_data_url: SAMPLE_JPEG_DATA_URL });
    expect(uploadJpeg.status).toBe(200);
    expect(uploadJpeg.body.data.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);
    expect(uploadJpeg.body.data.user.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);
    assertNoAdminReceiptLeak(uploadJpeg.body);

    // Persisted across ALL THREE reload endpoints (GET /api/auth/me, GET /api/memberships/my,
    // GET /api/memberships/:id/id-card) and Admin Gate Verify
    const meWithPhoto = await request(app).get('/api/auth/me').set('Cookie', priyaCookie);
    expect(meWithPhoto.status).toBe(200);
    expect(meWithPhoto.body.data.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);
    expect(meWithPhoto.body.data.user.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);

    const priyaMy = await request(app).get('/api/memberships/my').set('Cookie', priyaCookie);
    expect(priyaMy.status).toBe(200);
    const priyaPassId = priyaMy.body.data.memberships[0].id as string;
    expect(priyaMy.body.data.memberships[0].photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);

    const idCardWithPhoto = await request(app)
      .get(`/api/memberships/${priyaPassId}/id-card`)
      .set('Cookie', priyaCookie);
    expect(idCardWithPhoto.status).toBe(200);
    expect(idCardWithPhoto.body.data.id_card.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);
    expect(idCardWithPhoto.body.data.membership.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);

    const gateVerifyWithPhoto = await request(app)
      .get('/api/admin/verify-pass?code=KCP-MEM-000001')
      .set('Cookie', adminCookie);
    expect(gateVerifyWithPhoto.status).toBe(200);
    expect(gateVerifyWithPhoto.body.data.member.photo_data_url).toBe(SAMPLE_JPEG_DATA_URL);

    // 2. Valid PNG via PATCH /api/auth/profile alias -> accepted
    const uploadPng = await request(app)
      .patch('/api/auth/profile')
      .set('Cookie', priyaCookie)
      .send({ photo_data_url: SAMPLE_PNG_DATA_URL });
    expect(uploadPng.status).toBe(200);
    expect(uploadPng.body.data.photo_data_url).toBe(SAMPLE_PNG_DATA_URL);

    // 3. Invalid MIME types (SVG, GIF, arbitrary external URL) -> rejected with HTTP 400
    const badMimePayloads = [
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==',
      'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
      'https://external-site.example.com/photo.jpg',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    ];
    for (const bad of badMimePayloads) {
      const badRes = await request(app)
        .patch('/api/auth/me')
        .set('Cookie', priyaCookie)
        .send({ photo_data_url: bad });
      expect(badRes.status).toBe(400);
      expect(badRes.body.errorCode).toBe('VALIDATION_ERROR');
    }

    // 4. Oversized payload (> 75KB but < 100KB Express limit) -> rejected with HTTP 400 VALIDATION_ERROR
    const oversizedBase64 = 'A'.repeat(80 * 1024);
    const oversizedRes = await request(app)
      .patch('/api/auth/me')
      .set('Cookie', priyaCookie)
      .send({ photo_data_url: `data:image/jpeg;base64,${oversizedBase64}` });
    expect(oversizedRes.status).toBe(400);
    expect(oversizedRes.body.errorCode).toBe('VALIDATION_ERROR');

    // 5. Clearing photo_data_url with null -> clears cleanly across ALL THREE reload endpoints
    const clearRes = await request(app)
      .patch('/api/auth/me')
      .set('Cookie', priyaCookie)
      .send({ photo_data_url: null });
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data.photo_data_url).toBeNull();
    expect(clearRes.body.data.user.photo_data_url).toBeNull();

    const meAfterClear = await request(app).get('/api/auth/me').set('Cookie', priyaCookie);
    expect(meAfterClear.status).toBe(200);
    expect(meAfterClear.body.data.photo_data_url).toBeNull();
    expect(meAfterClear.body.data.user.photo_data_url ?? null).toBeNull();

    const myAfterClear = await request(app).get('/api/memberships/my').set('Cookie', priyaCookie);
    expect(myAfterClear.status).toBe(200);
    expect(myAfterClear.body.data.memberships[0].photo_data_url).toBeNull();

    const idCardAfterClear = await request(app)
      .get(`/api/memberships/${priyaPassId}/id-card`)
      .set('Cookie', priyaCookie);
    expect(idCardAfterClear.status).toBe(200);
    expect(idCardAfterClear.body.data.id_card.photo_data_url).toBeNull();
    expect(idCardAfterClear.body.data.membership.photo_data_url).toBeNull();
  });

  it('6. Compact kcp1 HMAC QR tokens stay < 120 chars, verify cleanly, reject tampered compact tokens with 400, and preserve legacy HS256 QR JWT compatibility', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T01:30:00.000Z')); // Monday 07:00 IST (MORNING open window for Priya)
    activeDb = createInMemoryPrisma();

    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const myRes = await request(app).get('/api/memberships/my').set('Cookie', priyaCookie);
    expect(myRes.status).toBe(200);
    const priyaPass = myRes.body.data.memberships[0];

    // 1. Compact format (`kcp1.<passCode>.<16-char base64url>`) and compact URL (< 120 chars)
    expect(priyaPass.qr_token).toMatch(/^kcp1\.KCP-MEM-000001\.[A-Za-z0-9_-]{16}$/);
    expect(priyaPass.qr_verification_url.length).toBeLessThan(120);
    expect(priyaPass.qr_verification_url).toContain(
      `/admin/verify-pass?token=${priyaPass.qr_token}`
    );

    // 2. Valid compact token verifies cleanly via GET /api/admin/verify-pass?token=...
    const validCompactRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(priyaPass.qr_token)}`)
      .set('Cookie', adminCookie);
    expect(validCompactRes.status).toBe(200);
    expect(validCompactRes.body.data.verification_method).toBe('SIGNED_QR');
    expect(validCompactRes.body.data.gate_decision).toBe('ENTRY_APPROVED');
    expect(validCompactRes.body.data.membership.pass_code).toBe('KCP-MEM-000001');

    // 3. Tampered signature, tampered pass code, and malformed compact tokens -> HTTP 400 INVALID_QR_TOKEN
    const badCompactTokens = [
      `${String(priyaPass.qr_token).slice(0, -1)}${String(priyaPass.qr_token).endsWith('A') ? 'B' : 'A'}`,
      `kcp1.KCP-MEM-000004.${String(priyaPass.qr_token).split('.')[2]}`,
      `kcp1.KCP-MEM-999999.${String(priyaPass.qr_token).split('.')[2]}`,
      'kcp1.KCP-MEM-000001.short',
      'kcp1.malformed',
    ];
    for (const badToken of badCompactTokens) {
      const res = await request(app)
        .get(`/api/admin/verify-pass?token=${encodeURIComponent(badToken)}`)
        .set('Cookie', adminCookie);
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('INVALID_QR_TOKEN');
    }

    // 4. Backward compatibility: legacy HS256 JWT with purpose === 'MEMBER_ID_CARD_QR' still verifies
    const legacyQrJwt = jwt.sign(
      {
        purpose: 'MEMBER_ID_CARD_QR',
        membershipId: priyaPass.id,
        userId: priyaPass.user_id,
        passCode: priyaPass.pass_code,
      },
      env.JWT_SECRET,
      {
        algorithm: 'HS256',
        issuer: 'kcp-sports-onprem',
        audience: 'kcp-gate-verify',
      }
    );
    const legacyValidRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(legacyQrJwt)}`)
      .set('Cookie', adminCookie);
    expect(legacyValidRes.status).toBe(200);
    expect(legacyValidRes.body.data.verification_method).toBe('SIGNED_QR');
    expect(legacyValidRes.body.data.membership.pass_code).toBe('KCP-MEM-000001');

    // 5. Legacy wrong-purpose JWT still rejected with HTTP 400 INVALID_QR_TOKEN
    const wrongPurposeJwt = jwt.sign(
      {
        purpose: 'ACCESS_SESSION',
        membershipId: priyaPass.id,
        userId: priyaPass.user_id,
        passCode: priyaPass.pass_code,
      },
      env.JWT_SECRET,
      {
        algorithm: 'HS256',
        issuer: 'kcp-sports-onprem',
        audience: 'kcp-gate-verify',
      }
    );
    const wrongPurposeRes = await request(app)
      .get(`/api/admin/verify-pass?token=${encodeURIComponent(wrongPurposeJwt)}`)
      .set('Cookie', adminCookie);
    expect(wrongPurposeRes.status).toBe(400);
    expect(wrongPurposeRes.body.errorCode).toBe('INVALID_QR_TOKEN');
  });

  it('7. GET /api/admin/users/:userId/id-card returns 200 with exact identical ID card & QR payload for STAFF_ADMIN, enforces 403 for non-admin roles, and 404 for unknown userId', async () => {
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const priyaMe = await request(app).get('/api/auth/me').set('Cookie', priyaCookie);
    expect(priyaMe.status).toBe(200);
    const priyaUserId = priyaMe.body.data.user.id as string;

    const priyaMy = await request(app).get('/api/memberships/my').set('Cookie', priyaCookie);
    expect(priyaMy.status).toBe(200);
    const priyaMembershipId = priyaMy.body.data.memberships[0].id as string;

    // 1. Fetch via member's own ID card endpoint
    const userOwnCardRes = await request(app)
      .get(`/api/memberships/${priyaMembershipId}/id-card`)
      .set('Cookie', priyaCookie);
    expect(userOwnCardRes.status).toBe(200);

    // 2. STAFF_ADMIN fetches via /api/admin/users/:userId/id-card -> exact identical id_card & QR payload
    const adminCardRes = await request(app)
      .get(`/api/admin/users/${priyaUserId}/id-card`)
      .set('Cookie', adminCookie);
    expect(adminCardRes.status).toBe(200);
    expect(adminCardRes.body.data.eligible).toBe(true);
    expect(adminCardRes.body.data.id_card).toEqual(userOwnCardRes.body.data.id_card);
    expect(adminCardRes.body.data.membership).toEqual(userOwnCardRes.body.data.membership);
    expect(adminCardRes.body.data.id_card.qr_token).toBe(
      userOwnCardRes.body.data.id_card.qr_token
    );
    expect(adminCardRes.body.data.id_card.qr_verification_url).toBe(
      userOwnCardRes.body.data.id_card.qr_verification_url
    );
    expect(adminCardRes.body.data.user.id).toBe(priyaUserId);

    // 3. Regular PUBLIC user and GOVT_PERSONNEL receive 403 Forbidden
    const publicForbiddenRes = await request(app)
      .get(`/api/admin/users/${priyaUserId}/id-card`)
      .set('Cookie', priyaCookie);
    expect(publicForbiddenRes.status).toBe(403);

    const govtForbiddenRes = await request(app)
      .get(`/api/admin/users/${priyaUserId}/id-card`)
      .set('Cookie', govtCookie);
    expect(govtForbiddenRes.status).toBe(403);

    // 4. Non-existent UUID receives 404 Not Found
    const missingUserRes = await request(app)
      .get('/api/admin/users/00000000-0000-4000-8000-000000000000/id-card')
      .set('Cookie', adminCookie);
    expect(missingUserRes.status).toBe(404);
    expect(missingUserRes.body.errorCode).toBe('USER_NOT_FOUND');

    // 5. Verified GOVT_PERSONNEL user includes PEN metadata; registered user without membership returns clean eligible: false
    const anandMe = await request(app).get('/api/auth/me').set('Cookie', govtCookie);
    expect(anandMe.status).toBe(200);
    const anandCardRes = await request(app)
      .get(`/api/admin/users/${anandMe.body.data.user.id}/id-card`)
      .set('Cookie', adminCookie);
    expect(anandCardRes.status).toBe(200);
    expect(anandCardRes.body.data.user.is_govt_verified).toBe(true);
    expect(anandCardRes.body.data.user.pen_number).toBe('482915');

    const regRes = await request(app).post('/api/auth/register').send({
      username: 'idcard_nopass_user',
      email: 'nopass.idcard@example.org',
      password: 'RunnerPass@2026!',
      full_name: 'Deepthi Nair',
      role: 'PUBLIC',
      gender: 'FEMALE',
      date_of_birth: '1998-03-10',
      present_address: 'Thavakkara, Kannur',
      city_locality: 'Kannur',
      pin_code: '670002',
    });
    expect(regRes.status).toBe(201);
    const noPassCardRes = await request(app)
      .get(`/api/admin/users/${regRes.body.data.user.id}/id-card`)
      .set('Cookie', adminCookie);
    expect(noPassCardRes.status).toBe(200);
    expect(noPassCardRes.body.data.eligible).toBe(false);
    expect(noPassCardRes.body.data.reason).toBe('NO_MEMBERSHIP');
    expect(noPassCardRes.body.data.id_card).toBeNull();
  });
});
