export function formatCurrency(minorUnits: number, symbol: string): string {
  const neg = minorUnits < 0;
  const abs = Math.abs(minorUnits);
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  const majorStr = withThousands(String(major));
  const minorStr = String(minor).padStart(2, '0');
  return `${neg ? '-' : ''}${symbol}${majorStr}.${minorStr}`;
}

export function formatPlainMinor(minorUnits: number): string {
  const neg = minorUnits < 0;
  const abs = Math.abs(minorUnits);
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  return `${neg ? '-' : ''}${major}.${String(minor).padStart(2, '0')}`;
}

export function parseToMinor(raw: string): number | null {
  const cleaned = raw.trim().replaceAll(',', '');
  if (!cleaned) return null;
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!match) return null;
  const major = Number(match[1]);
  const frac = (match[2] ?? '').padEnd(2, '0');
  const minor = Number(frac);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return major * 100 + minor;
}

function withThousands(digits: string): string {
  if (digits.length <= 3) return digits;
  let out = '';
  let count = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    out = digits[i] + out;
    count++;
    if (count % 3 === 0 && i !== 0) {
      out = ',' + out;
    }
  }
  return out;
}

export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function formatLocalDate(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDisplayDate(input: Date | string): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    const [y, m, d] = input.trim().split('-');
    return `${d}-${m}-${y}`;
  }
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) return String(input);
  const y = String(dt.getFullYear()).padStart(4, '0');
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${day}-${m}-${y}`;
}

export function formatLocalDateTime(isoUtc: string): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return isoUtc;
  const d = formatDisplayDate(dt);
  const h = String(dt.getHours()).padStart(2, '0');
  const m = String(dt.getMinutes()).padStart(2, '0');
  return `${d} ${h}:${m}`;
}

export function formatCompactStampMillis(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${y}${m}${day}_${h}${min}${s}_${ms}`;
}

export function formatDateDashStampMillis(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${y}-${m}-${day}_${h}${min}${s}_${ms}`;
}

export function formatRelative(isoUtc: string, now: Date = new Date()): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return '';
  const diffMs = now.getTime() - dt.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (
    diffHrs < 24 &&
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate()
  ) {
    return `${diffHrs}h ago`;
  }
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (
    dt.getFullYear() === yest.getFullYear() &&
    dt.getMonth() === yest.getMonth() &&
    dt.getDate() === yest.getDate()
  ) {
    return 'Yesterday';
  }
  return formatDisplayDate(dt);
}

export function localRangeToUtcBounds(
  fromDateStr: string,
  toDateStr: string
): [string, string] {
  const [fy, fm, fd] = fromDateStr.split('-').map(Number);
  const [ty, tm, td] = toDateStr.split('-').map(Number);
  const start = new Date(fy, fm - 1, fd, 0, 0, 0, 0);
  const endExcl = new Date(ty, tm - 1, td + 1, 0, 0, 0, 0);
  return [start.toISOString(), endExcl.toISOString()];
}

export function capTileOrderNumber(orderNumber: number): string {
  const s = String(orderNumber);
  if (s.length <= 5) return s;
  return `${s.slice(0, 5)}...`;
}
