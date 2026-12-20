import { Router, Response } from 'express';
import crypto from 'crypto';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { query, pool } from '../db.js';
import { sendOtpEmail, sendPasswordResetEmail } from '../mailer.js';
import { AuthRequest, requireAuth, signToken } from '../middleware/auth.js';
import { getPublicSiteBaseUrl } from '../config.js';

const router = Router();
void query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS otp_attempts INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1`).catch(() => {});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: { error: 'Too many authentication attempts. Please try again in 15 minutes.' },
});

function generateOtp(): string {
  return crypto.randomInt(100000, 999999).toString();
}

function hashOtp(otp: string): string {
  return crypto.createHash('sha256').update(otp).digest('hex');
}

// POST /api/auth/register (In-Tab Account Creation with Geocoded Hometown)
router.post('/register', authLimiter, async (req, res: Response) => {
  const { email, password, username, alias, hometown, homeLat, homeLon, boatName, hullColor } = req.body;
  if (!email || !password || !username || !alias || !hometown) {
    res.status(400).json({ error: 'Email, password, username, alias, and hometown are required.' });
    return;
  }

  const parsedLat = typeof homeLat === 'number' && Number.isFinite(homeLat) ? homeLat : null;
  const parsedLon = typeof homeLon === 'number' && Number.isFinite(homeLon) ? homeLon : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
      await client.query("DELETE FROM users WHERE is_verified = false AND created_at < NOW() - INTERVAL '24 hours'");

    const existingUser = await client.query(
      'SELECT id, is_verified FROM users WHERE email = $1',
      [email.toLowerCase().trim()]
    );
    if (existingUser.rows.length > 0 && existingUser.rows[0].is_verified) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await argon2.hash(password);
    const otp = generateOtp();
    const otpHash = hashOtp(otp);
    const expiryMins = Number(process.env.OTP_EXPIRY_MINUTES || 15);

    let userId: string;
    if (existingUser.rows.length > 0) {
      userId = existingUser.rows[0].id;
      await client.query(
        `UPDATE users
         SET password_hash = $1, otp_hash = $2, otp_expires_at = now() + ($3 || ' minutes')::interval
         WHERE id = $4`,
        [passwordHash, otpHash, expiryMins, userId]
      );
      await client.query(
        `UPDATE profiles
         SET username = $1, alias = $2, hometown = $3, home_lat = $4, home_lon = $5, updated_at = now()
         WHERE user_id = $6`,
        [username.trim(), alias.trim(), hometown.trim(), parsedLat, parsedLon, userId]
      );
    } else {
      const userRes = await client.query(
        `INSERT INTO users (email, password_hash, otp_hash, otp_expires_at)
         VALUES ($1, $2, $3, now() + ($4 || ' minutes')::interval) RETURNING id`,
        [email.toLowerCase().trim(), passwordHash, otpHash, expiryMins]
      );
      userId = userRes.rows[0].id;

      await client.query(
        `INSERT INTO profiles (user_id, username, alias, hometown, home_lat, home_lon)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [userId, username.trim(), alias.trim(), hometown.trim(), parsedLat, parsedLon]
      );

      if (boatName && boatName.trim()) {
        await client.query(
          `INSERT INTO boats (owner_id, boat_name, hull_color) VALUES ($1, $2, $3)`,
          [userId, boatName.trim(), hullColor || '#00E5FF']
        );
      }
    }

    await client.query('COMMIT');
    await sendOtpEmail(email.toLowerCase().trim(), alias.trim(), otp);
    res.json({ message: 'Verification code sent to email.', email: email.toLowerCase().trim() });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      res.status(409).json({ error: 'Username is already taken.' });
    } else {
      res.status(500).json({ error: 'Registration failed.' });
    }
  } finally {
    client.release();
  }
});

// POST /api/auth/verify-otp
router.post('/verify-otp', authLimiter, async (req, res: Response) => {
  const { email, code } = req.body;
  if (!email || !code) {
    res.status(400).json({ error: 'Email and 6-digit verification code are required.' });
    return;
  }

  const users = await query<{ id: string; email: string; otp_hash: string | null; otp_expires_at: string | null; otp_attempts: number; token_version: number }>(
    `SELECT id, email, otp_hash, otp_expires_at, COALESCE(otp_attempts, 0) AS otp_attempts, COALESCE(token_version, 1) AS token_version FROM users WHERE email = $1`,
    [email.toLowerCase().trim()]
  );

  if (users.length === 0) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  const user = users[0];
  if (!user.otp_hash || !user.otp_expires_at || new Date(user.otp_expires_at) < new Date()) {
    res.status(400).json({ error: 'Invalid or expired verification code.' });
    return;
  }

  const expected = Buffer.from(user.otp_hash, 'hex');
  const actual = Buffer.from(hashOtp(code.trim()), 'hex');
  const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!match) {
    const nextAttempts = (user.otp_attempts || 0) + 1;
    if (nextAttempts >= 5) {
      await query(`UPDATE users SET otp_hash = NULL, otp_expires_at = NULL, otp_attempts = $1 WHERE id = $2`, [nextAttempts, user.id]);
      res.status(429).json({ error: 'Too many invalid attempts. Please request a new verification code.' });
    } else {
      await query(`UPDATE users SET otp_attempts = $1 WHERE id = $2`, [nextAttempts, user.id]);
      res.status(400).json({ error: 'Invalid or expired verification code.' });
    }
    return;
  }

  await query(`UPDATE users SET is_verified = true, otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0 WHERE id = $1`, [user.id]);
  try {
    const refs = await query<{ id: string; group_id: string; invited_by: string }>(`SELECT id, group_id, invited_by FROM pending_email_referrals WHERE LOWER(invited_email) = $1`, [user.email.toLowerCase().trim()]);
    for (const r of refs) {
      await query(`INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status) VALUES ($1, $2, $3, 'invite', 'pending')`, [r.group_id, user.id, r.invited_by]);
      await query(`DELETE FROM pending_email_referrals WHERE id = $1`, [r.id]);
    }
  } catch (e) { console.error('Referral conversion error:', e); }
  const token = signToken({ userId: user.id, email: user.email, tv: user.token_version ?? 1 });
  res.json({ token });
});

// POST /api/auth/login
router.post('/login', authLimiter, async (req, res: Response) => {
  const { login, password } = req.body;
  if (!login || !password) {
    res.status(400).json({ error: 'Email/username and password are required.' });
    return;
  }

  const rows = await query(
    `SELECT u.id, u.email, u.password_hash, u.is_verified, COALESCE(u.token_version, 1) AS token_version
     FROM users u
     JOIN profiles p ON p.user_id = u.id
     WHERE u.email = $1 OR LOWER(p.username) = $1`,
    [login.toLowerCase().trim()]
  );

  if (rows.length === 0 || !(await argon2.verify(rows[0].password_hash, password))) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  if (!rows[0].is_verified) {
    res.status(403).json({
      error: 'Account not verified. Please verify your email code.',
      needsVerification: true,
      email: rows[0].email,
    });
    return;
  }

  const token = signToken({ userId: rows[0].id, email: rows[0].email, tv: rows[0].token_version ?? 1 });
  res.json({ token });
});

// GET /api/auth/me (Profile + Email + Registered Boats)
router.get('/me', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const profiles = await query(
    `SELECT p.user_id, u.email, p.username, p.alias, p.hometown, p.home_lat, p.home_lon
     FROM profiles p
     JOIN users u ON u.id = p.user_id
     WHERE p.user_id = $1`,
    [userId]
  );
  await query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS boat_config JSONB DEFAULT '{}'::jsonb`);
  const boats = await query(
    `SELECT id, boat_name, hull_color, mdns_host, COALESCE(boat_config, '{}'::jsonb) AS boat_config
     FROM boats
     WHERE owner_id = $1
     ORDER BY created_at ASC`,
    [userId]
  );
  res.json({ profile: profiles[0], boats });
});

// PATCH /api/auth/profile (Update Alias & Geocoded Hometown)
router.patch('/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  const { alias, hometown, homeLat, homeLon } = req.body;
  const parsedLat = typeof homeLat === 'number' && Number.isFinite(homeLat) ? homeLat : null;
  const parsedLon = typeof homeLon === 'number' && Number.isFinite(homeLon) ? homeLon : null;

  const rows = await query(
    `UPDATE profiles SET
       alias = COALESCE($1, alias),
       hometown = COALESCE($2, hometown),
       home_lat = COALESCE($3, home_lat),
       home_lon = COALESCE($4, home_lon),
       updated_at = now()
     WHERE user_id = $5
     RETURNING user_id, username, alias, hometown, home_lat, home_lon`,
    [alias?.trim() || null, hometown?.trim() || null, parsedLat, parsedLon, req.user!.userId]
  );
  res.json({ profile: rows[0] });
});

// POST /api/auth/boats (Add a new RC Sailboat)
router.post('/boats', requireAuth, async (req: AuthRequest, res: Response) => {
  const { boatName, hullColor, mdnsHost, boatConfig } = req.body;
  if (!boatName) {
    res.status(400).json({ error: 'Boat name is required.' });
    return;
  }
  await query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS boat_config JSONB DEFAULT '{}'::jsonb`);
  const rows = await query(
    `INSERT INTO boats (owner_id, boat_name, hull_color, mdns_host, boat_config)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
    [
      req.user!.userId,
      boatName.trim(),
      hullColor || '#00E5FF',
      mdnsHost?.trim() || null,
      JSON.stringify(boatConfig || {}),
    ]
  );
  res.status(201).json(rows[0]);
});

// PATCH /api/auth/boats/:boatId (Save Boat Color, Boat Settings & Simulation Parameters)
router.patch('/boats/:boatId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { boatName, hullColor, boatConfig } = req.body;
  await query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS boat_config JSONB DEFAULT '{}'::jsonb`);
  const rows = await query(
    `UPDATE boats SET
       boat_name = COALESCE($1, boat_name),
       hull_color = COALESCE($2, hull_color),
       boat_config = COALESCE($3::jsonb, boat_config)
     WHERE id = $4 AND owner_id = $5
     RETURNING *`,
    [
      boatName ? String(boatName).trim() : null,
      hullColor || null,
      boatConfig ? JSON.stringify(boatConfig) : null,
      req.params.boatId,
      req.user!.userId,
    ]
  );
  if (rows.length === 0) {
    res.status(404).json({ error: 'Boat not found.' });
    return;
  }
  res.json(rows[0]);
});

// DELETE /api/auth/boats/:boatId
router.delete('/boats/:boatId', requireAuth, async (req: AuthRequest, res: Response) => {
  const rows = await query(`DELETE FROM boats WHERE id = $1 AND owner_id = $2 RETURNING id`, [req.params.boatId, req.user!.userId]);
  if (rows.length === 0) {
    res.status(404).json({ error: 'Boat not found.' });
    return;
  }
  res.json({ deleted: true });
});


// POST /api/auth/forgot-password — Send username + unique single-use reset link
router.post('/forgot-password', authLimiter, async (req, res: Response) => {
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!email) {
    res.status(400).json({ error: 'E-mail address is required.' });
    return;
  }

  // Ensure reset columns exist without requiring manual SQL migration
  await query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS reset_token_hash TEXT,
      ADD COLUMN IF NOT EXISTS reset_expires_at TIMESTAMPTZ
  `);

  const rows = await query<{ id: string; email: string; username: string; alias: string }>(
    `SELECT u.id, u.email, p.username, p.alias
     FROM users u
     JOIN profiles p ON p.user_id = u.id
     WHERE u.email = $1`,
    [email]
  );

  // Always return 200 to prevent account enumeration
  if (rows.length > 0) {
    const user = rows[0];
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashOtp(rawToken);

    await query(
      `UPDATE users
       SET reset_token_hash = $1, reset_expires_at = now() + INTERVAL '30 minutes'
       WHERE id = $2`,
      [tokenHash, user.id]
    );

    const resetUrl = `${getPublicSiteBaseUrl()}/?reset_token=${rawToken}`;

    await sendPasswordResetEmail(user.email, user.alias, user.username, resetUrl);
  }

  res.json({ message: 'If that e-mail is registered, your username and password reset link have been sent.' });
});

// POST /api/auth/reset-password — Verify unique token and update password
router.post('/reset-password', authLimiter, async (req, res: Response) => {
  const token = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.newPassword || '');

  if (!token || newPassword.length < 6) {
    res.status(400).json({ error: 'Valid reset token and a new password (min 6 characters) are required.' });
    return;
  }

  await query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS reset_token_hash TEXT,
      ADD COLUMN IF NOT EXISTS reset_expires_at TIMESTAMPTZ
  `);

  const tokenHash = hashOtp(token);
  const users = await query<{ id: string }>(
    `SELECT id FROM users
     WHERE reset_token_hash = $1 AND reset_expires_at > now()`,
    [tokenHash]
  );

  if (users.length === 0) {
    res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
    return;
  }

  const passwordHash = await argon2.hash(newPassword);
  await query(
    `UPDATE users
     SET password_hash = $1, reset_token_hash = NULL, reset_expires_at = NULL, is_verified = true, token_version = COALESCE(token_version, 1) + 1
     WHERE id = $2`,
    [passwordHash, users[0].id]
  );

  res.json({ message: 'Password updated! You can now log in with your new password.' });
});



// POST /api/auth/change-password — Authenticated password change
router.post('/change-password', requireAuth, async (req: AuthRequest, res: Response) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');

  if (!currentPassword || newPassword.length < 6) {
    res.status(400).json({ error: 'Current password and a new password (min 6 characters) are required.' });
    return;
  }

  const rows = await query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1',
    [req.user!.userId]
  );
  if (rows.length === 0 || !(await argon2.verify(rows[0].password_hash, currentPassword))) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const newHash = await argon2.hash(newPassword);
  await query('UPDATE users SET password_hash = $1, token_version = COALESCE(token_version, 1) + 1 WHERE id = $2', [newHash, req.user!.userId]);
  res.json({ message: 'Password updated successfully.' });
});

// DELETE /api/auth/me — Permanently delete logged-in skipper account
router.delete('/me', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM sailing_groups WHERE owner_id = $1', [userId]);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
    res.json({ deleted: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to delete user account.' });
  } finally {
    client.release();
  }
});

setInterval(() => {
  query("DELETE FROM users WHERE is_verified = false AND created_at < NOW() - INTERVAL '24 hours'").catch(() => {});
}, 60 * 60 * 1000).unref();

export default router;
