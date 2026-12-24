import { formatLocalDate } from './currency';
import type { ExportFormat, TableOrTakeaway } from '../types';

export type ExportFolderCategory =
  | 'reports'
  | 'day_close'
  | 'orders'
  | 'slips';

export interface ExportPathSpec {
  category: ExportFolderCategory;
  subParts: string[];
  fileName: string;
}

export function sanitizePathSegment(raw: string, fallback = 'Item'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned || fallback;
}

export function formatReadableTime12h(d: Date = new Date()): string {
  const hours24 = d.getHours();
  const ampm = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  const hh = String(hours12).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}-${mm}${ampm}`;
}

export function formatServiceTag(
  tableOrTakeaway: TableOrTakeaway,
  tableNumber: string | null
): string {
  if (tableOrTakeaway === 'takeaway') return 'Parcel';
  const t = tableNumber?.trim();
  if (!t) return 'Dine-In';
  return sanitizePathSegment(`Table-${t}`, 'Table');
}

export function buildReportPathSpec(input: {
  kind: 'sales' | 'day_close' | 'full_ledger' | 'order';
  format: ExportFormat;
  startDate?: string;
  endDate?: string;
  orderNumber?: number;
  tableOrTakeaway?: TableOrTakeaway;
  tableNumber?: string | null;
  now?: Date;
}): ExportPathSpec {
  const now = input.now ?? new Date();
  const todayStr = formatLocalDate(now);
  const start = input.startDate || todayStr;
  const end = input.endDate || start;
  const yearMonth = end.slice(0, 7) || todayStr.slice(0, 7);
  const ext = input.format;

  if (input.kind === 'order' && input.orderNumber !== undefined) {
    const num = String(input.orderNumber).padStart(3, '0');
    const svc = formatServiceTag(
      input.tableOrTakeaway ?? 'table',
      input.tableNumber ?? null
    );
    return {
      category: 'orders',
      subParts: ['Orders', start],
      fileName: sanitizePathSegment(
        `Order-${num}_${svc}_${start}.${ext}`,
        `Order-${num}.${ext}`
      ),
    };
  }

  if (input.kind === 'day_close') {
    const rangeTag = start === end ? start : `${start}_to_${end}`;
    return {
      category: 'day_close',
      subParts: ['Day-Close', yearMonth],
      fileName: sanitizePathSegment(
        `Day-Close_${rangeTag}.${ext}`,
        `Day-Close_${todayStr}.${ext}`
      ),
    };
  }

  if (input.kind === 'full_ledger') {
    const t = formatReadableTime12h(now);
    return {
      category: 'reports',
      subParts: ['Reports', todayStr.slice(0, 7)],
      fileName: sanitizePathSegment(
        `Full-Ledger_${todayStr}_${t}.${ext}`,
        `Full-Ledger_${todayStr}.${ext}`
      ),
    };
  }

  const rangeTag = start === end ? start : `${start}_to_${end}`;
  return {
    category: 'reports',
    subParts: ['Reports', yearMonth],
    fileName: sanitizePathSegment(
      `Sales-Report_${rangeTag}.${ext}`,
      `Sales-Report_${todayStr}.${ext}`
    ),
  };
}

export function buildSlipPathSpec(input: {
  orderNumber: number;
  tableOrTakeaway: TableOrTakeaway;
  tableNumber: string | null;
  createdAtIso?: string;
}): ExportPathSpec {
  const dt = input.createdAtIso ? new Date(input.createdAtIso) : new Date();
  const dateStr = Number.isNaN(dt.getTime())
    ? formatLocalDate(new Date())
    : formatLocalDate(dt);
  const num = String(input.orderNumber).padStart(3, '0');
  const svc = formatServiceTag(input.tableOrTakeaway, input.tableNumber);
  return {
    category: 'slips',
    subParts: ['Slips', dateStr],
    fileName: sanitizePathSegment(
      `Slip_Order-${num}_${svc}.pdf`,
      `Slip_Order-${num}.pdf`
    ),
  };
}

export function buildBackupFilename(input: {
  kind: 'auto' | 'manual' | 'day_close' | 'pre_update';
  now?: Date;
  fromVersion?: string;
  toVersion?: string;
}): string {
  const now = input.now ?? new Date();
  const dateStr = formatLocalDate(now);
  const time12h = formatReadableTime12h(now);

  if (input.kind === 'pre_update') {
    const from = sanitizePathSegment(input.fromVersion ?? '0', '0');
    const to = sanitizePathSegment(input.toVersion ?? '1', '1');
    return `Pre-Update_v${from}_to_v${to}_${dateStr}_${time12h}.db`;
  }
  if (input.kind === 'day_close') {
    return `Day-Close-Backup_${dateStr}_${time12h}.db`;
  }
  if (input.kind === 'manual') {
    return `Manual-Backup_${dateStr}_${time12h}.db`;
  }
  return `Auto-Backup_${dateStr}_${time12h}.db`;
}
