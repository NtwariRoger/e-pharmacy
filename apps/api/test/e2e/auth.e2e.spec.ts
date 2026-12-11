import { authenticator } from 'otplib';
import { ModelName } from '../../src/database/model-names';
import { API, createTestApp, PASSWORD, TestApp } from '../utils/test-app';

describe('Auth (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const register = (body: Record<string, unknown>) =>
    t.http().post(`${API}/auth/register`).send({
      firstName: 'Aline',
      lastName: 'Uwase',
      password: PASSWORD,
      acceptTerms: true,
      ...body,
    });

  describe('register & login', () => {
    it('registers a customer and returns tokens without secrets', async () => {
      const res = await register({ email: 'aline@test.rw', phone: '+250788000001' }).expect(201);
      expect(res.body.status).toBe('authenticated');
      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(res.body.refreshToken).toEqual(expect.any(String));
      expect(res.body.user.role).toBe('customer');
      expect(res.body.user.passwordHash).toBeUndefined();
      expect(res.headers['set-cookie']?.[0]).toMatch(/rp_rt=.*HttpOnly/);

      const stored = await t.model(ModelName.User).findOne({ email: 'aline@test.rw' }).select('+passwordHash').lean<any>();
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
      expect(stored.consents.map((c: any) => c.type)).toEqual(['terms', 'privacy']);
    });

    it('rejects duplicates, weak passwords and missing consent', async () => {
      await register({ email: 'aline@test.rw' }).expect(409);
      const weak = await register({ email: 'weak@test.rw', password: 'short' }).expect(400);
      expect(weak.body.code).toBe('VALIDATION_FAILED');
      await register({ email: 'noterms@test.rw', acceptTerms: false }).expect(400);
    });

    it('cannot self-register as staff', async () => {
      await register({ email: 'sneaky@test.rw', accountType: 'super_admin' }).expect(400);
    });

    it('logs in with email or phone', async () => {
      await t.http().post(`${API}/auth/login`).send({ identifier: 'ALINE@test.rw', password: PASSWORD }).expect(200);
      await t.http().post(`${API}/auth/login`).send({ identifier: '+250788000001', password: PASSWORD }).expect(200);
    });

    it('omits the refresh token from the body for cookie-transport clients', async () => {
      const res = await t
        .http()
        .post(`${API}/auth/login`)
        .set('X-Token-Transport', 'cookie')
        .send({ identifier: 'aline@test.rw', password: PASSWORD })
        .expect(200);
      expect(res.body.refreshToken).toBeUndefined();
      expect(res.headers['set-cookie']?.[0]).toMatch(/rp_rt=/);
    });

    it('returns the same error for unknown user and wrong password', async () => {
      const a = await t.http().post(`${API}/auth/login`).send({ identifier: 'nobody@test.rw', password: PASSWORD }).expect(401);
      const b = await t.http().post(`${API}/auth/login`).send({ identifier: 'aline@test.rw', password: 'Wrong-pass-123' }).expect(401);
      expect(a.body.code).toBe('INVALID_CREDENTIALS');
      expect(b.body.message).toBe(a.body.message);
    });

    it('blocks NoSQL operator injection in the body', async () => {
      const res = await t.http().post(`${API}/auth/login`).send({ identifier: { $ne: '' }, password: { $ne: '' } });
      expect(res.status).toBe(400);
    });

    it('locks the account after repeated failures', async () => {
      await register({ email: 'lockme@test.rw' }).expect(201);
      for (let i = 0; i < 5; i++) {
        await t.http().post(`${API}/auth/login`).send({ identifier: 'lockme@test.rw', password: 'Wrong-pass-123' }).expect(401);
      }
      const res = await t.http().post(`${API}/auth/login`).send({ identifier: 'lockme@test.rw', password: PASSWORD });
      expect(res.status).toBe(423);
      expect(res.body.code).toBe('ACCOUNT_LOCKED');
    });
  });

  describe('protected routes', () => {
    it('requires a valid bearer token', async () => {
      await t.http().get(`${API}/users/me`).expect(401);
      await t.http().get(`${API}/users/me`).set('Authorization', 'Bearer garbage').expect(401);
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: 'aline@test.rw', password: PASSWORD });
      const me = await t.http().get(`${API}/users/me`).set('Authorization', `Bearer ${login.body.accessToken}`).expect(200);
      expect(me.body.email).toBe('aline@test.rw');
    });
  });

  describe('refresh token rotation', () => {
    it('rotates, and replaying an old token revokes the whole session', async () => {
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: 'aline@test.rw', password: PASSWORD }).expect(200);
      const r1 = login.body.refreshToken;

      const first = await t.http().post(`${API}/auth/refresh`).send({ refreshToken: r1 }).expect(200);
      const r2 = first.body.refreshToken;
      expect(r2).not.toEqual(r1);

      // Attacker replays the stolen, already-rotated token.
      const replay = await t.http().post(`${API}/auth/refresh`).send({ refreshToken: r1 }).expect(401);
      expect(replay.body.code).toBe('REFRESH_INVALID');

      // The legitimate holder's newer token was revoked too.
      await t.http().post(`${API}/auth/refresh`).send({ refreshToken: r2 }).expect(401);
      const audit = await t.model(ModelName.AuditLog).countDocuments({ action: 'auth.refresh.reuse_detected' });
      expect(audit).toBe(1);
    });

    it('accepts the refresh token from the httpOnly cookie', async () => {
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: 'aline@test.rw', password: PASSWORD });
      const cookie = (login.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
      await t.http().post(`${API}/auth/refresh`).set('Cookie', cookie).send({}).expect(200);
    });

    it('logout kills the session', async () => {
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: 'aline@test.rw', password: PASSWORD });
      await t.http().post(`${API}/auth/logout`).set('Authorization', `Bearer ${login.body.accessToken}`).expect(204);
      await t.http().post(`${API}/auth/refresh`).send({ refreshToken: login.body.refreshToken }).expect(401);
    });
  });

  describe('phone OTP', () => {
    const phone = '+250788999111';

    it('signs up a new number in two steps without wasting the code', async () => {
      const sent = await t.http().post(`${API}/auth/otp/request`).send({ phone }).expect(200);
      const code = sent.body.devCode;
      expect(code).toMatch(/^\d{6}$/);

      const step1 = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code }).expect(200);
      expect(step1.body.status).toBe('signup_required');

      const step2 = await t
        .http()
        .post(`${API}/auth/otp/verify`)
        .send({ phone, code, firstName: 'Eric', lastName: 'Mugisha', acceptTerms: true })
        .expect(200);
      expect(step2.body.status).toBe('authenticated');
      expect(step2.body.user.phoneVerifiedAt).toBeTruthy();

      // Code is single-use.
      await t.http().post(`${API}/auth/otp/verify`).send({ phone, code }).expect(400);
    });

    it('stores only a hash of the code', async () => {
      const sent = await t.http().post(`${API}/auth/otp/request`).send({ phone }).expect(200);
      const doc = await t.model(ModelName.OtpCode).findOne({ target: phone }).sort({ createdAt: -1 }).lean<any>();
      expect(doc.codeHash).not.toContain(sent.body.devCode);
      expect(doc.codeHash).toHaveLength(64);
    });

    it('locks a code after too many wrong guesses', async () => {
      const sent = await t.http().post(`${API}/auth/otp/request`).send({ phone }).expect(200);
      const wrong = sent.body.devCode === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) await t.http().post(`${API}/auth/otp/verify`).send({ phone, code: wrong }).expect(400);
      const res = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code: sent.body.devCode }).expect(400);
      expect(res.body.code).toBe('OTP_LOCKED');
    });

    it('does not reveal whether a number has an account on password reset', async () => {
      const res = await t.http().post(`${API}/auth/otp/request`).send({ phone: '+250788123000', purpose: 'reset_password' }).expect(200);
      expect(res.body.devCode).toBeUndefined();
      expect(res.body.expiresIn).toBeGreaterThan(0);
    });

    it('resets a password with an SMS code and signs out all devices', async () => {
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: '+250788000001', password: PASSWORD }).expect(200);
      const sent = await t.http().post(`${API}/auth/otp/request`).send({ phone: '+250788000001', purpose: 'reset_password' }).expect(200);
      await t
        .http()
        .post(`${API}/auth/password/reset`)
        .send({ phone: '+250788000001', code: sent.body.devCode, newPassword: 'N3w-Password-2026' })
        .expect(204);
      await t.http().post(`${API}/auth/refresh`).send({ refreshToken: login.body.refreshToken }).expect(401);
      await t.http().post(`${API}/auth/login`).send({ identifier: '+250788000001', password: 'N3w-Password-2026' }).expect(200);
    });
  });

  describe('two-factor authentication (TOTP)', () => {
    it('enrols, then requires a code at login', async () => {
      await register({ email: 'twofa@test.rw' }).expect(201);
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: 'twofa@test.rw', password: PASSWORD }).expect(200);
      const auth = { Authorization: `Bearer ${login.body.accessToken}` };

      const setup = await t.http().post(`${API}/auth/2fa/setup`).set(auth).expect(201);
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      await t.http().post(`${API}/auth/2fa/enable`).set(auth).send({ code: '000000' }).expect(400);
      await t.http().post(`${API}/auth/2fa/enable`).set(auth).send({ code: authenticator.generate(setup.body.secret) }).expect(204);

      const step1 = await t.http().post(`${API}/auth/login`).send({ identifier: 'twofa@test.rw', password: PASSWORD }).expect(200);
      expect(step1.body).toEqual({ status: 'two_factor_required', challengeToken: expect.any(String) });
      expect(step1.body.accessToken).toBeUndefined();

      await t.http().post(`${API}/auth/2fa/verify`).send({ challengeToken: step1.body.challengeToken, code: '123456' }).expect(401);
      const step2 = await t
        .http()
        .post(`${API}/auth/2fa/verify`)
        .send({ challengeToken: step1.body.challengeToken, code: authenticator.generate(setup.body.secret) })
        .expect(200);
      expect(step2.body.status).toBe('authenticated');

      // The TOTP secret is stored encrypted.
      const stored = await t.model(ModelName.User).findOne({ email: 'twofa@test.rw' }).select('+twoFactor.secretEnc').lean<any>();
      expect(stored.twoFactor.secretEnc).toMatch(/^v1:/);
      expect(stored.twoFactor.secretEnc).not.toContain(setup.body.secret);
    });
  });

  describe('self-service privacy', () => {
    it('exports data and deletes the account', async () => {
      const reg = await register({ email: 'leaving@test.rw', phone: '+250788555666' }).expect(201);
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };

      const exp = await t.http().get(`${API}/users/me/export`).set(auth).expect(200);
      expect(exp.body.profile.email).toBe('leaving@test.rw');

      await t.http().delete(`${API}/users/me`).set(auth).expect(204);
      await t.http().get(`${API}/users/me`).set(auth).expect(401);
      const doc = await t.model(ModelName.User).findById(reg.body.user._id).lean<any>();
      expect(doc.status).toBe('deleted');
      expect(doc.email).toBeUndefined();
      expect(doc.phone).toBeUndefined();
      // Email can be reused for a new account.
      await register({ email: 'leaving@test.rw' }).expect(201);
    });
  });
});
