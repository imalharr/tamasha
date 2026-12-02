import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isRequestAuthorized } from './_auth.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'private, no-store');
  if (!isRequestAuthorized(req, res)) {
    return;
  }

  res.status(200).json({ authenticated: true });
}
