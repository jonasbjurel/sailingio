import { Router, Response } from 'express';
import crypto from 'crypto';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { query, pool } from '../db.js';
import { sendOtpEmail } from '../mailer.js';
import { AuthRequest, requireAuth, signToken } from '../middleware/auth.js';

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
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

  const users = await query(
    `SELECT id, email, otp_hash, otp_expires_at FROM users WHERE email = $1`,
    [email.toLowerCase().trim()]
  );

  if (users.length === 0) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  const user = users[0];
  if (!user.otp_hash || new Date(user.otp_expires_at) < new Date() || user.otp_hash !== hashOtp(code.trim())) {
    res.status(400).json({ error: 'Invalid or expired verification code.' });
    return;
  }

  await query(`UPDATE users SET is_verified = true, otp_hash = NULL, otp_expires_at = NULL WHERE id = $1`, [user.id]);
  const token = signToken({ userId: user.id, email: user.email });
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
    `SELECT u.id, u.email, u.password_hash, u.is_verified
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

  const token = signToken({ userId: rows[0].id, email: rows[0].email });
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
  const boats = await query(
    `SELECT id, boat_name, hull_color, mdns_host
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
  const { boatName, hullColor, mdnsHost } = req.body;
  if (!boatName) {
    res.status(400).json({ error: 'Boat name is required.' });
    return;
  }
  const rows = await query(
    `INSERT INTO boats (owner_id, boat_name, hull_color, mdns_host) VALUES ($1, $2, $3, $4) RETURNING *`,
    [req.user!.userId, boatName.trim(), hullColor || '#00E5FF', mdnsHost?.trim() || null]
  );
  res.status(201).json(rows[0]);
});

// DELETE /api/auth/boats/:boatId
router.delete('/boats/:boatId', requireAuth, async (req: AuthRequest, res: Response) => {
  await query(`DELETE FROM boats WHERE id = $1 AND owner_id = $2`, [req.params.boatId, req.user!.userId]);
  res.json({ deleted: true });
});

export default router;
