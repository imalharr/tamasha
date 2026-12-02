import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

export const SESSION_COOKIE_NAME = 'tamasha_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export function getAuthSecrets(): {
  appPassword: string | null;
  sessionSecret: string | null;
} {
  const appPassword = process.env.APP_PASSWORD?.trim() || null;
  const sessionSecret = process.env.SESSION_SECRET?.trim() || null;
  return { appPassword, sessionSecret };
}

export function createSessionToken(secret: string, nowMs: number = Date.now()): string {
  const expiresAtSec = Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS;
  const payload = String(expiresAtSec);
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowMs: number = Date.now()
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, providedSig] = parts;
  const expSec = Number(expStr);
  if (!Number.isInteger(expSec) || expSec <= Math.floor(nowMs / 1000)) {
    return false;
  }
  const expectedSig = crypto.createHmac('sha256', secret).update(expStr).digest('hex');
  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function isRequestAuthorized(req: VercelRequest, res: VercelResponse): boolean {
  const { appPassword, sessionSecret } = getAuthSecrets();
  if (!appPassword || !sessionSecret) {
    console.error('[Tamasha Auth] Missing APP_PASSWORD or SESSION_SECRET environment variable.');
    res.status(500).json({ error: 'Server authentication is not configured.' });
    return false;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!verifySessionToken(token, sessionSecret)) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}
