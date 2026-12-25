/**
 * Timestamp formatting/parsing, interval math, and safe filename utilities.
 */

export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function parseTime(input) {
  if (typeof input === 'number' && Number.isFinite(input) && input >= 0) return input;
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const val = Number(raw);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = raw.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    return s < 60 ? m * 60 + s : null;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    return m < 60 && s < 60 ? h * 3600 + m * 60 + s : null;
  }
  return null;
}

export function computeDuration(startSec, endSec) {
  const s = Number(startSec);
  const e = Number(endSec);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e <= s) return 0;
  return Number((e - s).toFixed(3));
}

export function sanitizeFilename(rawName, ext = 'mp4') {
  const cleanExt = String(ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  const base = String(rawName || 'clipsnap-export')
    .replace(/[^A-Za-z0-9._ -]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72)
    .replace(/^[._ ]+|[._ ]+$/g, '');
  const finalBase = base || 'clipsnap-export';
  return finalBase.toLowerCase().endsWith(`.${cleanExt}`) ? finalBase : `${finalBase}.${cleanExt}`;
}

export function isLocalBackendUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(String(url || '').trim());
}
