export function nowSeconds(): number {
  return performance.now() / 1000;
}

export function formatClockTimestamp(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0').slice(0, 2);
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function computeEqualPowerVolumes(crossfader: number): {
  volumeA: number;
  volumeB: number;
} {
  const t = Math.max(0, Math.min(1, crossfader));
  const angle = (t * Math.PI) / 2;
  const volumeA = Math.round(Math.cos(angle) * 100);
  const volumeB = Math.round(Math.sin(angle) * 100);
  return { volumeA, volumeB };
}
