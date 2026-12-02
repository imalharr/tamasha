import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  createSessionToken,
  getAuthSecrets,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
} from './_auth.js';

const WRONG_PASSWORD_DELAY_MS = 600;

function comparePasswordsSafe(provided: string, expected: string): boolean {
  const hashProvided = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashExpected = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const equalDigest = crypto.timingSafeEqual(hashProvided, hashExpected);
  return equalDigest && provided.length === expected.length;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { appPassword, sessionSecret } = getAuthSecrets();
  if (!appPassword || !sessionSecret) {
    console.error('[Tamasha Login] Missing APP_PASSWORD or SESSION_SECRET environment variable.');
    res.status(500).json({ error: 'Server authentication is not configured.' });
    return;
  }

  const body =
    typeof req.body === 'string'
      ? (JSON.parse(req.body || '{}') as { password?: unknown })
      : ((req.body ?? {}) as { password?: unknown });

  const password = typeof body.password === 'string' ? body.password : '';

  if (!comparePasswordsSafe(password, appPassword)) {
    await new Promise<void>((resolve) => setTimeout(resolve, WRONG_PASSWORD_DELAY_MS));
    res.status(401).json({ error: 'Wrong password.' });
    return;
  }

  const token = createSessionToken(sessionSecret);
  const cookieValue = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
  ].join('; ');

  res.setHeader('Set-Cookie', cookieValue);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).json({ ok: true });
}
