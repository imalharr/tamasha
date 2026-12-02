import fs from 'node:fs';
import path from 'node:path';

const sourcePath = path.resolve(process.cwd(), '..', 'tamasha-library', 'out', 'library.json');
const destDir = path.resolve(process.cwd(), 'data');
const destPath = path.join(destDir, 'library.json');

if (!fs.existsSync(sourcePath)) {
  console.error(`[library:update] Source file not found at: ${sourcePath}`);
  process.exit(1);
}

const rawText = fs.readFileSync(sourcePath, 'utf8');
let parsed;
try {
  parsed = JSON.parse(rawText);
} catch (err) {
  console.error('[library:update] Failed to parse source JSON:', err);
  process.exit(1);
}

if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tracks)) {
  console.error('[library:update] Invalid library.json: missing "tracks" array.');
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(sourcePath, destPath);

console.log(
  `[library:update] Copied to data/library.json | Tracks: ${parsed.tracks.length} | generated_at: ${parsed.generated_at ?? 'unknown'}`
);
