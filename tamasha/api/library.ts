import fs from 'node:fs';
import path from 'node:path';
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

  const libraryPath = path.join(process.cwd(), 'data', 'library.json');
  try {
    const raw = fs.readFileSync(libraryPath, 'utf8');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(raw);
  } catch (err) {
    console.error('[Tamasha Library API] Failed to read data/library.json:', err);
    res.status(500).json({ error: 'Failed to read data/library.json on server.' });
  }
}
