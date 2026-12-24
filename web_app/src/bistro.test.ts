import path from 'node:path';
import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatCurrency,
  formatDisplayDate,
  formatLocalDateTime,
  parseToMinor,
} from './core/currency';
import {
  buildBackupFilename,
  buildReportPathSpec,
  buildSlipPathSpec,
  sanitizePathSegment,
} from './core/filenames';
import { decodeSlipOrderCode, encodeSlipOrderCode } from './core/orderCode';
import { splitAmountEvenly, computeCashChange } from './core/pricing';
import { buildUpiPaymentUri } from './core/qr';
import {
  fzfFilterAndRank,
  fzfMatchScore,
  parseShortcodeEntry,
  scoreHomeOrder,
} from './core/search';
import { BistroSqliteEngine } from './db/database';
import {
  LATEST_SCHEMA_VERSION,
  readUserVersion,
  runForwardMigrations,
} from './db/migrations';
import { BistroRepository } from './db/repository';
import {
  buildSlipHtml,
  generateCsv,
  generateExportPdfBytes,
  generateSlipPdfBytes,
  generateXlsxBytes,
} from './services/exports';

const wasmPath = path.resolve(
  __dirname,
  '../node_modules/sql.js/dist/sql-wasm.wasm'
);

describe('Bistro Web Core & Repository', () => {
  let engine: BistroSqliteEngine;
  let repo: BistroRepository;

  beforeEach(async () => {
    engine = new BistroSqliteEngine({
      persistToIdb: false,
      seedDefaultMenu: false,
    });
    await engine.init(() => wasmPath);
    repo = new BistroRepository(engine);
  });

  it('seeds all 14 restaurant menu categories and 107 items accurately', async () => {
    const seededEngine = new BistroSqliteEngine({
      persistToIdb: false,
      seedDefaultMenu: true,
    });
    await seededEngine.init(() => wasmPath);
    const seededRepo = new BistroRepository(seededEngine);
    const cats = seededRepo.listCategories();
    const items = seededRepo.listItems();
    expect(cats.length).toBe(14);
    expect(items.length).toBe(107);
    expect(items.find((i) => i.name === 'Egg Roll')?.priceMinor).toBe(6900);
    expect(items.find((i) => i.name === 'Chicken 65 (Full)')?.priceMinor).toBe(27900);
    expect(
      items.find((i) => i.name === 'Kolkata Chicken Biryani (with Aloo and Egg)')
        ?.priceMinor
    ).toBe(15900);
    expect(seededEngine.runQuickCheck()).toBe(true);
  });

  it('formats and parses minor units accurately', () => {
    expect(formatCurrency(12345, '₹')).toBe('₹123.45');
    expect(formatCurrency(1234567, '₹')).toBe('₹12,345.67');
    expect(parseToMinor('120.5')).toBe(12050);
    expect(parseToMinor('-5')).toBeNull();
    expect(formatDisplayDate('2026-12-02')).toBe('02-12-2026');
    expect(formatLocalDateTime(new Date(2026, 11, 2, 15, 5).toISOString())).toBe(
      '02-12-2026 15:05'
    );
  });

  it('supports FZF fuzzy operators, ranking, and numeric table boost', () => {
    expect(fzfMatchScore('pnt', 'Paneer Tikka')).toBe(1);
    expect(fzfMatchScore('paneer !tikka', 'Paneer Tikka')).toBeNull();
    expect(fzfMatchScore('^pan', 'Paneer')).toBe(3);
    expect(fzfMatchScore('tikka$', 'Paneer Tikka')).toBe(2);
    expect(fzfMatchScore("'butter mas", 'Paneer Butter Masala')).toBe(2);

    const ranked = fzfFilterAndRank(
      'tea',
      [
        { name: 'Super Tea House', freq: 50 },
        { name: 'Tea', freq: 1 },
        { name: 'Tea Latte', freq: 10 },
      ],
      (x) => x.name,
      (x) => x.freq
    );
    expect(ranked.map((x) => x.name)).toEqual([
      'Tea',
      'Tea Latte',
      'Super Tea House',
    ]);

    const tableScore = scoreHomeOrder({
      query: '5',
      orderNumber: '12',
      tableNumber: '5',
      itemNames: ['Paneer'],
      notes: null,
    });
    const itemScore = scoreHomeOrder({
      query: '5',
      orderNumber: '12',
      tableNumber: '1',
      itemNames: ['Combo 5'],
      notes: null,
    });
    expect(tableScore!).toBeGreaterThan(itemScore!);

    // Customer slip codes: keeps real order # prefix intact + deterministic 2-digit random suffix
    const seenCodes = new Set<string>();
    for (let n = 1; n <= 200; n++) {
      const c = encodeSlipOrderCode(n);
      expect(/^\d{3,}$/.test(c)).toBe(true);
      expect(c.slice(0, -2)).toBe(String(n));
      expect(seenCodes.has(c)).toBe(false);
      seenCodes.add(c);
      expect(decodeSlipOrderCode(c)).toBe(n);
    }
    expect(encodeSlipOrderCode(1)).not.toBe(encodeSlipOrderCode(2));
    expect(
      scoreHomeOrder({
        query: encodeSlipOrderCode(14),
        orderNumber: '14',
        slipCode: encodeSlipOrderCode(14),
        tableNumber: '2',
        itemNames: ['Paneer'],
        notes: null,
      })
    ).not.toBeNull();

    // Typo-tolerant fuzzy search (transpositions, extra/dropped chars)
    expect(fzfMatchScore('panner', 'Paneer Butter Masala')).not.toBeNull();
    expect(fzfMatchScore('briyani', 'Kolkata Chicken Biryani')).not.toBeNull();
    expect(fzfMatchScore('noodels', 'Veg Hakka Noodles')).not.toBeNull();
    expect(fzfMatchScore('chicekn', 'Chicken 65')).not.toBeNull();
    expect(fzfMatchScore('tikka', 'Paneer')).toBeNull();

    // Section/category search reveals every item inside that section
    const sectionItems = [
      { name: 'Veg Roll + Pepsi', cat: 'Combos', freq: 5 },
      { name: 'Chilli Paneer + Fried Rice', cat: 'Combos', freq: 2 },
      { name: 'Special Chicken Combo', cat: 'Mains', freq: 1 },
      { name: 'Plain Naan', cat: 'Breads', freq: 10 },
    ];
    const comboMatches = fzfFilterAndRank(
      'comob',
      sectionItems,
      (x) => x.name,
      (x) => x.freq,
      undefined,
      (x) => x.cat
    );
    expect(comboMatches.map((x) => x.name)).toEqual([
      'Special Chicken Combo',
      'Veg Roll + Pepsi',
      'Chilli Paneer + Fried Rice',
    ]);
  });

  it('enforces order atomicity, totals, node tree rules, payments, and reopen', async () => {
    const catId = await repo.addCategory('Mains');
    const exCheese = await repo.addExtra({ name: 'Cheese', priceMinor: 3000 });
    const exButter = await repo.addExtra({ name: 'Butter', priceMinor: 1500 });
    const itemId = await repo.addItem({
      name: 'Paneer Tikka',
      priceMinor: 25000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [exCheese],
    });
    const naanId = await repo.addItem({
      name: 'Naan',
      priceMinor: 5000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });

    const b1 = await repo.createBill();
    const b2 = await repo.createBill();
    await repo.voidBill(b2, 'Cancelled');
    const b3 = await repo.createBill();

    expect(repo.fetchDetail(b1)!.bill.orderNumber).toBe(1);
    expect(repo.fetchDetail(b2)!.bill.status).toBe('void');
    expect(repo.fetchDetail(b3)!.bill.orderNumber).toBe(3);

    const rootId = repo.fetchDetail(b1)!.rootNode.node.id;
    await expect(
      repo.addLine({
        billId: b1,
        nodeId: rootId,
        itemId,
        qty: 1,
        extras: [{ extraId: exButter, qty: 1 }],
      })
    ).rejects.toThrow(/not allowed/);

    await repo.addLine({
      billId: b1,
      nodeId: rootId,
      itemId,
      qty: 2,
      extras: [{ extraId: exCheese, qty: 1 }],
    });
    expect(repo.fetchDetail(b1)!.bill.totalMinor).toBe(56000);

    // Depth cap 5 + cycle move + auto-prune
    const n2 = await repo.addChildNode(b1, rootId, 'R2');
    const n3 = await repo.addChildNode(b1, n2, 'R3');
    const n4 = await repo.addChildNode(b1, n3, 'R4');
    const n5 = await repo.addChildNode(b1, n4, 'R5');
    await expect(repo.addChildNode(b1, n5, 'R6')).rejects.toThrow(/depth of 5/);
    await expect(repo.moveNode(b1, n2, n4)).rejects.toThrow(/descendant/);

    const l5 = await repo.addLine({ billId: b1, nodeId: n5, itemId: naanId, qty: 1 });
    await repo.deleteLine(b1, l5);
    expect(repo.fetchDetail(b1)!.nodesById.has(n5)).toBe(false);

    // Partial + split payments + reopen (note required for 'other', optional for zomato/swiggy)
    await expect(
      repo.addPayments(b1, [{ method: 'other', amountMinor: 56000 }])
    ).rejects.toThrow(/Note is required/);

    await repo.addPayments(b1, [{ method: 'cash', amountMinor: 20000 }]);
    expect(repo.fetchDetail(b1)!.bill.status).toBe('open');
    await repo.addPayments(b1, [
      { method: 'zomato', amountMinor: 36000, note: 'Z-1' },
    ]);
    expect(repo.fetchDetail(b1)!.bill.status).toBe('paid');

    await repo.addLine({ billId: b1, nodeId: rootId, itemId: naanId, qty: 1 });
    const reopened = repo.fetchDetail(b1)!;
    expect(reopened.bill.isReopened).toBe(true);
    expect(reopened.bill.originalPaidMinor).toBe(56000);
    expect(reopened.needsPaymentReconfirm).toBe(true);

    // Exports
    const bills = repo.fetchDetailsInScope({ includeVoid: false });
    const csv = generateCsv(bills, true);
    expect(csv).toContain('Order #,Status,Service Type');
    expect(csv).toContain('Cash 200.00; Zomato 360.00');

    const xlsx = await generateXlsxBytes(bills, true);
    expect(xlsx.length).toBeGreaterThan(500);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx.buffer as ArrayBuffer);
    expect(wb.worksheets.length).toBe(1);
    const summaryWs = wb.getWorksheet('Summary')!;
    const summaryText = summaryWs
      .getSheetValues()
      .flat()
      .map((v) => String(v ?? ''))
      .join(' ');
    expect(summaryText).toContain('Service / Channel');
    expect(summaryText).toContain('By Table / Type');
    expect(summaryText).toContain('ORDERS LEDGER');
    expect(summaryText).toContain('Dish Ordered');

    const settings = repo.loadSettings();
    const pdf = generateExportPdfBytes(bills, settings, 'Today', true);
    expect(pdf.length).toBeGreaterThan(500);

    const slip = generateSlipPdfBytes(reopened, settings);
    expect(slip.length).toBeGreaterThan(500);
    const slipHtml = buildSlipHtml(reopened, settings);
    expect(slipHtml).toContain('80mm auto');
    const slipCode = encodeSlipOrderCode(reopened.bill.orderNumber);
    expect(slipHtml).toContain(`ORDER #${slipCode}`);
    expect(slipHtml).not.toContain('ORDER #1<');
    expect(slipHtml).toContain('₹');
    expect(engine.runQuickCheck()).toBe(true);

    // Day close marks bills in range with dayClosedAt while preserving all records.
    await repo.markBillsDayClosed(
      '2020-01-01T00:00:00.000Z',
      '2099-01-01T00:00:00.000Z'
    );
    const closedSummaries = repo.listSummaries();
    expect(closedSummaries.every((s) => s.bill.dayClosedAt !== null)).toBe(true);
  });

  it('marks order Completed only when both foodSent and paid are true', async () => {
    const catId = await repo.addCategory('Rolls');
    const itemId = await repo.addItem({
      name: 'Egg Roll',
      priceMinor: 6900,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });

    // Sequence A: Paid upfront -> still not Completed until Food Sent
    const billA = await repo.createBill();
    const rootA = repo.fetchDetail(billA)!.rootNode.node.id;
    await repo.addLine({
      billId: billA,
      nodeId: rootA,
      itemId,
      qty: 1,
    });
    await repo.addPayments(billA, [{ method: 'cash', amountMinor: 6900 }]);

    let detailA = repo.fetchDetail(billA)!;
    let summaryA = repo.listSummaries().find((s) => s.bill.id === billA)!;
    expect(detailA.bill.status).toBe('paid');
    expect(detailA.foodSent).toBe(false);
    expect(detailA.isCompleted).toBe(false);
    expect(summaryA.foodSent).toBe(false);
    expect(summaryA.isCompleted).toBe(false);

    await repo.markSent(billA);
    detailA = repo.fetchDetail(billA)!;
    summaryA = repo.listSummaries().find((s) => s.bill.id === billA)!;
    expect(detailA.bill.status).toBe('paid');
    expect(detailA.foodSent).toBe(true);
    expect(detailA.isCompleted).toBe(true);
    expect(summaryA.foodSent).toBe(true);
    expect(summaryA.isCompleted).toBe(true);

    // Sequence B: Food Sent first -> still not Completed until Paid
    const billB = await repo.createBill();
    const rootB = repo.fetchDetail(billB)!.rootNode.node.id;
    await repo.addLine({
      billId: billB,
      nodeId: rootB,
      itemId,
      qty: 2,
    });
    await repo.markSent(billB);

    let detailB = repo.fetchDetail(billB)!;
    let summaryB = repo.listSummaries().find((s) => s.bill.id === billB)!;
    expect(detailB.bill.status).toBe('sent');
    expect(detailB.foodSent).toBe(true);
    expect(detailB.isCompleted).toBe(false);
    expect(summaryB.foodSent).toBe(true);
    expect(summaryB.isCompleted).toBe(false);

    await repo.addPayments(billB, [{ method: 'online', amountMinor: 13800 }]);
    detailB = repo.fetchDetail(billB)!;
    summaryB = repo.listSummaries().find((s) => s.bill.id === billB)!;
    expect(detailB.bill.status).toBe('paid');
    expect(detailB.foodSent).toBe(true);
    expect(detailB.isCompleted).toBe(true);
    expect(summaryB.foodSent).toBe(true);
    expect(summaryB.isCompleted).toBe(true);
  });

  it('prevents and cleans up empty orders cleanly without wasting order numbers', async () => {
    const catId = await repo.addCategory('Rolls');
    const itemId = await repo.addItem({
      name: 'Egg Roll',
      priceMinor: 6900,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });

    const billWithDish = await repo.createBillWithLine({
      tableOrTakeaway: 'table',
      tableNumber: '3',
      notes: 'Spicy',
      itemId,
      qty: 2,
    });
    const d1 = repo.fetchDetail(billWithDish)!;
    expect(d1.bill.orderNumber).toBe(1);
    expect(d1.totalItemCount).toBe(1);
    expect(d1.bill.totalMinor).toBe(13800);

    // An empty open bill deleted via deleteEmptyOpenBill rolls back next_order_number
    const emptyBill = await repo.createBill();
    expect(repo.loadSettings().nextOrderNumber).toBe(3);
    const removed = await repo.deleteEmptyOpenBill(emptyBill);
    expect(removed).toBe(true);
    expect(repo.fetchDetail(emptyBill)).toBeNull();
    expect(repo.loadSettings().nextOrderNumber).toBe(2);

    // Non-empty order is never deleted by deleteEmptyOpenBill or purgeEmptyOpenBills
    expect(await repo.deleteEmptyOpenBill(billWithDish)).toBe(false);
    const staleEmpty = await repo.createBill();
    const purged = await repo.purgeEmptyOpenBills();
    expect(purged).toBe(1);
    expect(repo.fetchDetail(staleEmpty)).toBeNull();
    expect(repo.fetchDetail(billWithDish)).not.toBeNull();
  });

  it('builds aggregated dish previews on Home summaries and formats clean filenames', async () => {
    const catId = await repo.addCategory('Rolls');
    const rollId = await repo.addItem({
      name: 'Egg Roll',
      priceMinor: 6900,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });
    const noodlesId = await repo.addItem({
      name: 'Chicken Noodles',
      priceMinor: 14900,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });

    const billId = await repo.createBillWithLine({
      tableOrTakeaway: 'table',
      tableNumber: '5',
      itemId: rollId,
      qty: 2,
    });
    const detail = repo.fetchDetail(billId)!;
    const round2 = await repo.addChildNode(billId, detail.rootNode.node.id, 'Round 2');
    await repo.addLine({ billId, nodeId: round2, itemId: rollId, qty: 1 });
    await repo.addLine({ billId, nodeId: round2, itemId: noodlesId, qty: 2 });

    const summary = repo.listSummaries().find((s) => s.bill.id === billId)!;
    expect(summary.itemPreview).toEqual([
      { name: 'Egg Roll', qty: 3 },
      { name: 'Chicken Noodles', qty: 2 },
    ]);

    const dt = new Date('2026-12-02T21:15:00');
    expect(sanitizePathSegment('Table:5/VIP?*')).toBe('Table-5-VIP--');
    expect(
      buildReportPathSpec({
        kind: 'sales',
        format: 'pdf',
        startDate: '2026-12-02',
        endDate: '2026-12-02',
        now: dt,
      })
    ).toEqual({
      category: 'reports',
      subParts: ['Reports', '2026-12'],
      fileName: 'Sales-Report_2026-12-02.pdf',
    });
    expect(
      buildSlipPathSpec({
        orderNumber: 4,
        tableOrTakeaway: 'table',
        tableNumber: '5',
        createdAtIso: dt.toISOString(),
      })
    ).toEqual({
      category: 'slips',
      subParts: ['Slips', '2026-12-02'],
      fileName: 'Slip_Order-004_Table-5.pdf',
    });
    expect(
      buildBackupFilename({
        kind: 'pre_update',
        now: dt,
        fromVersion: '1.0.0',
        toVersion: '1.1.0',
      })
    ).toBe('Pre-Update_v1.0.0_to_v1.1.0_2026-12-02_09-15PM.db');
  });

  it('runs forward SQLite schema migrations safely and blocks downgrades', async () => {
    expect(readUserVersion(engine.raw)).toBe(LATEST_SCHEMA_VERSION);
    let snapshotTriggered = false;
    const res = await runForwardMigrations(engine.raw, {
      targetVersion: 3,
      migrations: [
        {
          fromVersion: 2,
          toVersion: 3,
          description: 'Add optional custom tag column',
          apply: (db) => {
            db.run('ALTER TABLE bills ADD COLUMN custom_tag TEXT NULL');
          },
        },
      ],
      onBeforeUpgrade: () => {
        snapshotTriggered = true;
      },
    });
    expect(snapshotTriggered).toBe(true);
    expect(res).toEqual({ migrated: true, fromVersion: 2, toVersion: 3 });
    expect(readUserVersion(engine.raw)).toBe(3);

    await expect(
      runForwardMigrations(engine.raw, { targetVersion: 2, migrations: [] })
    ).rejects.toThrow(/newer than this version/);
  });

  it('supports shortcodes, discounts, extra charges, delta KOT, split/merge/transfer, refunds, shifts, and reports', async () => {
    expect(parseShortcodeEntry('2*101')).toEqual({ qty: 2, code: '101' });
    expect(parseShortcodeEntry('105')).toEqual({ qty: 1, code: '105' });
    expect(splitAmountEvenly(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(computeCashChange(50000, 34500)).toBe(15500);
    expect(
      buildUpiPaymentUri({
        vpa: 'bistro@okicici',
        payeeName: 'Bistro',
        amountMinor: 25000,
        note: 'Order #1',
      })
    ).toContain('upi://pay?');

    const shiftId = await repo.openShift(100000);
    await repo.addCashMovement({
      shiftId,
      kind: 'out',
      amountMinor: 15000,
      reason: 'Ice',
    });

    const catId = await repo.addCategory('Rolls');
    const rollId = await repo.addItem({
      name: 'Egg Roll',
      priceMinor: 10000,
      categoryId: catId,
      isActive: true,
      shortcode: '101',
      dietType: 'egg',
      allowedExtraIds: [],
    });
    const momoId = await repo.addItem({
      name: 'Veg Momo',
      priceMinor: 8000,
      categoryId: catId,
      isActive: true,
      shortcode: '102',
      dietType: 'veg',
      allowedExtraIds: [],
    });

    const bill1 = await repo.createBillWithLine({
      tableOrTakeaway: 'table',
      channel: 'dine_in',
      tableNumber: '1',
      itemId: rollId,
      qty: 2,
    });
    const kot1 = await repo.sendKotDelta(bill1);
    expect(kot1?.items.length).toBe(1);
    expect(kot1?.items[0].qtyDelta).toBe(2);

    // Add another dish -> delta KOT should emit ONLY Veg Momo
    await repo.quickAdjustItemInNode({
      billId: bill1,
      nodeId: repo.fetchDetail(bill1)!.rootNode.node.id,
      itemId: momoId,
      delta: 1,
    });
    const kot2 = await repo.sendKotDelta(bill1);
    expect(kot2?.items.length).toBe(1);
    expect(kot2?.items[0].itemName).toBe('Veg Momo');
    expect(kot2?.items[0].qtyDelta).toBe(1);

    await repo.bumpKotBatch(kot1!.id);
    expect(repo.listKotBatches({ pendingOnly: true }).length).toBe(1);

    // Discount (10% = 1000 bps) + Packaging (2000 minor) on subtotal 28000 => 28000 - 2800 + 2000 = 27200
    await repo.setBillDiscount({
      billId: bill1,
      discountType: 'percent',
      discountValue: 1000,
      reason: 'VIP',
    });
    await repo.setBillExtraCharge({
      billId: bill1,
      amountMinor: 2000,
      label: 'Packaging',
    });
    expect(repo.fetchDetail(bill1)!.bill.totalMinor).toBe(27200);

    // Split Veg Momo onto a new bill
    const momoLine = repo
      .fetchDetail(bill1)!
      .flatLines.find((l) => l.itemId === momoId)!;
    const splitBillId = await repo.splitBillByLines(bill1, [
      { lineId: momoLine.id, qty: 1 },
    ]);
    expect(repo.fetchDetail(splitBillId)!.bill.totalMinor).toBe(8000);

    // Transfer & merge split bill back
    await repo.transferBillTable(splitBillId, '4');
    expect(repo.fetchDetail(splitBillId)!.bill.tableNumber).toBe('4');
    await repo.mergeBills(splitBillId, bill1);
    expect(repo.fetchDetail(splitBillId)!.bill.status).toBe('void');
    expect(repo.fetchDetail(bill1)!.bill.totalMinor).toBe(27200);

    // Settle cash & refund 2200
    await repo.addPayments(bill1, [{ method: 'cash', amountMinor: 27200 }]);
    await repo.recordRefund({
      billId: bill1,
      method: 'cash',
      amountMinor: 2200,
      reason: 'Spill',
    });

    // Shift expected cash: 100000 + 27200 - 15000 - 2200 = 110000
    const shiftSum = repo.getOpenShiftSummary()!;
    expect(shiftSum.expectedCashMinor).toBe(110000);
    const closed = await repo.closeShift({
      shiftId,
      countedCashMinor: 110000,
    });
    expect(closed.shift.varianceMinor).toBe(0);

    const report = repo.getSalesReport();
    expect(report.netSalesMinor).toBe(27200);
    expect(report.discountMinor).toBe(2800);
    expect(report.refundedMinor).toBe(2200);

    // 86 availability & bulk CSV import
    await repo.toggleItemAvailability(rollId, false);
    expect(repo.listItems().find((i) => i.id === rollId)?.isAvailable).toBe(false);
    const imp = await repo.bulkImportMenuRows([
      { category: 'Drinks', name: 'Masala Chai', priceMinor: 3000, shortcode: '501', dietType: 'veg' },
    ]);
    expect(imp).toEqual({ createdCategories: 1, upsertedItems: 1 });
  });

  it('generates crisp slip PDFs with wrapped long dish names and UPI QR code', async () => {
    const catId = await repo.addCategory('Specials');
    const longItemId = await repo.addItem({
      name: 'Extra Long Signature Tandoori Paneer Tikka Masala Platter with Garlic Naan',
      priceMinor: 42500,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [],
    });
    const billId = await repo.createBill({
      tableOrTakeaway: 'takeaway',
      channel: 'delivery',
      customerName: 'Aarav Sharma',
      notes: 'Please ring bell on arrival and pack chutney separately',
    });
    const rootId = repo.fetchDetail(billId)!.rootNode.node.id;
    await repo.addLine({
      billId,
      nodeId: rootId,
      itemId: longItemId,
      qty: 2,
      notes: 'Medium spicy, no onions',
    });
    await repo.setBillDiscount({
      billId,
      discountType: 'percent',
      discountValue: 1000,
      reason: 'VIP',
    });
    await repo.setBillExtraCharge({
      billId,
      amountMinor: 3000,
      label: 'Packaging',
    });

    const detail = repo.fetchDetail(billId)!;
    const baseSettings = {
      ...repo.loadSettings(),
      restaurantName: 'Bistro POS',
      restaurantAddress: '42 MG Road, Bengaluru',
      restaurantPhone: '080-12345678',
      upiVpa: 'bistro@okaxis',
      slipFooter: 'Thank you for ordering with Bistro!',
    };

    const pdf80 = generateSlipPdfBytes(detail, { ...baseSettings, slipPaperWidthMm: 80 });
    expect(pdf80.length).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(pdf80.slice(0, 4))).toBe('%PDF');

    const pdf58 = generateSlipPdfBytes(detail, { ...baseSettings, slipPaperWidthMm: 58 });
    expect(pdf58.length).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(pdf58.slice(0, 4))).toBe('%PDF');
  });
});
