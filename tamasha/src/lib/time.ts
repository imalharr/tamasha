const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const BARE_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;

export function parseTime(input: string | number): number | null {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input >= 0 ? input : null;
  }
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = trimmed.split(':');
  if (parts.length === 2) {
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (
      !Number.isInteger(mins) ||
      mins < 0 ||
      !Number.isFinite(secs) ||
      secs < 0 ||
      secs >= SECONDS_PER_MINUTE
    ) {
      return null;
    }
    return mins * SECONDS_PER_MINUTE + secs;
  }

  if (parts.length === 3) {
    const hrs = Number(parts[0]);
    const mins = Number(parts[1]);
    const secs = Number(parts[2]);
    if (
      !Number.isInteger(hrs) ||
      hrs < 0 ||
      !Number.isInteger(mins) ||
      mins < 0 ||
      mins >= SECONDS_PER_MINUTE ||
      !Number.isFinite(secs) ||
      secs < 0 ||
      secs >= SECONDS_PER_MINUTE
    ) {
      return null;
    }
    return hrs * SECONDS_PER_HOUR + mins * SECONDS_PER_MINUTE + secs;
  }

  return null;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / SECONDS_PER_MINUTE);
  const secs = totalSec % SECONDS_PER_MINUTE;
  const paddedSecs = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mins}:${paddedSecs}`;
}

export function formatDurationWords(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 minutes';
  const mins = Math.max(1, Math.round(seconds / SECONDS_PER_MINUTE));
  return mins === 1 ? '1 minute' : `${mins} minutes`;
}

export function parseYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (BARE_ID_PATTERN.test(trimmed)) {
    return trimmed;
  }

  try {
    const urlStr = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(urlStr);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');

    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0];
      if (seg && BARE_ID_PATTERN.test(seg)) return seg;
    }

    if (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com'
    ) {
      const vParam = url.searchParams.get('v');
      if (vParam && BARE_ID_PATTERN.test(vParam)) return vParam;

      const segments = url.pathname.split('/').filter(Boolean);
      if (
        (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'v') &&
        segments[1] &&
        BARE_ID_PATTERN.test(segments[1])
      ) {
        return segments[1];
      }
    }
  } catch {
    return null;
  }

  return null;
}
