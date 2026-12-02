import type { VercelRequest, VercelResponse } from '@vercel/node';
import { SESSION_COOKIE_NAME } from './_auth.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const clearCookie = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
  ].join('; ');

  res.setHeader('Set-Cookie', clearCookie);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).json({ ok: true });
}
