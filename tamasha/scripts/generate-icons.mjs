import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const publicDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(publicDir, { recursive: true });

function makeTIconSvg(size, isMaskable) {
  const scale = isMaskable ? 0.62 : 0.76;
  const groupTransform = `translate(${size / 2}, ${size / 2}) scale(${scale}) translate(-100, -100)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="#0D0B12"/>
  <g transform="${groupTransform}">
    <path d="M36 28 H164 V58 H117 V172 H83 V58 H36 Z" fill="#F0771F"/>
  </g>
</svg>`;
}

const targets = [
  { name: 'icon-192.png', size: 192, maskable: false },
  { name: 'icon-512.png', size: 512, maskable: false },
  { name: 'icon-maskable-192.png', size: 192, maskable: true },
  { name: 'icon-maskable-512.png', size: 512, maskable: true },
  { name: 'apple-touch-icon.png', size: 180, maskable: false },
];

for (const t of targets) {
  const svgBuffer = Buffer.from(makeTIconSvg(t.size, t.maskable));
  const outPath = path.join(publicDir, t.name);
  await sharp(svgBuffer).png().toFile(outPath);
  console.log(`Generated ${t.name} (${t.size}x${t.size}, maskable=${t.maskable})`);
}
