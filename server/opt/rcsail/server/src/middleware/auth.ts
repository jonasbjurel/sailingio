import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { query } from '../db.js';

function getJwtSecret(): string {
  const s = (process.env.JWT_SECRET || '').trim();
  if (!s || s.length < 32) {
    throw new Error('JWT_SECRET is missing or shorter than 32 characters');
  }
  return s;
}

export interface AuthPayload {
  userId: string;
  email: string;
  tv?: number;
}

export interface AuthRequest extends Request {
  user?: AuthPayload;
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign({ ...payload, tv: payload.tv ?? 1 }, getJwtSecret(), { expiresIn: '30d' });
}

export function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, getJwtSecret()) as AuthPayload;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }
  try {
    const decoded = verifyToken(header.slice(7));
    const rows = await query<{ token_version: number }>(
      'SELECT COALESCE(token_version, 1) AS token_version FROM users WHERE id = $1',
      [decoded.userId]
    );
    if (rows.length === 0 || (decoded.tv ?? 1) !== rows[0].token_version) {
      res.status(401).json({ error: 'Session revoked or expired. Please log in again.' });
      return;
    }
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}
