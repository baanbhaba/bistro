import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import qrcode from 'qrcode-generator';
import {
  formatCurrency,
  formatLocalDateTime,
  formatPlainMinor,
  nowUtcIso,
} from '../core/currency';
import { buildUpiPaymentUri, renderQrSvgString } from '../core/qr';
import { getDesktopApi } from '../core/desktopBridge';
import { encodeSlipOrderCode } from '../core/orderCode';
import type { EscPosSlipPayload } from '../vite-env.d';
import type {
  AppSettings,
  BillDetail,
  BillStatus,
  KotBatch,
  OrderChannel,
  PaymentMethod,
  ShiftSummary,
} from '../types';

function formatStatusLabel(status: BillStatus): string {
  switch (status) {
    case 'open':
      return 'Open';
    case 'sent':
      return 'Sent';
    case 'paid':
      return 'Paid';
    case 'void':
      return 'Void';
  }
}

function formatServiceType(type: 'table' | 'takeaway'): string {
  return type === 'table' ? 'Dine-In' : 'Parcel';
}

function formatMethodLabel(method: PaymentMethod): string {
  return method.charAt(0).toUpperCase() + method.slice(1);
}

export const CSV_HEADERS = [
  'Order #',
  'Status',
  'Service Type',
  'Table #',
  'Opened At',
  'Section',
  'Section Label',
  'Section Subtotal',
  'Dish',
  'Qty',
  'Unit Price',
  'Extras',
  'Line Total',
  'Item Notes',
  'Payment Summary',
  'Amount Paid',
];

function csvEscape(val: string): string {
  if (
    val.includes(',') ||
    val.includes('"') ||
    val.includes('\n') ||
    val.includes('\r')
  ) {
    return `"${val.replaceAll('"', '""')}"`;
  }
  return val;
}

export function generateCsv(
  bills: BillDetail[],
  includeNodeSubtotals = true
): string {
  const lines: string[] = [CSV_HEADERS.map(csvEscape).join(',')];
  for (const detail of bills) {
    const b = detail.bill;
    const paySummary = detail.payments
      .map((p) => `${formatMethodLabel(p.method)} ${formatPlainMinor(p.amountMinor)}`)
      .join('; ');
    for (const node of detail.flatNodes) {
      for (const line of node.lines) {
        const extrasSummary = line.extras
          .map(
            (ex) =>
              `${ex.extraName} x${ex.qty} (${formatPlainMinor(ex.priceMinor)})`
          )
          .join('; ');
        const row = [
          `#${b.orderNumber}`,
          formatStatusLabel(b.status),
          formatServiceType(b.tableOrTakeaway),
          b.tableNumber ?? '',
          formatLocalDateTime(b.createdAt),
          node.nodePath,
          node.node.label,
          includeNodeSubtotals ? formatPlainMinor(node.subtreeSubtotalMinor) : '',
          line.itemName,
          String(line.qty),
          formatPlainMinor(line.unitPriceMinor),
          extrasSummary,
          formatPlainMinor(line.lineTotalMinor),
          line.notes ?? '',
          paySummary || 'Unpaid',
          formatPlainMinor(detail.paidSoFarMinor),
        ];
        lines.push(row.map(csvEscape).join(','));
      }
    }
  }
  return lines.join('\n') + '\n';
}

export async function generateXlsxBytes(
  bills: BillDetail[],
  _includeNodeSubtotals = true
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Summary', {
    views: [{ state: 'frozen', ySplit: 2 }],
  });

  const CURRENCY_FMT = '#,##0.00';
  const INT_FMT = '#,##0';
  const THIN_BORDER: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  };
  const HEADER_FILL: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' },
  };
  const BANNER_FILL: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF111827' },
  };
  const ZEBRA_FILL: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF8FAFC' },
  };
  const SECTION_FILL: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE2E8F0' },
  };

  // Compute summary metrics once
  const methodTotals = new Map<PaymentMethod, { count: number; minor: number }>();
  const channelTotals = new Map<OrderChannel, { count: number; minor: number }>([
    ['dine_in', { count: 0, minor: 0 }],
    ['takeaway', { count: 0, minor: 0 }],
    ['delivery', { count: 0, minor: 0 }],
    ['zomato', { count: 0, minor: 0 }],
    ['swiggy', { count: 0, minor: 0 }],
  ]);
  const tableTotals = new Map<string, { count: number; minor: number }>();
  const dishTotals = new Map<string, { qty: number; minor: number }>();
  const distinctTables = new Set<string>();

  let nonVoidCount = 0;
  let paidCount = 0;
  let voidCount = 0;
  let unpaidCount = 0;
  let revenueMinor = 0;
  let collectedMinor = 0;
  let unpaidMinor = 0;
  let discountTotalMinor = 0;
  let chargeTotalMinor = 0;
  let subtotalTotalMinor = 0;
  let dishesSold = 0;

  for (const detail of bills) {
    const b = detail.bill;
    collectedMinor += detail.paidSoFarMinor;
    const chEntry = channelTotals.get(b.channel)!;
    chEntry.count += 1;

    if (b.status === 'void') {
      voidCount++;
    } else {
      nonVoidCount++;
      if (b.status === 'paid') paidCount++;
      else {
        unpaidCount++;
        unpaidMinor += Math.max(0, b.totalMinor - detail.paidSoFarMinor);
      }
      subtotalTotalMinor += b.subtotalMinor;
      discountTotalMinor += b.discountMinor;
      chargeTotalMinor += b.extraChargeMinor;
      revenueMinor += b.totalMinor;
      chEntry.minor += b.totalMinor;
      for (const l of detail.flatLines) {
        dishesSold += l.qty;
        const dPrev = dishTotals.get(l.itemName) ?? { qty: 0, minor: 0 };
        dishTotals.set(l.itemName, {
          qty: dPrev.qty + l.qty,
          minor: dPrev.minor + l.lineTotalMinor,
        });
      }
    }

    if (b.tableOrTakeaway === 'table' && b.tableNumber && b.tableNumber.trim()) {
      distinctTables.add(b.tableNumber.trim().toLowerCase());
    }

    const tblKey =
      b.tableOrTakeaway === 'takeaway'
        ? 'Parcel'
        : b.tableNumber && b.tableNumber.trim()
          ? `Table ${b.tableNumber.trim()}`
          : 'Dine-In (No Table #)';
    const prevTbl = tableTotals.get(tblKey) ?? { count: 0, minor: 0 };
    tableTotals.set(tblKey, {
      count: prevTbl.count + 1,
      minor: prevTbl.minor + (b.status === 'void' ? 0 : b.totalMinor),
    });

    for (const p of detail.payments) {
      const prevM = methodTotals.get(p.method) ?? { count: 0, minor: 0 };
      methodTotals.set(p.method, {
        count: prevM.count + 1,
        minor: prevM.minor + p.amountMinor,
      });
    }
  }

  const avgOrderMinor =
    nonVoidCount > 0 ? Math.round(revenueMinor / nonVoidCount) : 0;

  // Row 1: Top Title Banner
  const titleRow = ws.addRow([
    `Bistro Sales & Orders Report — Generated ${formatLocalDateTime(nowUtcIso())}`,
  ]);
  ws.mergeCells(1, 1, 1, 13);
  titleRow.height = 28;
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  titleRow.getCell(1).fill = BANNER_FILL;
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 2: Key Metrics Strip
  const kpiHdr = ws.addRow([
    'Total Orders',
    'Paid Orders',
    'Unpaid Orders',
    'Void Orders',
    'Dishes Sold',
    'Tables Served',
    'Net Sales',
    'Collected',
    'Balance Due',
    'Avg Ticket',
    'Discounts',
    'Extra Charges',
    '',
  ]);
  kpiHdr.height = 20;
  kpiHdr.eachCell((cell, col) => {
    if (col <= 12) {
      cell.font = { bold: true, size: 9.5, color: { argb: 'FF475569' } };
      cell.fill = HEADER_FILL;
      cell.border = THIN_BORDER;
      cell.alignment = { horizontal: col >= 7 ? 'right' : 'center', vertical: 'middle' };
    }
  });

  const kpiVals = ws.addRow([
    bills.length,
    paidCount,
    unpaidCount,
    voidCount,
    dishesSold,
    distinctTables.size,
    revenueMinor / 100,
    collectedMinor / 100,
    unpaidMinor / 100,
    avgOrderMinor / 100,
    discountTotalMinor / 100,
    chargeTotalMinor / 100,
    '',
  ]);
  kpiVals.height = 24;
  kpiVals.eachCell((cell, col) => {
    if (col <= 12) {
      cell.font = { bold: true, size: 11, color: { argb: 'FF111827' } };
      cell.border = THIN_BORDER;
      cell.alignment = { horizontal: col >= 7 ? 'right' : 'center', vertical: 'middle' };
      cell.numFmt = col >= 7 ? CURRENCY_FMT : INT_FMT;
    }
  });

  ws.addRow([]);

  // Side-by-side summary section: Payment Breakdown (Cols 1-3) + Channels (Cols 5-7) + By Table (Cols 9-11)
  const payRowsList: Array<[string, number, number]> = [
    ...(['cash', 'online', 'zomato', 'swiggy', 'other'] as PaymentMethod[]).map(
      (m): [string, number, number] => {
        const v = methodTotals.get(m) ?? { count: 0, minor: 0 };
        return [
          m === 'online' ? 'Online / UPI' : formatMethodLabel(m),
          v.count,
          v.minor / 100,
        ];
      }
    ),
    ['Unpaid Balance', unpaidCount, unpaidMinor / 100],
  ];

  const chanRowsList: Array<[string, number, number]> = [
    ['Dine-In', channelTotals.get('dine_in')!.count, channelTotals.get('dine_in')!.minor / 100],
    ['Parcel', channelTotals.get('takeaway')!.count, channelTotals.get('takeaway')!.minor / 100],
    ['Direct Delivery', channelTotals.get('delivery')!.count, channelTotals.get('delivery')!.minor / 100],
    ['Zomato', channelTotals.get('zomato')!.count, channelTotals.get('zomato')!.minor / 100],
    ['Swiggy', channelTotals.get('swiggy')!.count, channelTotals.get('swiggy')!.minor / 100],
  ];

  const tblRowsList: Array<[string, number, number]> = [...tableTotals.keys()]
    .sort()
    .map((tbl) => {
      const v = tableTotals.get(tbl)!;
      return [tbl, v.count, v.minor / 100];
    });

  const sumHdrRow = ws.addRow([
    'Payment Method',
    'Txns',
    'Amount',
    '',
    'Service / Channel',
    'Orders',
    'Total',
    '',
    'By Table / Type',
    'Orders',
    'Total',
  ]);
  sumHdrRow.height = 20;
  for (const colIdx of [1, 2, 3, 5, 6, 7, 9, 10, 11]) {
    const c = sumHdrRow.getCell(colIdx);
    c.font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    c.fill = SECTION_FILL;
    c.border = THIN_BORDER;
    c.alignment = {
      horizontal: colIdx === 1 || colIdx === 5 || colIdx === 9 ? 'left' : 'right',
      vertical: 'middle',
    };
  }

  const maxSummaryLen = Math.max(
    payRowsList.length,
    chanRowsList.length,
    tblRowsList.length
  );
  for (let i = 0; i < maxSummaryLen; i++) {
    const p = payRowsList[i];
    const ch = chanRowsList[i];
    const tb = tblRowsList[i];
    const r = ws.addRow([
      p ? p[0] : '',
      p ? p[1] : '',
      p ? p[2] : '',
      '',
      ch ? ch[0] : '',
      ch ? ch[1] : '',
      ch ? ch[2] : '',
      '',
      tb ? tb[0] : '',
      tb ? tb[1] : '',
      tb ? tb[2] : '',
    ]);
    for (const [startCol, data] of [
      [1, p],
      [5, ch],
      [9, tb],
    ] as const) {
      if (!data) continue;
      const cName = r.getCell(startCol);
      const cCnt = r.getCell(startCol + 1);
      const cAmt = r.getCell(startCol + 2);
      for (const cell of [cName, cCnt, cAmt]) {
        cell.border = THIN_BORDER;
        if (i % 2 === 1) cell.fill = ZEBRA_FILL;
      }
      cCnt.numFmt = INT_FMT;
      cCnt.alignment = { horizontal: 'right' };
      cAmt.numFmt = CURRENCY_FMT;
      cAmt.font = { bold: true };
      cAmt.alignment = { horizontal: 'right' };
    }
  }

  ws.addRow([]);

  // Main Table: 1 Row = 1 Order (clean totals with zero double-counting)
  const ordersBanner = ws.addRow([`ORDERS LEDGER (${bills.length} Orders)`]);
  ordersBanner.height = 22;
  ws.mergeCells(ordersBanner.number, 1, ordersBanner.number, 13);
  ordersBanner.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
  ordersBanner.getCell(1).fill = SECTION_FILL;
  ordersBanner.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

  const ordHeader = ws.addRow([
    'Slip #',
    'Order #',
    'Opened At',
    'Channel',
    'Table #',
    'Status',
    'Items Ordered',
    'Subtotal',
    'Discount',
    'Charge',
    'Order Total',
    'Payment',
    'Amount Paid',
  ]);
  ordHeader.height = 22;
  ordHeader.eachCell((cell, col) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    cell.fill = HEADER_FILL;
    cell.border = THIN_BORDER;
    cell.alignment = {
      horizontal: col >= 8 && col !== 12 ? 'right' : 'left',
      vertical: 'middle',
    };
  });

  const ordStartRow = ordHeader.number + 1;

  for (let idx = 0; idx < bills.length; idx++) {
    const detail = bills[idx];
    const b = detail.bill;
    const slipCode = encodeSlipOrderCode(b.orderNumber);
    const chLabel =
      b.channel === 'dine_in'
        ? 'Dine-In'
        : b.channel === 'takeaway'
          ? 'Parcel'
          : b.channel === 'delivery'
            ? 'Direct Delivery'
            : formatMethodLabel(b.channel);
    const itemsText =
      detail.flatLines.length === 0
        ? '(No items)'
        : detail.flatLines
            .map((l) => {
              const ex =
                l.extras.length > 0
                  ? ` (+${l.extras.map((e) => e.extraName).join(', ')})`
                  : '';
              return `${l.qty}x ${l.itemName}${ex}`;
            })
            .join(', ');
    const payMethods =
      b.status === 'void'
        ? 'Voided'
        : detail.payments.length === 0
          ? 'Unpaid'
          : detail.payments
              .map(
                (p) =>
                  `${p.method === 'online' ? 'Online' : formatMethodLabel(p.method)} ${formatPlainMinor(p.amountMinor)}`
              )
              .join('; ');

    const r = ws.addRow([
      slipCode,
      b.orderNumber,
      formatLocalDateTime(b.createdAt),
      chLabel,
      b.tableNumber ?? '',
      formatStatusLabel(b.status),
      itemsText,
      b.subtotalMinor / 100,
      b.discountMinor / 100,
      b.extraChargeMinor / 100,
      b.totalMinor / 100,
      payMethods,
      detail.paidSoFarMinor / 100,
    ]);
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      if (idx % 2 === 1) cell.fill = ZEBRA_FILL;
      if (col >= 8 && col !== 12) {
        cell.numFmt = CURRENCY_FMT;
        cell.alignment = { horizontal: 'right', vertical: 'top' };
      } else {
        cell.alignment = { horizontal: 'left', vertical: 'top', wrapText: col === 7 };
      }
      if (col === 1 || col === 11) cell.font = { bold: true };
      if (col === 6) {
        if (b.status === 'paid') {
          cell.font = { bold: true, color: { argb: 'FF15803D' } };
        } else if (b.status === 'void') {
          cell.font = { bold: true, color: { argb: 'FFB91C1C' } };
        } else {
          cell.font = { bold: true, color: { argb: 'FFB45309' } };
        }
      }
    });
  }

  const ordEndRow = Math.max(ordStartRow, ws.lastRow!.number);
  if (bills.length > 0) {
    const totalsRow = ws.addRow([
      'TOTAL',
      bills.length,
      '',
      '',
      '',
      '',
      `${dishesSold} dishes`,
      { formula: `SUM(H${ordStartRow}:H${ordEndRow})`, result: subtotalTotalMinor / 100 },
      { formula: `SUM(I${ordStartRow}:I${ordEndRow})`, result: discountTotalMinor / 100 },
      { formula: `SUM(J${ordStartRow}:J${ordEndRow})`, result: chargeTotalMinor / 100 },
      { formula: `SUM(K${ordStartRow}:K${ordEndRow})`, result: revenueMinor / 100 },
      '',
      { formula: `SUM(M${ordStartRow}:M${ordEndRow})`, result: collectedMinor / 100 },
    ]);
    totalsRow.height = 22;
    totalsRow.eachCell((cell, col) => {
      cell.fill = HEADER_FILL;
      cell.font = { bold: true, color: { argb: 'FF0F172A' } };
      cell.border = THIN_BORDER;
      if (col >= 8 && col !== 12) {
        cell.numFmt = CURRENCY_FMT;
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { vertical: 'middle' };
      }
    });
  }

  ws.addRow([]);

  // Secondary Reference Section (on the same sheet): Dish Sales Breakdown
  const sortedDishes = [...dishTotals.entries()].sort((a, b) =>
    b[1].qty !== a[1].qty ? b[1].qty - a[1].qty : b[1].minor - a[1].minor
  );
  if (sortedDishes.length > 0) {
    const dishBanner = ws.addRow([`DISHES SOLD SUMMARY (${sortedDishes.length} Items)`]);
    dishBanner.height = 20;
    ws.mergeCells(dishBanner.number, 1, dishBanner.number, 4);
    dishBanner.getCell(1).font = { bold: true, size: 10.5, color: { argb: 'FF0F172A' } };
    dishBanner.getCell(1).fill = SECTION_FILL;

    const dishHdr = ws.addRow(['Dish Ordered', 'Qty Sold', 'Revenue', 'Share %']);
    dishHdr.eachCell((cell, col) => {
      cell.font = { bold: true, size: 9.5 };
      cell.fill = HEADER_FILL;
      cell.border = THIN_BORDER;
      cell.alignment = { horizontal: col === 1 ? 'left' : 'right' };
    });
    for (let i = 0; i < sortedDishes.length; i++) {
      const [name, st] = sortedDishes[i];
      const share = revenueMinor > 0 ? st.minor / revenueMinor : 0;
      const r = ws.addRow([name, st.qty, st.minor / 100, share]);
      r.eachCell((cell, col) => {
        cell.border = THIN_BORDER;
        if (i % 2 === 1) cell.fill = ZEBRA_FILL;
        if (col === 2) cell.numFmt = INT_FMT;
        if (col === 3) cell.numFmt = CURRENCY_FMT;
        if (col === 4) cell.numFmt = '0.0%';
        cell.alignment = { horizontal: col === 1 ? 'left' : 'right' };
      });
    }
  }

  // Fit column widths cleanly
  const minWidths = [16, 12, 18, 16, 16, 11, 44, 13, 13, 12, 14, 24, 14];
  ws.columns.forEach((col, i) => {
    let maxLen = minWidths[i] ?? 12;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      if (cell.row === '1') return;
      if (cell.isMerged) return;
      const val =
        typeof cell.value === 'object' && cell.value && 'result' in cell.value
          ? String(cell.value.result ?? '')
          : String(cell.value ?? '');
      const len = val.length;
      if (len + 3 > maxLen) maxLen = Math.min(len + 3, 52);
    });
    col.width = maxLen;
  });

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}

/** Standard jsPDF Type1 fonts do not support U+20B9 (Rupee); normalize for PDF output. */
function pdfCurrency(minorUnits: number, symbol: string): string {
  const pdfSym = symbol === '₹' ? 'Rs. ' : symbol;
  return formatCurrency(minorUnits, pdfSym);
}

export function generateExportPdfBytes(
  bills: BillDetail[],
  settings: AppSettings,
  rangeLabel: string,
  _includeNodeSubtotals = true
): Uint8Array {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 32;
  const contentWidth = pageWidth - margin * 2;
  const sym = settings.currencySymbol;
  const title = settings.restaurantName.trim() || 'Bistro';
  const generatedStr = formatLocalDateTime(nowUtcIso());

  let revenueMinor = 0;
  let collectedMinor = 0;
  let discountTotalMinor = 0;
  let chargeTotalMinor = 0;
  const statusCounts: Record<BillStatus, number> = {
    open: 0,
    sent: 0,
    paid: 0,
    void: 0,
  };
  const payCounts: Record<PaymentMethod, number> = {
    cash: 0,
    online: 0,
    zomato: 0,
    swiggy: 0,
    other: 0,
  };
  const payTotals: Record<PaymentMethod, number> = {
    cash: 0,
    online: 0,
    zomato: 0,
    swiggy: 0,
    other: 0,
  };
  const channelCounts: Record<OrderChannel, number> = {
    dine_in: 0,
    takeaway: 0,
    delivery: 0,
    zomato: 0,
    swiggy: 0,
  };
  const channelTotals: Record<OrderChannel, number> = {
    dine_in: 0,
    takeaway: 0,
    delivery: 0,
    zomato: 0,
    swiggy: 0,
  };
  let unpaidCount = 0;
  let unpaidMinor = 0;
  const distinctTables = new Set<string>();
  let nonVoidCount = 0;
  let dishesSold = 0;
  const dishMap = new Map<string, { qty: number; revenueMinor: number }>();

  for (const d of bills) {
    const b = d.bill;
    statusCounts[b.status]++;
    channelCounts[b.channel]++;
    collectedMinor += d.paidSoFarMinor;
    if (b.status !== 'void') {
      nonVoidCount++;
      revenueMinor += b.totalMinor;
      discountTotalMinor += b.discountMinor;
      chargeTotalMinor += b.extraChargeMinor;
      channelTotals[b.channel] += b.totalMinor;
      for (const l of d.flatLines) {
        dishesSold += l.qty;
        const prev = dishMap.get(l.itemName) ?? { qty: 0, revenueMinor: 0 };
        dishMap.set(l.itemName, {
          qty: prev.qty + l.qty,
          revenueMinor: prev.revenueMinor + l.lineTotalMinor,
        });
      }
    }
    if (b.tableOrTakeaway === 'table' && b.tableNumber && b.tableNumber.trim()) {
      distinctTables.add(b.tableNumber.trim().toLowerCase());
    }
    if (b.status !== 'paid' && b.status !== 'void') {
      unpaidCount++;
      unpaidMinor += Math.max(0, b.totalMinor - d.paidSoFarMinor);
    }
    for (const p of d.payments) {
      payCounts[p.method]++;
      payTotals[p.method] += p.amountMinor;
    }
  }

  let y = 30;
  const bottomLimit = pageHeight - 44;
  const ensureSpace = (needed: number): boolean => {
    if (y + needed > bottomLimit) {
      doc.addPage();
      y = 32;
      return true;
    }
    return false;
  };

  // Top Header Banner
  doc.setFillColor(17, 24, 39);
  doc.rect(margin, y, contentWidth, 42, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text(`${title} — Day Close & Sales Summary`, margin + 12, y + 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(209, 213, 219);
  doc.text(`Range: ${rangeLabel}`, margin + 12, y + 33);
  doc.text(`Generated: ${generatedStr}`, pageWidth - margin - 12, y + 33, {
    align: 'right',
  });
  doc.setTextColor(17, 24, 39);
  y += 52;

  // 3 Clean KPI Cards
  const cardGap = 10;
  const cardW = (contentWidth - cardGap * 2) / 3;
  const drawKpi = (idx: number, label: string, val: string, sub: string) => {
    const cx = margin + idx * (cardW + cardGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.6);
    doc.rect(cx, y, cardW, 46, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(75, 85, 99);
    doc.text(label, cx + 9, y + 13);
    doc.setFontSize(12.5);
    doc.setTextColor(17, 24, 39);
    doc.text(val, cx + 9, y + 29);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    const subTrunc = (doc.splitTextToSize(sub, cardW - 18) as string[])[0] ?? sub;
    doc.text(subTrunc, cx + 9, y + 40);
  };

  const avgOrderMinor =
    nonVoidCount > 0 ? Math.round(revenueMinor / nonVoidCount) : 0;

  drawKpi(
    0,
    'ORDERS & DISHES',
    `${bills.length} Orders`,
    `${statusCounts.paid} Paid · ${unpaidCount} Unpaid · ${dishesSold} Dishes`
  );
  drawKpi(
    1,
    'NET SALES',
    pdfCurrency(revenueMinor, sym),
    [
      `Avg: ${pdfCurrency(avgOrderMinor, sym)}`,
      discountTotalMinor > 0 ? `Disc: -${pdfCurrency(discountTotalMinor, sym)}` : null,
      chargeTotalMinor > 0 ? `Chg: +${pdfCurrency(chargeTotalMinor, sym)}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  );
  drawKpi(
    2,
    'COLLECTED & DUE',
    pdfCurrency(collectedMinor, sym),
    `Due: ${pdfCurrency(unpaidMinor, sym)} (${unpaidCount}) · Void: ${statusCounts.void}`
  );
  y += 66;

  // Compact bordered summary tables
  const drawTable = (
    x: number,
    startY: number,
    width: number,
    heading: string,
    col2Header: string,
    rows: Array<[string, string, string]>
  ): number => {
    let ty = startY;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(17, 24, 39);
    doc.text(heading, x, ty);
    ty += 5;

    const rowH = 14.5;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.rect(x, ty, width, rowH, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('Name', x + 6, ty + 10);
    doc.text(col2Header, x + width - 74, ty + 10, { align: 'right' });
    doc.text('Total', x + width - 6, ty + 10, { align: 'right' });
    ty += rowH;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const maxNameW = width - 102;
    for (let i = 0; i < rows.length; i++) {
      const [c1, c2, c3] = rows[i];
      doc.setFillColor(i % 2 === 1 ? 248 : 255, i % 2 === 1 ? 250 : 255, i % 2 === 1 ? 252 : 255);
      doc.rect(x, ty, width, rowH, 'FD');
      doc.setTextColor(17, 24, 39);
      const wrappedLabel = doc.splitTextToSize(c1, maxNameW) as string[];
      const labelLine =
        wrappedLabel.length > 1
          ? `${wrappedLabel[0].slice(0, -2).trimEnd()}...`
          : (wrappedLabel[0] ?? c1);
      doc.text(labelLine, x + 6, ty + 10);
      doc.setTextColor(71, 85, 105);
      doc.text(c2, x + width - 74, ty + 10, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(17, 24, 39);
      doc.text(c3, x + width - 6, ty + 10, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      ty += rowH;
    }
    return ty;
  };

  const colGap = 14;
  const colW = (contentWidth - colGap) / 2;

  // Row 1: Payment Methods + Order Channels
  const leftEnd1 = drawTable(margin, y, colW, 'Payment Breakdown', 'Nums', [
    ...(['cash', 'online', 'zomato', 'swiggy', 'other'] as PaymentMethod[]).map(
      (m): [string, string, string] => [
        m === 'online' ? 'Online / UPI' : formatMethodLabel(m),
        String(payCounts[m]),
        pdfCurrency(payTotals[m], sym),
      ]
    ),
    ['Unpaid Balance', String(unpaidCount), pdfCurrency(unpaidMinor, sym)],
  ]);

  const rightEnd1 = drawTable(
    margin + colW + colGap,
    y,
    colW,
    'Order Channels',
    'Orders',
    [
      ...(
        [
          ['Dine-In', channelCounts.dine_in, channelTotals.dine_in],
          ['Parcel', channelCounts.takeaway, channelTotals.takeaway],
          ['Direct Delivery', channelCounts.delivery, channelTotals.delivery],
          ['Zomato', channelCounts.zomato, channelTotals.zomato],
          ['Swiggy', channelCounts.swiggy, channelTotals.swiggy],
        ] as const
      ).map(([label, count, total]): [string, string, string] => [
        label,
        count > 0 ? String(count) : '',
        pdfCurrency(total, sym),
      ]),
    ]
  );
  y = Math.max(leftEnd1, rightEnd1) + 26;

  // Compact Tabular Orders Register (fits 25-35 orders per page instead of giant per-order boxes)
  const colSlipX = margin + 5;
  const colTypeX = margin + 84;
  const colItemsX = margin + 174;
  const colItemsW = 216;
  const colPayX = margin + 396;
  const colTotalRightX = pageWidth - margin - 5;

  const drawLedgerHeader = () => {
    doc.setFillColor(226, 232, 240);
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.5);
    doc.rect(margin, y, contentWidth, 16, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(30, 41, 59);
    doc.text('SLIP (#ORDER)', colSlipX, y + 10.5);
    doc.text('TIME / TYPE', colTypeX, y + 10.5);
    doc.text('ITEMS ORDERED', colItemsX, y + 10.5);
    doc.text('PAYMENT', colPayX, y + 10.5);
    doc.text('TOTAL', colTotalRightX, y + 10.5, { align: 'right' });
    y += 16;
  };

  if (ensureSpace(56)) {
    // fresh page already set y = 32
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(17, 24, 39);
  doc.text(`Orders Ledger (${bills.length})`, margin, y);
  y += 7;
  drawLedgerHeader();

  if (bills.length === 0) {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(226, 232, 240);
    doc.rect(margin, y, contentWidth, 20, 'FD');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('No orders in this period.', colSlipX, y + 13);
    y += 20;
  } else {
    for (let idx = 0; idx < bills.length; idx++) {
      const d = bills[idx];
      const b = d.bill;
      const slipCode = encodeSlipOrderCode(b.orderNumber);
      const loc =
        b.channel === 'dine_in'
          ? b.tableNumber
            ? `Tbl ${b.tableNumber}`
            : 'Dine-In'
          : b.channel === 'zomato'
            ? 'Zomato'
            : b.channel === 'swiggy'
              ? 'Swiggy'
              : b.channel === 'delivery'
                ? 'Delivery'
                : 'Parcel';
      const dt = new Date(b.createdAt);
      const timeOnly = Number.isNaN(dt.getTime())
        ? ''
        : `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;

      const itemSummary =
        d.flatLines.length === 0
          ? '(Empty order)'
          : d.flatLines
              .map((l) => {
                const exStr =
                  l.extras.length > 0
                    ? ` (+${l.extras.map((e) => e.extraName).join(', ')})`
                    : '';
                return `${l.qty}x ${l.itemName}${exStr}`;
              })
              .join(', ');
      const adjParts: string[] = [];
      if (b.discountMinor > 0) {
        adjParts.push(`Disc: -${pdfCurrency(b.discountMinor, sym)}`);
      }
      if (b.extraChargeMinor > 0) {
        adjParts.push(`${b.extraChargeLabel || 'Chg'}: +${pdfCurrency(b.extraChargeMinor, sym)}`);
      }
      const adjNote = adjParts.length > 0 ? ` [${adjParts.join(', ')}]` : '';
      const extraNote = b.voidReason
        ? ` [Void: ${b.voidReason}]`
        : b.notes
          ? ` [Note: ${b.notes}]${adjNote}`
          : adjNote;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      const itemLines = doc.splitTextToSize(
        `${itemSummary}${extraNote ? `\n${extraNote.trimStart()}` : ''}`,
        colItemsW
      ) as string[];
      const cappedLines = itemLines.slice(0, 4);
      if (itemLines.length > 4) {
        cappedLines[3] = `${cappedLines[3].slice(0, -3)}...`;
      }

      const paySummary =
        b.status === 'void'
          ? 'Voided'
          : d.payments.length === 0
            ? 'Unpaid'
            : [...new Set(d.payments.map((p) => formatMethodLabel(p.method)))].join(
                ' + '
              );

      const lineCount = Math.max(1, cappedLines.length);
      const rowH = Math.max(18, lineCount * 9.5 + 7);

      if (ensureSpace(rowH)) {
        drawLedgerHeader();
      }

      const isOdd = idx % 2 === 1;
      doc.setFillColor(isOdd ? 248 : 255, isOdd ? 250 : 255, isOdd ? 252 : 255);
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.4);
      doc.rect(margin, y, contentWidth, rowH, 'FD');

      // Slip # & Order #
      const slipStr = `#${slipCode}`;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(17, 24, 39);
      doc.text(slipStr, colSlipX, y + 11.5);
      const slipW = doc.getTextWidth(slipStr);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(100, 116, 139);
      doc.text(`(#${b.orderNumber})`, colSlipX + slipW + 4, y + 11.5);

      // Time & Channel
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(51, 65, 85);
      doc.text(`${timeOnly} · ${loc}`, colTypeX, y + 11.5);

      // Wrapped items summary
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(17, 24, 39);
      for (let li = 0; li < cappedLines.length; li++) {
        doc.text(cappedLines[li], colItemsX, y + 11 + li * 9.5);
      }

      // Payment / Status
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      if (b.status === 'void') {
        doc.setTextColor(185, 28, 28);
      } else if (b.status === 'paid') {
        doc.setTextColor(21, 128, 61);
      } else {
        doc.setTextColor(180, 83, 9);
      }
      const payText = (doc.splitTextToSize(paySummary, 66) as string[])[0] ?? paySummary;
      doc.text(payText, colPayX, y + 11.5);

      // Total
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(b.status === 'void' ? 148 : 17, b.status === 'void' ? 163 : 24, b.status === 'void' ? 184 : 39);
      doc.text(pdfCurrency(b.totalMinor, sym), colTotalRightX, y + 11.5, {
        align: 'right',
      });

      y += rowH;
    }
  }

  // Dishes Sold Summary with Horizontal Bar Graph
  const dishEntries = Array.from(dishMap.entries()).sort((a, b) => b[1].qty - a[1].qty);
  if (dishEntries.length > 0) {
    doc.addPage();
    y = 30;
    const maxDishQty = dishEntries[0][1].qty;
    const dishRowH = 14;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Dishes Sold (${dishEntries.length} items · ${dishesSold} total)`, margin, y);
    y += 10;

    const nameW = 190;
    const barX = margin + nameW + 8;
    const barMaxW = contentWidth - nameW - 108;
    const valRightX = pageWidth - margin - 4;

    for (let idx = 0; idx < dishEntries.length; idx++) {
      const [dishName, stats] = dishEntries[idx];
      if (y + dishRowH > pageHeight - 34) {
        doc.addPage();
        y = 30;
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, dishRowH, 'F');
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(30, 41, 59);
      const truncName = (doc.splitTextToSize(dishName, nameW) as string[])[0] ?? dishName;
      doc.text(truncName, margin + 4, y + 9.5);

      const barW = maxDishQty > 0 ? Math.max(3, (stats.qty / maxDishQty) * barMaxW) : 0;
      doc.setFillColor(59, 130, 246);
      doc.rect(barX, y + 3.5, barW, 7, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`${stats.qty}  (${pdfCurrency(stats.revenueMinor, sym)})`, valRightX, y + 9.5, {
        align: 'right',
      });
      y += dishRowH;
    }
  }

  // Page numbers footer on all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 28, pageWidth - margin, pageHeight - 28);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(`${title} — Day Close & Sales Report`, margin, pageHeight - 16);
    doc.text(
      `Page ${p} of ${totalPages}`,
      pageWidth - margin,
      pageHeight - 16,
      { align: 'right' }
    );
  }

  return new Uint8Array(doc.output('arraybuffer'));
}

function formatSlipOrderType(b: {
  tableOrTakeaway: 'table' | 'takeaway';
  channel: OrderChannel;
  tableNumber: string | null;
}): string {
  if (b.tableOrTakeaway === 'table' || b.channel === 'dine_in') {
    return b.tableNumber?.trim()
      ? `DINE-IN · TABLE ${b.tableNumber.trim()}`
      : 'DINE-IN';
  }
  if (b.channel === 'zomato') return 'DELIVERY · ZOMATO';
  if (b.channel === 'swiggy') return 'DELIVERY · SWIGGY';
  if (b.channel === 'delivery') return 'DELIVERY';
  return 'PARCEL';
}

export function generateSlipPdfBytes(
  detail: BillDetail,
  settings: AppSettings
): Uint8Array {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const widthPt = widthMm * 2.83465;
  const is58 = widthMm === 58;
  const margin = is58 ? 10 : 14;
  const printableW = widthPt - margin * 2;
  const rightX = widthPt - margin;
  const priceReserveW = is58 ? 48 : 58;
  const sym = settings.currencySymbol;
  const b = detail.bill;
  const slipCode = encodeSlipOrderCode(b.orderNumber);
  const orderTypeBanner = formatSlipOrderType(b);

  const statusText =
    b.status === 'void'
      ? 'VOID'
      : detail.remainingMinor <= 0 && b.totalMinor > 0
        ? 'PAID'
        : b.status === 'sent'
          ? 'SENT · UNPAID'
          : 'UNPAID';

  const upiUri =
    detail.remainingMinor > 0 && b.status !== 'void' && settings.upiVpa.trim()
      ? buildUpiPaymentUri({
          vpa: settings.upiVpa,
          payeeName: settings.restaurantName || 'Bistro',
          amountMinor: detail.remainingMinor,
          note: `Order #${slipCode}`,
        })
      : null;

  const renderSlip = (doc: jsPDF, draw: boolean): number => {
    // Track explicit vertical cursor cleanly with generous top margin
    let y = is58 ? 20 : 24;
    const basePt = is58 ? 8 : 8.8;
    const subPt = is58 ? 7 : 7.6;
    const bodyRowH = is58 ? 11.5 : 12.5;
    const subRowH = is58 ? 9.5 : 10.5;

    const drawDashedRule = (topGap = 4, bottomGap = 13) => {
      y += topGap;
      if (draw) {
        doc.setDrawColor(148, 163, 184);
        doc.setLineWidth(0.5);
        doc.setLineDashPattern([2.5, 2], 0);
        doc.line(margin, y, rightX, y);
        doc.setLineDashPattern([], 0);
      }
      y += bottomGap;
    };

    const drawSolidRule = (
      topGap = 4,
      bottomGap = 13,
      lineWidth = 0.75,
      color: [number, number, number] = [51, 65, 85]
    ) => {
      y += topGap;
      if (draw) {
        doc.setDrawColor(color[0], color[1], color[2]);
        doc.setLineWidth(lineWidth);
        doc.line(margin, y, rightX, y);
      }
      y += bottomGap;
    };

    const drawWrappedCenter = (
      text: string,
      fontSize: number,
      fontStyle: 'normal' | 'bold' | 'italic',
      lineH: number,
      color: [number, number, number] = [17, 24, 39]
    ) => {
      doc.setFont('helvetica', fontStyle);
      doc.setFontSize(fontSize);
      const lines = doc.splitTextToSize(text, printableW) as string[];
      if (draw) {
        doc.setTextColor(color[0], color[1], color[2]);
      }
      for (const ln of lines) {
        if (draw) {
          doc.text(ln, widthPt / 2, y, { align: 'center' });
        }
        y += lineH;
      }
    };

    const drawWrappedLeft = (
      text: string,
      x: number,
      maxW: number,
      fontSize: number,
      fontStyle: 'normal' | 'bold' | 'italic',
      lineH: number,
      color: [number, number, number] = [17, 24, 39]
    ) => {
      doc.setFont('helvetica', fontStyle);
      doc.setFontSize(fontSize);
      const lines = doc.splitTextToSize(text, Math.max(28, maxW)) as string[];
      if (draw) {
        doc.setTextColor(color[0], color[1], color[2]);
      }
      for (const ln of lines) {
        if (draw) {
          doc.text(ln, x, y);
        }
        y += lineH;
      }
    };

    // Restaurant header
    const hasHeader = Boolean(
      settings.restaurantName.trim() ||
        settings.restaurantAddress.trim() ||
        settings.restaurantPhone.trim()
    );
    if (settings.restaurantName.trim()) {
      drawWrappedCenter(
        settings.restaurantName.trim().toUpperCase(),
        is58 ? 10 : 11.5,
        'bold',
        is58 ? 12 : 14,
        [15, 23, 42]
      );
      y += 1;
    }
    if (settings.restaurantAddress.trim()) {
      drawWrappedCenter(
        settings.restaurantAddress.trim(),
        subPt,
        'normal',
        subRowH,
        [71, 85, 105]
      );
    }
    if (settings.restaurantPhone.trim()) {
      drawWrappedCenter(
        `Tel: ${settings.restaurantPhone.trim()}`,
        subPt,
        'normal',
        subRowH,
        [71, 85, 105]
      );
    }

    if (hasHeader) {
      drawDashedRule(3, 18);
    }

    // Order header block (extra gap above so 15pt text never touches dashed line)
    const orderBaseline = y;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(is58 ? 13 : 15);
    if (draw) {
      doc.setTextColor(15, 23, 42);
      doc.text(`ORDER #${slipCode}`, margin, orderBaseline);
    }

    // Status pill aligned cleanly to order baseline
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(is58 ? 6.8 : 7.3);
    const badgeW = doc.getTextWidth(statusText) + 12;
    const badgeH = 14;
    const badgeTop = orderBaseline - 11;
    if (draw) {
      const fill: [number, number, number] =
        statusText === 'PAID'
          ? [220, 252, 231]
          : statusText === 'VOID'
            ? [254, 226, 226]
            : [241, 245, 249];
      const ink: [number, number, number] =
        statusText === 'PAID'
          ? [21, 128, 61]
          : statusText === 'VOID'
            ? [185, 28, 28]
            : [30, 41, 59];
      doc.setFillColor(fill[0], fill[1], fill[2]);
      doc.roundedRect(rightX - badgeW, badgeTop, badgeW, badgeH, 3, 3, 'F');
      doc.setTextColor(ink[0], ink[1], ink[2]);
      doc.text(statusText, rightX - badgeW / 2, badgeTop + 9.5, {
        align: 'center',
      });
    }
    y = orderBaseline + (is58 ? 8 : 9);

    // Prominent Order Type banner (DINE-IN / PARCEL / DELIVERY)
    const typeTop = y;
    const typeH = is58 ? 17 : 19;
    if (draw) {
      doc.setFillColor(15, 23, 42);
      doc.roundedRect(margin, typeTop, printableW, typeH, 2.5, 2.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(is58 ? 8.8 : 9.8);
      doc.setTextColor(255, 255, 255);
      doc.text(orderTypeBanner, widthPt / 2, typeTop + (is58 ? 11.8 : 13), {
        align: 'center',
      });
    }
    y = typeTop + typeH + 11;

    // Date line cleanly below banner
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(subPt);
    if (draw) {
      doc.setTextColor(71, 85, 105);
      doc.text(formatLocalDateTime(b.createdAt), widthPt / 2, y, {
        align: 'center',
      });
    }
    y += subRowH + 2;

    if (b.customerName || b.customerPhone) {
      drawWrappedLeft(
        `Guest: ${[b.customerName, b.customerPhone].filter(Boolean).join(' · ')}`,
        margin,
        printableW,
        subPt,
        'normal',
        subRowH,
        [51, 65, 85]
      );
    }
    if (b.notes) {
      drawWrappedLeft(
        `Note: ${b.notes}`,
        margin,
        printableW,
        subPt,
        'italic',
        subRowH,
        [51, 65, 85]
      );
    }

    // Soft-tinted column header strip
    y += 4;
    const hdrTop = y;
    const hdrH = 15;
    if (draw) {
      doc.setFillColor(241, 245, 249);
      doc.rect(margin, hdrTop, printableW, hdrH, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.5);
      doc.line(margin, hdrTop, rightX, hdrTop);
      doc.line(margin, hdrTop + hdrH, rightX, hdrTop + hdrH);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(is58 ? 6.5 : 7);
      doc.setTextColor(71, 85, 105);
      doc.text('ITEM', margin + 4, hdrTop + 10);
      doc.text('AMOUNT', rightX - 4, hdrTop + 10, { align: 'right' });
    }
    y = hdrTop + hdrH + 12;

    // Items tree
    for (const node of detail.flatNodes) {
      if (!detail.isSingleNode) {
        const nodeX = margin + (node.depth - 1) * 6;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(subPt);
        if (draw) {
          doc.setTextColor(51, 65, 85);
          doc.text(node.nodePath, nodeX, y);
          doc.text(pdfCurrency(node.subtreeSubtotalMinor, sym), rightX, y, {
            align: 'right',
          });
        }
        y += subRowH + 2;
      }

      for (let li = 0; li < node.lines.length; li++) {
        const line = node.lines[li];
        const x = detail.isSingleNode ? margin + 2 : margin + 2 + node.depth * 6;
        const itemColW = rightX - priceReserveW - x - 6;
        const label = `${line.qty} x ${line.itemName}`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(basePt);
        const wrapped = doc.splitTextToSize(
          label,
          Math.max(40, itemColW)
        ) as string[];
        const amtStr = pdfCurrency(line.lineTotalMinor, sym);

        if (draw) {
          doc.setTextColor(15, 23, 42);
          doc.text(wrapped[0] ?? label, x, y);
          doc.setFont('helvetica', 'bold');
          doc.text(amtStr, rightX - 2, y, { align: 'right' });
        }
        y += bodyRowH;

        for (let i = 1; i < wrapped.length; i++) {
          if (draw) {
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(15, 23, 42);
            doc.text(wrapped[i], x + 10, y);
          }
          y += bodyRowH - 1.5;
        }

        for (const ex of line.extras) {
          const exText = `+ ${ex.extraName}${ex.qty > 1 ? ` x${ex.qty}` : ''} (${pdfCurrency(ex.priceMinor, sym)})`;
          drawWrappedLeft(
            exText,
            x + 10,
            printableW - (x - margin) - 10,
            subPt,
            'normal',
            subRowH,
            [71, 85, 105]
          );
        }

        if (line.notes) {
          drawWrappedLeft(
            line.notes,
            x + 10,
            printableW - (x - margin) - 10,
            subPt,
            'italic',
            subRowH,
            [71, 85, 105]
          );
        }

        if (li < node.lines.length - 1) {
          y += 1;
        }
      }
    }

    drawSolidRule(3, 13, 0.8, [51, 65, 85]);

    // Subtotal / Discount / Extra charge
    if (b.discountMinor > 0 || b.extraChargeMinor > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(basePt);
      if (draw) {
        doc.setTextColor(51, 65, 85);
        doc.text('Subtotal', margin + 2, y);
        doc.text(pdfCurrency(b.subtotalMinor, sym), rightX - 2, y, {
          align: 'right',
        });
      }
      y += bodyRowH;

      if (b.discountMinor > 0) {
        const discLabel = b.discountReason
          ? `Discount (${b.discountReason})`
          : 'Discount';
        if (draw) {
          doc.setTextColor(21, 128, 61);
          doc.text(discLabel, margin + 2, y);
          doc.text(`-${pdfCurrency(b.discountMinor, sym)}`, rightX - 2, y, {
            align: 'right',
          });
        }
        y += bodyRowH;
      }

      if (b.extraChargeMinor > 0) {
        if (draw) {
          doc.setTextColor(51, 65, 85);
          doc.text(b.extraChargeLabel || 'Extra Charge', margin + 2, y);
          doc.text(pdfCurrency(b.extraChargeMinor, sym), rightX - 2, y, {
            align: 'right',
          });
        }
        y += bodyRowH;
      }
    }

    // Highlighted TOTAL box positioned strictly BELOW previous baseline descenders
    const totalBoxTop = y - 2;
    const totalBoxH = is58 ? 20 : 22;
    if (draw) {
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.6);
      doc.rect(margin, totalBoxTop, printableW, totalBoxH, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(is58 ? 10.5 : 11.5);
      doc.setTextColor(15, 23, 42);
      const totalBaseline = totalBoxTop + (is58 ? 13.5 : 15);
      doc.text('TOTAL', margin + 6, totalBaseline);
      doc.text(pdfCurrency(b.totalMinor, sym), rightX - 6, totalBaseline, {
        align: 'right',
      });
    }
    y = totalBoxTop + totalBoxH + 14;

    // Payments breakdown
    if (detail.payments.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(subPt);
      if (draw) {
        doc.setTextColor(71, 85, 105);
        doc.text('Payment', margin + 2, y);
        doc.setFont('helvetica', 'bold');
        doc.text(b.status === 'void' ? 'Voided' : 'Unpaid', rightX - 2, y, {
          align: 'right',
        });
      }
      y += subRowH + 2;
    } else {
      for (const p of detail.payments) {
        const payLabel = formatMethodLabel(p.method);
        const fullLabel = p.note ? `${payLabel} (${p.note})` : payLabel;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(subPt);
        const wrapped = doc.splitTextToSize(
          fullLabel,
          Math.max(40, printableW - priceReserveW)
        ) as string[];
        if (draw) {
          doc.setTextColor(51, 65, 85);
          doc.text(wrapped[0] ?? fullLabel, margin + 2, y);
          doc.text(pdfCurrency(p.amountMinor, sym), rightX - 2, y, {
            align: 'right',
          });
        }
        y += subRowH;
        for (let i = 1; i < wrapped.length; i++) {
          if (draw) {
            doc.text(wrapped[i], margin + 8, y);
          }
          y += subRowH - 1;
        }
      }
      if (detail.remainingMinor > 0 && b.status !== 'void') {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(subPt);
        if (draw) {
          doc.setTextColor(180, 83, 9);
          doc.text('Balance Due', margin + 2, y);
          doc.text(pdfCurrency(detail.remainingMinor, sym), rightX - 2, y, {
            align: 'right',
          });
        }
        y += subRowH + 2;
      }
    }

    // Crisp vector UPI QR when balance remains
    if (upiUri) {
      drawDashedRule(4, 13);
      drawWrappedCenter(
        `Scan UPI to Pay ${pdfCurrency(detail.remainingMinor, sym)}`,
        subPt,
        'bold',
        subRowH + 1,
        [15, 23, 42]
      );

      const qr = qrcode(0, 'M');
      qr.addData(upiUri);
      qr.make();
      const count = qr.getModuleCount();
      const qrSizePt = Math.min(printableW - 28, is58 ? 78 : 94);
      const cell = qrSizePt / count;
      const qrX = (widthPt - qrSizePt) / 2;
      const qrY = y + 2;

      if (draw) {
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.5);
        doc.rect(qrX - 5, qrY - 5, qrSizePt + 10, qrSizePt + 10, 'FD');
        doc.setFillColor(15, 23, 42);
        for (let r = 0; r < count; r++) {
          for (let c = 0; c < count; c++) {
            if (qr.isDark(r, c)) {
              doc.rect(
                qrX + c * cell,
                qrY + r * cell,
                cell + 0.08,
                cell + 0.08,
                'F'
              );
            }
          }
        }
      }
      y = qrY + qrSizePt + 15;
      drawWrappedCenter(
        `UPI ID: ${settings.upiVpa.trim()}`,
        is58 ? 6.4 : 7,
        'normal',
        subRowH,
        [100, 116, 139]
      );
    }

    if (settings.slipFooter.trim()) {
      drawDashedRule(4, 13);
      drawWrappedCenter(
        settings.slipFooter.trim(),
        subPt,
        'normal',
        subRowH,
        [71, 85, 105]
      );
    }

    return y + (is58 ? 10 : 12);
  };

  // Pass 1: measure exact height with zero clipping or blank trailing space.
  const measureDoc = new jsPDF({
    unit: 'pt',
    format: [widthPt, 2400],
  });
  const exactHeightPt = Math.max(200, renderSlip(measureDoc, false));

  // Pass 2: render onto the exact page height.
  const doc = new jsPDF({
    unit: 'pt',
    format: [widthPt, exactHeightPt],
  });
  renderSlip(doc, true);

  return new Uint8Array(doc.output('arraybuffer'));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function buildSlipHtml(
  detail: BillDetail,
  settings: AppSettings
): string {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const sym = settings.currencySymbol;
  const b = detail.bill;
  const slipCode = encodeSlipOrderCode(b.orderNumber);
  const orderTypeBanner = formatSlipOrderType(b);

  const bodyRows: string[] = [];
  for (const node of detail.flatNodes) {
    if (!detail.isSingleNode) {
      const pad = (node.depth - 1) * 10;
      bodyRows.push(`
        <div class="node-row" style="padding-left:${pad}px">
          <span>${escapeHtml(node.nodePath)}</span>
          <span>${escapeHtml(formatCurrency(node.subtreeSubtotalMinor, sym))}</span>
        </div>
      `);
    }
    for (const line of node.lines) {
      const pad = detail.isSingleNode ? 0 : node.depth * 10;
      bodyRows.push(`
        <div class="line-row" style="padding-left:${pad}px">
          <span>${line.qty} x ${escapeHtml(line.itemName)}</span>
          <span>${escapeHtml(formatCurrency(line.lineTotalMinor, sym))}</span>
        </div>
      `);
      for (const ex of line.extras) {
        bodyRows.push(`
          <div class="sub-row" style="padding-left:${pad + 10}px">
            + ${escapeHtml(ex.extraName)}${ex.qty > 1 ? ` x${ex.qty}` : ''} (${escapeHtml(formatCurrency(ex.priceMinor, sym))})
          </div>
        `);
      }
      if (line.notes) {
        bodyRows.push(`
          <div class="sub-row italic" style="padding-left:${pad + 10}px">
            ${escapeHtml(line.notes)}
          </div>
        `);
      }
    }
  }

  const paymentRows =
    detail.payments.length === 0
      ? `<div class="pay-row"><span>Payment</span><span>Unpaid</span></div>`
      : detail.payments
          .map(
            (p) => `
          <div class="pay-row">
            <span>${escapeHtml(p.note ? `${p.method} (${p.note})` : p.method)}</span>
            <span>${escapeHtml(formatCurrency(p.amountMinor, sym))}</span>
          </div>
        `
          )
          .join('');

  const upiUri =
    detail.remainingMinor > 0 && settings.upiVpa.trim()
      ? buildUpiPaymentUri({
          vpa: settings.upiVpa,
          payeeName: settings.restaurantName || 'Bistro',
          amountMinor: detail.remainingMinor,
          note: `Order #${slipCode}`,
        })
      : null;
  const qrHtml = upiUri
    ? `<div class="qr-box"><div class="qr-label">Scan UPI to Pay ${escapeHtml(formatCurrency(detail.remainingMinor, sym))}</div>${renderQrSvgString(upiUri, 3)}</div>`
    : '';

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Order #${slipCode} Slip</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 2mm; }
    @media print {
      * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      html, body {
        width: ${widthMm - 4}mm;
        margin: 0 auto !important;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0 auto;
      padding: 4px;
      width: ${widthMm - 4}mm;
      max-width: 100%;
      font-family: 'Courier New', Courier, monospace;
      color: #000;
      background: #fff;
      font-size: 12px;
      line-height: 1.35;
    }
    .center { text-align: center; }
    .rest { font-size: 13px; font-weight: 700; margin-bottom: 2px; }
    .rest-sub { font-size: 10px; margin-bottom: 2px; }
    .order-num { font-size: 20px; font-weight: 700; margin: 2px 0 4px 0; }
    .order-type-box {
      background: #000;
      color: #fff;
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-align: center;
      padding: 4px 6px;
      margin: 4px 0 6px 0;
    }
    .meta { font-size: 11px; margin-bottom: 4px; }
    .hr { border-top: 1px dashed #000; margin: 6px 0; }
    .hr-solid { border-top: 1.5px solid #000; margin: 6px 0; }
    .node-row, .line-row, .pay-row, .total-row, .sub-total-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .node-row { font-weight: 700; font-size: 11px; margin-top: 4px; }
    .line-row { font-size: 12px; margin-top: 3px; }
    .sub-row { font-size: 10.5px; color: #222; }
    .italic { font-style: italic; }
    .sub-total-row { font-size: 11.5px; margin-top: 2px; }
    .total-row { font-size: 15px; font-weight: 700; margin: 4px 0; }
    .pay-row { font-size: 11px; margin-top: 2px; }
    .qr-box { text-align: center; margin-top: 8px; }
    .qr-box svg { width: 110px; height: 110px; }
    .qr-label { font-size: 10px; font-weight: 700; margin-bottom: 3px; }
    .footer { text-align: center; font-size: 10.5px; margin-top: 8px; }
  </style>
</head>
<body>
  ${settings.restaurantName.trim() ? `<div class="center rest">${escapeHtml(settings.restaurantName.trim())}</div>` : ''}
  ${settings.restaurantAddress.trim() ? `<div class="center rest-sub">${escapeHtml(settings.restaurantAddress.trim())}</div>` : ''}
  ${settings.restaurantPhone.trim() ? `<div class="center rest-sub">Tel: ${escapeHtml(settings.restaurantPhone.trim())}</div>` : ''}
  <div class="center order-num">ORDER #${slipCode}</div>
  <div class="order-type-box">${escapeHtml(orderTypeBanner)}</div>
  <div class="center meta">${escapeHtml(formatLocalDateTime(b.createdAt))}</div>
  ${b.customerName || b.customerPhone ? `<div class="meta">Guest: ${escapeHtml([b.customerName, b.customerPhone].filter(Boolean).join(' · '))}</div>` : ''}
  ${b.notes ? `<div class="meta">Note: ${escapeHtml(b.notes)}</div>` : ''}
  <div class="hr"></div>
  ${bodyRows.join('')}
  <div class="hr-solid"></div>
  ${
    b.discountMinor > 0 || b.extraChargeMinor > 0
      ? `<div class="sub-total-row"><span>Subtotal</span><span>${escapeHtml(formatCurrency(b.subtotalMinor, sym))}</span></div>`
      : ''
  }
  ${
    b.discountMinor > 0
      ? `<div class="sub-total-row"><span>Discount${b.discountReason ? ` (${escapeHtml(b.discountReason)})` : ''}</span><span>-${escapeHtml(formatCurrency(b.discountMinor, sym))}</span></div>`
      : ''
  }
  ${
    b.extraChargeMinor > 0
      ? `<div class="sub-total-row"><span>${escapeHtml(b.extraChargeLabel || 'Charge')}</span><span>${escapeHtml(formatCurrency(b.extraChargeMinor, sym))}</span></div>`
      : ''
  }
  <div class="total-row">
    <span>TOTAL</span>
    <span>${escapeHtml(formatCurrency(b.totalMinor, sym))}</span>
  </div>
  <div class="hr"></div>
  ${paymentRows}
  ${qrHtml}
  ${settings.slipFooter.trim() ? `<div class="footer">${escapeHtml(settings.slipFooter.trim())}</div>` : ''}
</body>
</html>`;
}

export function buildKotHtml(
  batch: KotBatch,
  settings: AppSettings
): string {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const loc =
    batch.tableOrTakeaway === 'table'
      ? batch.tableNumber
        ? `TABLE ${batch.tableNumber}`
        : 'TABLE'
      : batch.channel.toUpperCase();

  const itemsHtml = batch.items
    .map(
      (it) => `
      <div class="kot-row">
        <span class="qty">${it.qtyDelta}x</span>
        <span class="name">${escapeHtml(it.itemName)}</span>
      </div>
      ${it.extrasSummary ? `<div class="sub">+ ${escapeHtml(it.extrasSummary)}</div>` : ''}
      ${it.notes ? `<div class="sub note">NOTE: ${escapeHtml(it.notes)}</div>` : ''}
    `
    )
    .join('');

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Ticket #${batch.kotNumber}</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 3mm; }
    body {
      margin: 0;
      padding: 4px;
      width: ${widthMm - 6}mm;
      font-family: 'Courier New', Courier, monospace;
      color: #000;
      background: #fff;
      font-size: 13px;
    }
    .hdr { text-align: center; font-weight: 700; font-size: 18px; }
    .loc { text-align: center; font-weight: 700; font-size: 16px; margin: 2px 0; }
    .meta { text-align: center; font-size: 11px; margin-bottom: 6px; }
    .hr { border-top: 1.5px dashed #000; margin: 6px 0; }
    .kot-row { display: flex; gap: 8px; font-size: 15px; font-weight: 700; margin-top: 6px; }
    .qty { min-width: 34px; }
    .sub { font-size: 11.5px; padding-left: 38px; }
    .note { font-weight: 700; }
  </style>
</head>
<body>
  <div class="hdr">TICKET #${batch.kotNumber}</div>
  <div class="loc">${escapeHtml(loc)} · ORDER #${batch.orderNumber}</div>
  <div class="meta">${escapeHtml(formatLocalDateTime(batch.createdAt))}</div>
  <div class="hr"></div>
  ${itemsHtml}
  <div class="hr"></div>
</body>
</html>`;
}

export function buildZReportHtml(
  summary: ShiftSummary,
  settings: AppSettings
): string {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const sym = settings.currencySymbol;
  const s = summary.shift;
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Shift #${s.id} Z-Report</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 3mm; }
    body {
      margin: 0;
      padding: 4px;
      width: ${widthMm - 6}mm;
      font-family: 'Courier New', Courier, monospace;
      color: #000;
      background: #fff;
      font-size: 12px;
      line-height: 1.4;
    }
    .hdr { text-align: center; font-weight: 700; font-size: 16px; margin-bottom: 4px; }
    .hr { border-top: 1px dashed #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .bold { font-weight: 700; }
  </style>
</head>
<body>
  ${settings.restaurantName.trim() ? `<div class="hdr">${escapeHtml(settings.restaurantName.trim())}</div>` : ''}
  <div class="hdr">CASH DRAWER Z-REPORT #${s.id}</div>
  <div>Opened: ${escapeHtml(formatLocalDateTime(s.openedAt))}</div>
  ${s.closedAt ? `<div>Closed: ${escapeHtml(formatLocalDateTime(s.closedAt))}</div>` : ''}
  <div class="hr"></div>
  <div class="row"><span>Opening Float</span><span>${escapeHtml(formatCurrency(s.openingFloatMinor, sym))}</span></div>
  <div class="row"><span>Cash Sales</span><span>${escapeHtml(formatCurrency(summary.cashSalesMinor, sym))}</span></div>
  <div class="row"><span>Cash In</span><span>${escapeHtml(formatCurrency(summary.cashInMinor, sym))}</span></div>
  <div class="row"><span>Cash Out</span><span>-${escapeHtml(formatCurrency(summary.cashOutMinor, sym))}</span></div>
  <div class="row"><span>Cash Refunds</span><span>-${escapeHtml(formatCurrency(summary.cashRefundsMinor, sym))}</span></div>
  <div class="hr"></div>
  <div class="row bold"><span>Expected Cash</span><span>${escapeHtml(formatCurrency(summary.expectedCashMinor, sym))}</span></div>
  ${s.countedCashMinor !== null ? `<div class="row bold"><span>Counted Cash</span><span>${escapeHtml(formatCurrency(s.countedCashMinor, sym))}</span></div>` : ''}
  ${s.varianceMinor !== null ? `<div class="row bold"><span>Variance</span><span>${escapeHtml(formatCurrency(s.varianceMinor, sym))}</span></div>` : ''}
  ${s.notes ? `<div class="hr"></div><div>Note: ${escapeHtml(s.notes)}</div>` : ''}
</body>
</html>`;
}

export function printHtmlViaIframe(html: string): boolean {
  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      document.body.removeChild(iframe);
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 2000);
      }
    }, 100);
    return true;
  } catch {
    return false;
  }
}

export function buildPrepSlipHtml(
  detail: BillDetail,
  settings: AppSettings
): string {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const b = detail.bill;
  const slipCode = encodeSlipOrderCode(b.orderNumber);
  const orderTypeBanner = formatSlipOrderType(b);

  const bodyRows: string[] = [];
  for (const node of detail.flatNodes) {
    if (!detail.isSingleNode) {
      bodyRows.push(
        `<div class="node-row">${escapeHtml(node.nodePath)}</div>`
      );
    }
    for (const line of node.lines) {
      bodyRows.push(`
        <div class="prep-row">
          <span class="qty">${line.qty}x</span>
          <span class="name">${escapeHtml(line.itemName)}</span>
        </div>
      `);
      for (const ex of line.extras) {
        bodyRows.push(
          `<div class="sub">+ ${escapeHtml(ex.extraName)}${ex.qty > 1 ? ` x${ex.qty}` : ''}</div>`
        );
      }
      if (line.notes) {
        bodyRows.push(
          `<div class="sub note">NOTE: ${escapeHtml(line.notes)}</div>`
        );
      }
    }
  }

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Prep #${slipCode}</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 2mm; }
    @media print {
      * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      html, body { width: ${widthMm - 4}mm; margin: 0 auto !important; }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0 auto;
      padding: 4px;
      width: ${widthMm - 4}mm;
      max-width: 100%;
      font-family: 'Courier New', Courier, monospace;
      color: #000;
      background: #fff;
      font-size: 13px;
    }
    .hdr { text-align: center; font-weight: 700; font-size: 12px; letter-spacing: 0.06em; }
    .order-num { text-align: center; font-size: 20px; font-weight: 700; margin: 2px 0 4px 0; }
    .order-type-box {
      background: #000;
      color: #fff;
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-align: center;
      padding: 4px 6px;
      margin: 4px 0 6px 0;
    }
    .meta { text-align: center; font-size: 11px; margin-bottom: 4px; }
    .hr { border-top: 1.5px dashed #000; margin: 6px 0; }
    .node-row { font-weight: 700; font-size: 11.5px; margin-top: 5px; text-decoration: underline; }
    .prep-row { display: flex; gap: 8px; font-size: 15px; font-weight: 700; margin-top: 5px; }
    .qty { min-width: 34px; }
    .sub { font-size: 11.5px; padding-left: 38px; }
    .note { font-weight: 700; }
  </style>
</head>
<body>
  <div class="hdr">PREP / KOT SLIP</div>
  <div class="order-num">ORDER #${slipCode}</div>
  <div class="order-type-box">${escapeHtml(orderTypeBanner)}</div>
  <div class="meta">${escapeHtml(formatLocalDateTime(b.createdAt))}</div>
  ${b.customerName || b.customerPhone ? `<div class="meta">Guest: ${escapeHtml([b.customerName, b.customerPhone].filter(Boolean).join(' · '))}</div>` : ''}
  ${b.notes ? `<div class="meta"><strong>Note: ${escapeHtml(b.notes)}</strong></div>` : ''}
  <div class="hr"></div>
  ${bodyRows.join('')}
  <div class="hr"></div>
</body>
</html>`;
}

export function buildTestPrintHtml(settings: AppSettings): string {
  const widthMm = settings.slipPaperWidthMm === 58 ? 58 : 80;
  const name = settings.restaurantName.trim() || 'Bistro POS';
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Test Print</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 2mm; }
    @media print {
      * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      html, body { width: ${widthMm - 4}mm; margin: 0 auto !important; }
    }
    body {
      margin: 0 auto;
      padding: 4px;
      width: ${widthMm - 4}mm;
      font-family: 'Courier New', Courier, monospace;
      color: #000;
      background: #fff;
      font-size: 12px;
      line-height: 1.4;
    }
    .center { text-align: center; }
    .box {
      background: #000;
      color: #fff;
      text-align: center;
      font-weight: 700;
      padding: 4px 6px;
      margin: 6px 0;
    }
    .row { display: flex; justify-content: space-between; }
    .hr { border-top: 1px dashed #000; margin: 6px 0; }
  </style>
</head>
<body>
  <div class="center"><strong>${escapeHtml(name)}</strong></div>
  <div class="box">TEST PRINT (${widthMm}MM ROLL)</div>
  <div class="hr"></div>
  <div class="row"><span>2 x Paneer Tikka</span><span>${escapeHtml(formatCurrency(50000, settings.currencySymbol))}</span></div>
  <div class="hr"></div>
  <div class="center">Printer connection OK!</div>
</body>
</html>`;
}

export function buildEscPosSlipPayload(
  detail: BillDetail,
  settings: AppSettings,
  hidePrices = false
): EscPosSlipPayload {
  const b = detail.bill;
  const sym = settings.currencySymbol;
  const slipCode = encodeSlipOrderCode(b.orderNumber);
  const upiUri =
    !hidePrices &&
    detail.remainingMinor > 0 &&
    b.status !== 'void' &&
    settings.upiVpa.trim()
      ? buildUpiPaymentUri({
          vpa: settings.upiVpa,
          payeeName: settings.restaurantName || 'Bistro',
          amountMinor: detail.remainingMinor,
          note: `Order #${slipCode}`,
        }) ?? undefined
      : undefined;

  return {
    paperWidthMm: settings.slipPaperWidthMm,
    hidePrices,
    autoCut: settings.printerAutoCut,
    restaurantName: settings.restaurantName.trim() || undefined,
    restaurantAddress: settings.restaurantAddress.trim() || undefined,
    restaurantPhone: settings.restaurantPhone.trim() || undefined,
    slipCode,
    orderTypeBanner: formatSlipOrderType(b),
    timestampText: formatLocalDateTime(b.createdAt),
    guestText:
      b.customerName || b.customerPhone
        ? [b.customerName, b.customerPhone].filter(Boolean).join(' · ')
        : undefined,
    billNotes: b.notes || undefined,
    items: detail.flatLines.map((l) => ({
      qty: l.qty,
      name: l.itemName,
      amountText: hidePrices ? undefined : pdfCurrency(l.lineTotalMinor, sym),
      extras: l.extras.map((ex) =>
        hidePrices
          ? `${ex.extraName}${ex.qty > 1 ? ` x${ex.qty}` : ''}`
          : `${ex.extraName}${ex.qty > 1 ? ` x${ex.qty}` : ''} (${pdfCurrency(ex.priceMinor, sym)})`
      ),
      notes: l.notes || undefined,
    })),
    subtotalText:
      !hidePrices && (b.discountMinor > 0 || b.extraChargeMinor > 0)
        ? pdfCurrency(b.subtotalMinor, sym)
        : undefined,
    discountLabel: b.discountReason
      ? `Discount (${b.discountReason})`
      : 'Discount',
    discountText:
      !hidePrices && b.discountMinor > 0
        ? pdfCurrency(b.discountMinor, sym)
        : undefined,
    extraChargeLabel: b.extraChargeLabel || 'Extra Charge',
    extraChargeText:
      !hidePrices && b.extraChargeMinor > 0
        ? pdfCurrency(b.extraChargeMinor, sym)
        : undefined,
    totalText: hidePrices ? undefined : pdfCurrency(b.totalMinor, sym),
    payments: hidePrices
      ? undefined
      : detail.payments.map((p) => ({
          label: p.note
            ? `${formatMethodLabel(p.method)} (${p.note})`
            : formatMethodLabel(p.method),
          amountText: pdfCurrency(p.amountMinor, sym),
        })),
    statusLabel: b.status === 'void' ? 'Voided' : 'Unpaid',
    upiUri,
    remainingText: upiUri ? pdfCurrency(detail.remainingMinor, sym) : undefined,
    footerText:
      !hidePrices && settings.slipFooter.trim()
        ? settings.slipFooter.trim()
        : undefined,
  };
}

export async function printSlipViaConfiguredPrinter(
  detail: BillDetail,
  settings: AppSettings,
  hidePrices = false
): Promise<boolean> {
  const api = getDesktopApi();
  const html = hidePrices
    ? buildPrepSlipHtml(detail, settings)
    : buildSlipHtml(detail, settings);
  if (!api) {
    return printHtmlViaIframe(html);
  }
  if (settings.printerMode === 'network_escpos') {
    return api.printEscPos({
      host: settings.printerHost,
      port: settings.printerPort,
      slipPayload: buildEscPosSlipPayload(detail, settings, hidePrices),
    });
  }
  return api.printSlipHtml({
    html,
    paperWidthMm: settings.slipPaperWidthMm,
    deviceName:
      settings.printerMode === 'os_device' ? settings.printerDeviceName : '',
    silent:
      settings.printerMode === 'os_device' &&
      Boolean(settings.printerDeviceName.trim()),
  });
}

export function printSlipViaIframe(
  detail: BillDetail,
  settings: AppSettings
): boolean {
  return printHtmlViaIframe(buildSlipHtml(detail, settings));
}

export function downloadBlob(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function openPdfPrintOrDownload(
  bytes: Uint8Array,
  fallbackFilename: string
): { printed: boolean; filename?: string } {
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/pdf',
  });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank');
  if (win) {
    win.addEventListener('load', () => {
      try {
        win.print();
      } catch {
        // user can print from opened PDF tab
      }
    });
    return { printed: true };
  }
  URL.revokeObjectURL(url);
  downloadBlob(bytes, fallbackFilename, 'application/pdf');
  return { printed: false, filename: fallbackFilename };
}
