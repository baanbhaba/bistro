import { localRangeToUtcBounds, nowUtcIso } from '../core/currency';
import { buildBackupFilename } from '../core/filenames';
import {
  computeBillDiscountMinor,
  computeBillGrandTotal,
  computeLineTotalMinor,
} from '../core/pricing';
import type {
  AppSettings,
  Bill,
  BillDetail,
  BillPayment,
  BillRefund,
  BillStatus,
  BillSummary,
  CashMovement,
  CashMovementKind,
  ComputedNode,
  DietType,
  DiscountType,
  ExportFormat,
  Extra,
  FloorTable,
  KotBatch,
  KotBatchItem,
  MenuCategory,
  MenuItem,
  OrderChannel,
  OrderLine,
  OrderLineExtra,
  OrderNode,
  PaymentMethod,
  PrinterMode,
  SalesReport,
  ShiftRecord,
  ShiftSummary,
  TableOrTakeaway,
  UndoAction,
} from '../types';
import { BistroSqliteEngine } from './database';
import { DEFAULT_SETTINGS } from './schema';

export interface ExtraSelectionInput {
  extraId: number;
  qty: number;
}

export interface PaymentDraft {
  method: PaymentMethod;
  amountMinor: number;
  note?: string;
}

export function computeLineTotal(
  unitPriceMinor: number,
  qty: number,
  extras: Array<{ priceMinor: number; qty: number }>,
  discountMinor = 0
): number {
  return computeLineTotalMinor(unitPriceMinor, qty, extras, discountMinor);
}

export class BistroRepository {
  private settingsCache: { ver: number; data: AppSettings } | null = null;
  private categoriesCache = new Map<boolean, { ver: number; data: MenuCategory[] }>();
  private extrasCache = new Map<boolean, { ver: number; data: Extra[] }>();
  private itemsCache = new Map<boolean, { ver: number; data: MenuItem[] }>();
  private tablesCache = new Map<boolean, { ver: number; data: FloorTable[] }>();
  private summariesCache: { ver: number; data: BillSummary[] } | null = null;

  constructor(private readonly engine: BistroSqliteEngine) {}

  // ---------------- SETTINGS ----------------

  loadSettings(): AppSettings {
    const ver = this.engine.dataVersion;
    if (this.settingsCache && this.settingsCache.ver === ver) {
      return this.settingsCache.data;
    }
    const rows = this.engine.queryAll<{ key: string; value: string }>(
      'SELECT key, value FROM settings'
    );
    const map: Record<string, string> = { ...DEFAULT_SETTINGS };
    for (const r of rows) map[r.key] = r.value;
    const rawFmt = map.default_export_format;
    const defaultExportFormat: ExportFormat =
      rawFmt === 'pdf' || rawFmt === 'csv' ? rawFmt : 'xlsx';
    const width = Number(map.slip_paper_width_mm) === 58 ? 58 : 80;
    const rawPrinterMode = map.printer_mode;
    const printerMode: PrinterMode =
      rawPrinterMode === 'os_device' || rawPrinterMode === 'network_escpos'
        ? rawPrinterMode
        : 'os_dialog';
    const data: AppSettings = {
      restaurantName: map.restaurant_name ?? '',
      restaurantAddress: map.restaurant_address ?? '',
      restaurantPhone: map.restaurant_phone ?? '',
      upiVpa: map.upi_vpa ?? '',
      slipFooter: map.slip_footer ?? 'Thank you for dining with us!',
      currencySymbol: map.currency_symbol || '₹',
      nextOrderNumber: Math.max(1, Number(map.next_order_number) || 1),
      nextKotNumber: Math.max(1, Number(map.next_kot_number) || 1),
      defaultExportFormat,
      slipPaperWidthMm: width,
      autoPrintKot: map.auto_print_kot === '1',
      autoBackupKeepDays: Math.max(1, Number(map.auto_backup_keep_days) || 7),
      lastAutoBackupAt: map.last_auto_backup_at ?? '',
      autoCloseNudgeEnabled: map.auto_close_nudge_enabled === '1',
      autoCloseNudgeTime: map.auto_close_nudge_time || '23:00',
      appVersion: map.app_version || '2.0.0',
      tableNumberEnabled: map.table_number_enabled === '1',
      printerMode,
      printerDeviceName: map.printer_device_name ?? '',
      printerHost: map.printer_host ?? '',
      printerPort: Math.max(1, Math.min(65535, Number(map.printer_port) || 9100)),
      printerAutoCut: map.printer_auto_cut !== '0',
      showPrepSlipPrint: map.show_prep_slip_print === '1',
    };
    this.settingsCache = { ver, data };
    return data;
  }

  async setSetting(key: string, value: string): Promise<void> {
    if (key === 'currency_symbol') {
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > 3) {
        throw new Error('Currency symbol must be 1 to 3 characters.');
      }
      value = trimmed;
    }
    await this.engine.transaction(() => {
      this.engine.run(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    });
  }

  async setSettingsBatch(entries: Record<string, string>): Promise<void> {
    await this.engine.transaction(() => {
      for (const [k, rawVal] of Object.entries(entries)) {
        let val = rawVal;
        if (k === 'currency_symbol') {
          const trimmed = val.trim();
          if (!trimmed || trimmed.length > 3) {
            throw new Error('Currency symbol must be 1 to 3 characters.');
          }
          val = trimmed;
        }
        this.engine.run(
          'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
          [k, val]
        );
      }
    });
  }

  async resetOrderCounter(): Promise<void> {
    await this.setSetting('next_order_number', '1');
  }

  shouldShowAutoCloseNudge(now: Date = new Date()): boolean {
    const settings = this.loadSettings();
    if (!settings.autoCloseNudgeEnabled) return false;
    const [hh, mm] = settings.autoCloseNudgeTime.split(':').map(Number);
    const threshold = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Number.isFinite(hh) ? hh : 23,
      Number.isFinite(mm) ? mm : 0,
      0,
      0
    );
    if (now < threshold) return false;
    const yyyy = String(now.getFullYear()).padStart(4, '0');
    const mon = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mon}-${day}`;
    const [startUtc, endUtc] = localRangeToUtcBounds(todayStr, todayStr);

    const ordRow = this.engine.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM bills WHERE created_at >= ? AND created_at < ?',
      [startUtc, endUtc]
    );
    if (!ordRow || Number(ordRow.cnt) === 0) return false;

    const closedRow = this.engine.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM bills WHERE created_at >= ? AND created_at < ? AND day_closed_at IS NOT NULL',
      [startUtc, endUtc]
    );
    return Number(closedRow?.cnt ?? 0) === 0;
  }

  async runAutoBackupIfDue(now: Date = new Date()): Promise<void> {
    const settings = this.loadSettings();
    if (settings.lastAutoBackupAt) {
      const last = new Date(settings.lastAutoBackupAt);
      if (
        !Number.isNaN(last.getTime()) &&
        now.getTime() - last.getTime() < 24 * 60 * 60 * 1000
      ) {
        return;
      }
    }
    const name = buildBackupFilename({ kind: 'auto', now });
    await this.engine.saveBackupSnapshot(
      name,
      this.engine.exportBytes(),
      Math.max(7, settings.autoBackupKeepDays)
    );
    await this.setSetting('last_auto_backup_at', now.toISOString());
  }

  // ---------------- MENU ----------------

  listCategories(activeOnly = false): MenuCategory[] {
    const ver = this.engine.dataVersion;
    const hit = this.categoriesCache.get(activeOnly);
    if (hit && hit.ver === ver) return hit.data;

    const where = activeOnly ? 'WHERE c.is_active = 1' : '';
    const rows = this.engine.queryAll<{
      id: number;
      name: string;
      sort_order: number;
      is_active: number;
      created_at: string;
      item_count: number;
    }>(`
      SELECT c.*, (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id) AS item_count
      FROM categories c
      ${where}
      ORDER BY c.sort_order ASC, c.name ASC
    `);
    const data = rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      sortOrder: Number(r.sort_order),
      isActive: Number(r.is_active) === 1,
      createdAt: r.created_at,
      itemCount: Number(r.item_count),
    }));
    this.categoriesCache.set(activeOnly, { ver, data });
    return data;
  }

  listExtras(activeOnly = false): Extra[] {
    const ver = this.engine.dataVersion;
    const hit = this.extrasCache.get(activeOnly);
    if (hit && hit.ver === ver) return hit.data;

    const where = activeOnly ? 'WHERE is_active = 1' : '';
    const rows = this.engine.queryAll<{
      id: number;
      name: string;
      price_minor: number;
      is_active: number;
      created_at: string;
    }>(`SELECT * FROM extras ${where} ORDER BY name ASC`);
    const data = rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      priceMinor: Number(r.price_minor),
      isActive: Number(r.is_active) === 1,
      createdAt: r.created_at,
    }));
    this.extrasCache.set(activeOnly, { ver, data });
    return data;
  }

  listItems(activeOnly = false): MenuItem[] {
    const ver = this.engine.dataVersion;
    const hit = this.itemsCache.get(activeOnly);
    if (hit && hit.ver === ver) return hit.data;

    const where = activeOnly ? 'WHERE i.is_active = 1 AND c.is_active = 1' : '';
    const itemRows = this.engine.queryAll<{
      id: number;
      name: string;
      price_minor: number;
      category_id: number;
      is_active: number;
      is_available: number | null;
      shortcode: string | null;
      diet_type: string | null;
      sort_order: number;
      created_at: string;
      category_name: string;
    }>(`
      SELECT i.*, c.name AS category_name
      FROM items i
      JOIN categories c ON c.id = i.category_id
      ${where}
      ORDER BY c.sort_order ASC, i.sort_order ASC, i.name ASC
    `);

    const linkRows = this.engine.queryAll<{ item_id: number; extra_id: number }>(
      'SELECT item_id, extra_id FROM item_extras'
    );
    const extrasMap = new Map<number, number[]>();
    for (const lr of linkRows) {
      const itemId = Number(lr.item_id);
      const list = extrasMap.get(itemId) ?? [];
      list.push(Number(lr.extra_id));
      extrasMap.set(itemId, list);
    }

    const sevenDaysAgo = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
    const freqRows = this.engine.queryAll<{ item_id: number; freq: number }>(
      `
      SELECT ol.item_id, COALESCE(SUM(ol.qty), 0) AS freq
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      JOIN bills b ON b.id = onode.bill_id
      WHERE b.status != 'void' AND ol.created_at >= ?
      GROUP BY ol.item_id
    `,
      [sevenDaysAgo]
    );
    const freqMap = new Map<number, number>();
    for (const fr of freqRows) {
      freqMap.set(Number(fr.item_id), Number(fr.freq));
    }

    const data: MenuItem[] = itemRows.map((r) => {
      const id = Number(r.id);
      const diet = r.diet_type ?? 'none';
      const dietType: DietType =
        diet === 'veg' || diet === 'non_veg' || diet === 'egg' || diet === 'drink'
          ? diet
          : 'none';
      return {
        id,
        name: r.name,
        priceMinor: Number(r.price_minor),
        categoryId: Number(r.category_id),
        isActive: Number(r.is_active) === 1,
        isAvailable: r.is_available === null ? true : Number(r.is_available) === 1,
        shortcode: r.shortcode ? String(r.shortcode) : null,
        dietType,
        sortOrder: Number(r.sort_order),
        createdAt: r.created_at,
        allowedExtraIds: extrasMap.get(id) ?? [],
        recentFrequency: freqMap.get(id) ?? 0,
        categoryName: r.category_name,
      };
    });
    this.itemsCache.set(activeOnly, { ver, data });
    return data;
  }

  async addCategory(name: string): Promise<number> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Category name is required.');
    return this.engine.transaction(() => {
      const maxRow = this.engine.queryOne<{ m: number }>(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories'
      );
      this.engine.run(
        'INSERT INTO categories (name, sort_order, is_active, created_at) VALUES (?, ?, 1, ?)',
        [trimmed, Number(maxRow?.m ?? -1) + 1, nowUtcIso()]
      );
      return this.engine.lastInsertRowId();
    });
  }

  async updateCategory(
    id: number,
    name: string,
    isActive: boolean
  ): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Category name is required.');
    await this.engine.transaction(() => {
      this.engine.run(
        'UPDATE categories SET name = ?, is_active = ? WHERE id = ?',
        [trimmed, isActive ? 1 : 0, id]
      );
    });
  }

  async moveCategory(id: number, direction: -1 | 1): Promise<void> {
    await this.engine.transaction(() => {
      const cats = this.engine.queryAll<{ id: number }>(
        'SELECT id FROM categories ORDER BY sort_order ASC, name ASC'
      );
      const idx = cats.findIndex((c) => Number(c.id) === id);
      const targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= cats.length) return;
      const reordered = [...cats];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved);
      reordered.forEach((c, i) => {
        this.engine.run('UPDATE categories SET sort_order = ? WHERE id = ?', [
          i,
          Number(c.id),
        ]);
      });
    });
  }

  async deleteCategory(id: number): Promise<void> {
    await this.engine.transaction(() => {
      const cntRow = this.engine.queryOne<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM items WHERE category_id = ?',
        [id]
      );
      if (Number(cntRow?.cnt ?? 0) > 0) {
        throw new Error('Cannot delete category with items. Move or delete items first.');
      }
      this.engine.run('DELETE FROM categories WHERE id = ?', [id]);
    });
  }

  async addItem(input: {
    name: string;
    priceMinor: number;
    categoryId: number;
    isActive: boolean;
    isAvailable?: boolean;
    shortcode?: string | null;
    dietType?: DietType;
    allowedExtraIds: number[];
  }): Promise<number> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('Item name is required.');
    if (input.priceMinor < 0) throw new Error('Price must be 0 or greater.');
    const shortcode = input.shortcode?.trim() || null;
    const dietType = input.dietType ?? 'none';
    return this.engine.transaction(() => {
      if (shortcode) {
        const dup = this.engine.queryOne<{ id: number }>(
          'SELECT id FROM items WHERE LOWER(shortcode) = ?',
          [shortcode.toLowerCase()]
        );
        if (dup) throw new Error(`Shortcode "${shortcode}" is already used.`);
      }
      const maxRow = this.engine.queryOne<{ m: number }>(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM items WHERE category_id = ?',
        [input.categoryId]
      );
      this.engine.run(
        'INSERT INTO items (name, price_minor, category_id, is_active, is_available, shortcode, diet_type, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          trimmed,
          input.priceMinor,
          input.categoryId,
          input.isActive ? 1 : 0,
          input.isAvailable === false ? 0 : 1,
          shortcode,
          dietType,
          Number(maxRow?.m ?? -1) + 1,
          nowUtcIso(),
        ]
      );
      const itemId = this.engine.lastInsertRowId();
      for (const exId of new Set(input.allowedExtraIds)) {
        this.engine.run(
          'INSERT INTO item_extras (item_id, extra_id) VALUES (?, ?)',
          [itemId, exId]
        );
      }
      return itemId;
    });
  }

  async updateItem(input: {
    id: number;
    name: string;
    priceMinor: number;
    categoryId: number;
    isActive: boolean;
    isAvailable?: boolean;
    shortcode?: string | null;
    dietType?: DietType;
    allowedExtraIds: number[];
  }): Promise<void> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('Item name is required.');
    if (input.priceMinor < 0) throw new Error('Price must be 0 or greater.');
    const shortcode = input.shortcode?.trim() || null;
    const dietType = input.dietType ?? 'none';
    await this.engine.transaction(() => {
      if (shortcode) {
        const dup = this.engine.queryOne<{ id: number }>(
          'SELECT id FROM items WHERE LOWER(shortcode) = ? AND id != ?',
          [shortcode.toLowerCase(), input.id]
        );
        if (dup) throw new Error(`Shortcode "${shortcode}" is already used.`);
      }
      this.engine.run(
        'UPDATE items SET name = ?, price_minor = ?, category_id = ?, is_active = ?, is_available = ?, shortcode = ?, diet_type = ? WHERE id = ?',
        [
          trimmed,
          input.priceMinor,
          input.categoryId,
          input.isActive ? 1 : 0,
          input.isAvailable === false ? 0 : 1,
          shortcode,
          dietType,
          input.id,
        ]
      );
      this.engine.run('DELETE FROM item_extras WHERE item_id = ?', [input.id]);
      for (const exId of new Set(input.allowedExtraIds)) {
        this.engine.run(
          'INSERT INTO item_extras (item_id, extra_id) VALUES (?, ?)',
          [input.id, exId]
        );
      }
    });
  }

  async toggleItemAvailability(itemId: number, isAvailable: boolean): Promise<void> {
    await this.engine.transaction(() => {
      this.engine.run('UPDATE items SET is_available = ? WHERE id = ?', [
        isAvailable ? 1 : 0,
        itemId,
      ]);
    });
  }

  async bulkImportMenuRows(
    rows: Array<{
      category: string;
      name: string;
      priceMinor: number;
      shortcode?: string | null;
      dietType?: DietType;
    }>
  ): Promise<{ createdCategories: number; upsertedItems: number }> {
    return this.engine.transaction(() => {
      let createdCategories = 0;
      let upsertedItems = 0;
      const now = nowUtcIso();

      const catMap = new Map<string, number>();
      const existingCats = this.engine.queryAll<{ id: number; name: string }>(
        'SELECT id, name FROM categories'
      );
      for (const c of existingCats) {
        catMap.set(c.name.trim().toLowerCase(), Number(c.id));
      }

      for (const row of rows) {
        const catName = row.category.trim();
        const itemName = row.name.trim();
        if (!catName || !itemName || row.priceMinor < 0) continue;

        let catId = catMap.get(catName.toLowerCase());
        if (!catId) {
          const maxC = this.engine.queryOne<{ m: number }>(
            'SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories'
          );
          this.engine.run(
            'INSERT INTO categories (name, sort_order, is_active, created_at) VALUES (?, ?, 1, ?)',
            [catName, Number(maxC?.m ?? -1) + 1, now]
          );
          catId = this.engine.lastInsertRowId();
          catMap.set(catName.toLowerCase(), catId);
          createdCategories++;
        }

        const existingItem = this.engine.queryOne<{ id: number }>(
          'SELECT id FROM items WHERE category_id = ? AND LOWER(name) = ?',
          [catId, itemName.toLowerCase()]
        );
        const sc = row.shortcode?.trim() || null;
        const diet = row.dietType ?? 'none';

        if (existingItem) {
          this.engine.run(
            'UPDATE items SET price_minor = ?, shortcode = COALESCE(?, shortcode), diet_type = ?, is_active = 1 WHERE id = ?',
            [row.priceMinor, sc, diet, Number(existingItem.id)]
          );
        } else {
          const maxI = this.engine.queryOne<{ m: number }>(
            'SELECT COALESCE(MAX(sort_order), -1) AS m FROM items WHERE category_id = ?',
            [catId]
          );
          this.engine.run(
            'INSERT INTO items (name, price_minor, category_id, is_active, is_available, shortcode, diet_type, sort_order, created_at) VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?)',
            [
              itemName,
              row.priceMinor,
              catId,
              sc,
              diet,
              Number(maxI?.m ?? -1) + 1,
              now,
            ]
          );
        }
        upsertedItems++;
      }
      return { createdCategories, upsertedItems };
    });
  }

  async moveItemWithinCategory(itemId: number, direction: -1 | 1): Promise<void> {
    await this.engine.transaction(() => {
      const row = this.engine.queryOne<{ category_id: number }>(
        'SELECT category_id FROM items WHERE id = ?',
        [itemId]
      );
      if (!row) return;
      const items = this.engine.queryAll<{ id: number }>(
        'SELECT id FROM items WHERE category_id = ? ORDER BY sort_order ASC, name ASC',
        [Number(row.category_id)]
      );
      const idx = items.findIndex((i) => Number(i.id) === itemId);
      const targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= items.length) return;
      const reordered = [...items];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved);
      reordered.forEach((item, i) => {
        this.engine.run('UPDATE items SET sort_order = ? WHERE id = ?', [
          i,
          Number(item.id),
        ]);
      });
    });
  }

  async deleteItem(itemId: number): Promise<void> {
    await this.engine.transaction(() => {
      const nonVoid = this.engine.queryOne<{ cnt: number }>(
        `
        SELECT COUNT(*) AS cnt
        FROM order_lines ol
        JOIN order_nodes n ON n.id = ol.node_id
        JOIN bills b ON b.id = n.bill_id
        WHERE ol.item_id = ? AND b.status != 'void'
      `,
        [itemId]
      );
      if (Number(nonVoid?.cnt ?? 0) > 0) {
        throw new Error('Item is used in active orders. Deactivate instead.');
      }
      const voidBills = this.engine.queryAll<{ id: number }>(
        `
        SELECT DISTINCT b.id
        FROM order_lines ol
        JOIN order_nodes n ON n.id = ol.node_id
        JOIN bills b ON b.id = n.bill_id
        WHERE ol.item_id = ? AND b.status = 'void'
      `,
        [itemId]
      );
      this.engine.run('DELETE FROM order_lines WHERE item_id = ?', [itemId]);
      this.engine.run('DELETE FROM items WHERE id = ?', [itemId]);
      const now = nowUtcIso();
      for (const vb of voidBills) {
        this.recomputeBillTotalSync(Number(vb.id), now);
      }
    });
  }

  async addExtra(input: {
    name: string;
    priceMinor: number;
    isActive?: boolean;
  }): Promise<number> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('Extra name is required.');
    if (input.priceMinor < 0) throw new Error('Price must be 0 or greater.');
    return this.engine.transaction(() => {
      this.engine.run(
        'INSERT INTO extras (name, price_minor, is_active, created_at) VALUES (?, ?, ?, ?)',
        [trimmed, input.priceMinor, input.isActive === false ? 0 : 1, nowUtcIso()]
      );
      return this.engine.lastInsertRowId();
    });
  }

  async updateExtra(input: {
    id: number;
    name: string;
    priceMinor: number;
    isActive: boolean;
  }): Promise<void> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('Extra name is required.');
    if (input.priceMinor < 0) throw new Error('Price must be 0 or greater.');
    await this.engine.transaction(() => {
      this.engine.run(
        'UPDATE extras SET name = ?, price_minor = ?, is_active = ? WHERE id = ?',
        [trimmed, input.priceMinor, input.isActive ? 1 : 0, input.id]
      );
    });
  }

  async deleteExtra(extraId: number): Promise<void> {
    await this.engine.transaction(() => {
      const nonVoid = this.engine.queryOne<{ cnt: number }>(
        `
        SELECT COUNT(*) AS cnt
        FROM order_line_extras ole
        JOIN order_lines ol ON ol.id = ole.order_line_id
        JOIN order_nodes n ON n.id = ol.node_id
        JOIN bills b ON b.id = n.bill_id
        WHERE ole.extra_id = ? AND b.status != 'void'
      `,
        [extraId]
      );
      if (Number(nonVoid?.cnt ?? 0) > 0) {
        throw new Error('Extra is used in active orders. Deactivate instead.');
      }
      const affected = this.engine.queryAll<{ bill_id: number }>(
        `
        SELECT DISTINCT n.bill_id
        FROM order_line_extras ole
        JOIN order_lines ol ON ol.id = ole.order_line_id
        JOIN order_nodes n ON n.id = ol.node_id
        WHERE ole.extra_id = ?
      `,
        [extraId]
      );
      this.engine.run('DELETE FROM order_line_extras WHERE extra_id = ?', [
        extraId,
      ]);
      const now = nowUtcIso();
      for (const row of affected) {
        const billId = Number(row.bill_id);
        const lines = this.engine.queryAll<{
          id: number;
          unit_price_minor: number;
          qty: number;
          discount_minor: number;
        }>(
          `
          SELECT ol.id, ol.unit_price_minor, ol.qty, ol.discount_minor
          FROM order_lines ol
          JOIN order_nodes n ON n.id = ol.node_id
          WHERE n.bill_id = ?
        `,
          [billId]
        );
        for (const l of lines) {
          const exRows = this.engine.queryAll<{
            price_minor: number;
            qty: number;
          }>(
            'SELECT price_minor, qty FROM order_line_extras WHERE order_line_id = ?',
            [Number(l.id)]
          );
          const lineTotal = computeLineTotalMinor(
            Number(l.unit_price_minor),
            Number(l.qty),
            exRows.map((x) => ({
              priceMinor: Number(x.price_minor),
              qty: Number(x.qty),
            })),
            Number(l.discount_minor ?? 0)
          );
          this.engine.run(
            'UPDATE order_lines SET line_total_minor = ? WHERE id = ?',
            [lineTotal, Number(l.id)]
          );
        }
        this.recomputeBillTotalSync(billId, now);
      }
      this.engine.run('DELETE FROM extras WHERE id = ?', [extraId]);
    });
  }

  // ---------------- FLOOR TABLES ----------------

  listFloorTables(activeOnly = false): FloorTable[] {
    const ver = this.engine.dataVersion;
    const hit = this.tablesCache.get(activeOnly);
    if (hit && hit.ver === ver) return hit.data;

    const where = activeOnly ? 'WHERE is_active = 1' : '';
    const rows = this.engine.queryAll<{
      id: number;
      name: string;
      zone: string;
      capacity: number;
      sort_order: number;
      is_active: number;
    }>(`SELECT * FROM floor_tables ${where} ORDER BY zone ASC, sort_order ASC, name ASC`);

    const data: FloorTable[] = rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      zone: String(r.zone),
      capacity: Number(r.capacity),
      sortOrder: Number(r.sort_order),
      isActive: Number(r.is_active) === 1,
    }));
    this.tablesCache.set(activeOnly, { ver, data });
    return data;
  }

  async addFloorTable(input: {
    name: string;
    zone: string;
    capacity: number;
  }): Promise<number> {
    const name = input.name.trim();
    const zone = input.zone.trim() || 'Main Hall';
    if (!name) throw new Error('Table name is required.');
    const cap = Math.max(1, Math.floor(input.capacity));
    return this.engine.transaction(() => {
      const maxRow = this.engine.queryOne<{ m: number }>(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM floor_tables'
      );
      this.engine.run(
        'INSERT INTO floor_tables (name, zone, capacity, sort_order, is_active) VALUES (?, ?, ?, ?, 1)',
        [name, zone, cap, Number(maxRow?.m ?? -1) + 1]
      );
      return this.engine.lastInsertRowId();
    });
  }

  async updateFloorTable(input: {
    id: number;
    name: string;
    zone: string;
    capacity: number;
    isActive: boolean;
  }): Promise<void> {
    const name = input.name.trim();
    const zone = input.zone.trim() || 'Main Hall';
    if (!name) throw new Error('Table name is required.');
    const cap = Math.max(1, Math.floor(input.capacity));
    await this.engine.transaction(() => {
      this.engine.run(
        'UPDATE floor_tables SET name = ?, zone = ?, capacity = ?, is_active = ? WHERE id = ?',
        [name, zone, cap, input.isActive ? 1 : 0, input.id]
      );
    });
  }

  async deleteFloorTable(id: number): Promise<void> {
    await this.engine.transaction(() => {
      this.engine.run('DELETE FROM floor_tables WHERE id = ?', [id]);
    });
  }

  // ---------------- BILLS ----------------

  listSummaries(): BillSummary[] {
    const ver = this.engine.dataVersion;
    if (this.summariesCache && this.summariesCache.ver === ver) {
      return this.summariesCache.data;
    }

    const billRows = this.engine.queryAll<
      Record<string, unknown> & { item_count: number; dish_count: number }
    >(`
      SELECT b.*,
        COALESCE((
          SELECT COUNT(*)
          FROM order_lines ol
          JOIN order_nodes onode ON onode.id = ol.node_id
          WHERE onode.bill_id = b.id
        ), 0) AS item_count,
        COALESCE((
          SELECT SUM(ol.qty)
          FROM order_lines ol
          JOIN order_nodes onode ON onode.id = ol.node_id
          WHERE onode.bill_id = b.id
        ), 0) AS dish_count
      FROM bills b
      ORDER BY b.created_at DESC, b.id DESC
    `);
    if (billRows.length === 0) {
      this.summariesCache = { ver, data: [] };
      return [];
    }

    const payRows = this.engine.queryAll<{
      bill_id: number;
      method: PaymentMethod;
      amount_minor: number;
    }>(
      'SELECT bill_id, method, amount_minor FROM bill_payments ORDER BY bill_id ASC, created_at ASC, id ASC'
    );
    const paidMap = new Map<number, number>();
    const methodsMap = new Map<number, PaymentMethod[]>();
    for (const pr of payRows) {
      const bid = Number(pr.bill_id);
      paidMap.set(bid, (paidMap.get(bid) ?? 0) + Number(pr.amount_minor));
      const mList = methodsMap.get(bid) ?? [];
      mList.push(pr.method);
      methodsMap.set(bid, mList);
    }

    const refundRows = this.engine.queryAll<{
      bill_id: number;
      amount_minor: number;
    }>('SELECT bill_id, amount_minor FROM bill_refunds');
    const refundMap = new Map<number, number>();
    for (const rr of refundRows) {
      const bid = Number(rr.bill_id);
      refundMap.set(bid, (refundMap.get(bid) ?? 0) + Number(rr.amount_minor));
    }

    const nodeRows = this.engine.queryAll<{
      bill_id: number;
      updated_at: string;
      sent_at: string | null;
    }>('SELECT bill_id, updated_at, sent_at FROM order_nodes');
    const nodesMap = new Map<
      number,
      Array<{ updated_at: string; sent_at: string | null }>
    >();
    for (const nr of nodeRows) {
      const bid = Number(nr.bill_id);
      const list = nodesMap.get(bid) ?? [];
      list.push({ updated_at: nr.updated_at, sent_at: nr.sent_at });
      nodesMap.set(bid, list);
    }

    const lineRows = this.engine.queryAll<{
      bill_id: number;
      name: string;
      qty: number;
      sent_qty: number;
      notes: string | null;
    }>(`
      SELECT n.bill_id, i.name, ol.qty, ol.sent_qty, ol.notes
      FROM order_lines ol
      JOIN order_nodes n ON n.id = ol.node_id
      JOIN items i ON i.id = ol.item_id
      ORDER BY ol.created_at ASC, ol.id ASC
    `);
    const namesMap = new Map<number, string[]>();
    const previewQtyMap = new Map<number, Map<string, number>>();
    const previewNotesMap = new Map<number, Map<string, Set<string>>>();
    const unsentLineMap = new Map<number, boolean>();
    for (const row of lineRows) {
      const bid = Number(row.bill_id);
      let qMap = previewQtyMap.get(bid);
      if (!qMap) {
        qMap = new Map<string, number>();
        previewQtyMap.set(bid, qMap);
        namesMap.set(bid, []);
      }
      if (!qMap.has(row.name)) {
        namesMap.get(bid)!.push(row.name);
      }
      qMap.set(row.name, (qMap.get(row.name) ?? 0) + Number(row.qty));
      const noteText = typeof row.notes === 'string' ? row.notes.trim() : '';
      if (noteText) {
        let nMap = previewNotesMap.get(bid);
        if (!nMap) {
          nMap = new Map<string, Set<string>>();
          previewNotesMap.set(bid, nMap);
        }
        let nSet = nMap.get(row.name);
        if (!nSet) {
          nSet = new Set<string>();
          nMap.set(row.name, nSet);
        }
        nSet.add(noteText);
      }
      if (Number(row.qty) > Number(row.sent_qty ?? 0)) {
        unsentLineMap.set(bid, true);
      }
    }

    const data = billRows.map((row) => {
      const bill = this.mapBill(row);
      const bNodes = nodesMap.get(bill.id) ?? [];
      const previouslySent =
        bill.status === 'sent' || bNodes.some((n) => n.sent_at !== null);
      const foodSent = bNodes.some((n) => n.sent_at !== null);
      const isCompleted = foodSent && bill.status === 'paid';
      const hasUnsentChanges =
        (previouslySent && (unsentLineMap.get(bill.id) ?? false)) ||
        bNodes.some((n) =>
          n.sent_at === null ? previouslySent : n.updated_at > n.sent_at
        );
      const qMap = previewQtyMap.get(bill.id);
      const nMap = previewNotesMap.get(bill.id);
      const itemPreview = qMap
        ? [...qMap.entries()].map(([name, qty]) => {
            const notesSet = nMap?.get(name);
            return notesSet && notesSet.size > 0
              ? { name, qty, notes: [...notesSet] }
              : { name, qty };
          })
        : [];

      return {
        bill,
        itemCount: Number(row.item_count),
        dishCount: Number(row.dish_count),
        paidMinor: paidMap.get(bill.id) ?? 0,
        refundedMinor: refundMap.get(bill.id) ?? 0,
        paymentMethods: methodsMap.get(bill.id) ?? [],
        hasUnsentChanges,
        foodSent,
        isCompleted,
        itemNames: namesMap.get(bill.id) ?? [],
        itemPreview,
      };
    });

    this.summariesCache = { ver, data };
    return data;
  }

  fetchDetail(billId: number): BillDetail | null {
    const billRow = this.engine.queryOne<Record<string, unknown>>(
      'SELECT * FROM bills WHERE id = ?',
      [billId]
    );
    if (!billRow) return null;
    const bill = this.mapBill(billRow);

    const nodeRows = this.engine.queryAll<Record<string, unknown>>(
      'SELECT * FROM order_nodes WHERE bill_id = ? ORDER BY sort_order ASC, id ASC',
      [billId]
    );
    const nodes: OrderNode[] = nodeRows.map((r) => ({
      id: Number(r.id),
      billId: Number(r.bill_id),
      parentNodeId:
        r.parent_node_id === null ? null : Number(r.parent_node_id),
      label: String(r.label),
      sortOrder: Number(r.sort_order),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at ?? r.created_at),
      sentAt: r.sent_at === null ? null : String(r.sent_at),
    }));

    const lineRows = this.engine.queryAll<Record<string, unknown>>(
      `
      SELECT ol.*, i.name AS item_name
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      JOIN items i ON i.id = ol.item_id
      WHERE onode.bill_id = ?
      ORDER BY ol.created_at ASC, ol.id ASC
    `,
      [billId]
    );

    const extraRows = this.engine.queryAll<Record<string, unknown>>(
      `
      SELECT ole.*, e.name AS extra_name
      FROM order_line_extras ole
      JOIN extras e ON e.id = ole.extra_id
      JOIN order_lines ol ON ol.id = ole.order_line_id
      JOIN order_nodes onode ON onode.id = ol.node_id
      WHERE onode.bill_id = ?
      ORDER BY ole.id ASC
    `,
      [billId]
    );
    const extrasByLine = new Map<number, OrderLineExtra[]>();
    for (const er of extraRows) {
      const lid = Number(er.order_line_id);
      const list = extrasByLine.get(lid) ?? [];
      list.push({
        id: Number(er.id),
        orderLineId: lid,
        extraId: Number(er.extra_id),
        extraName: String(er.extra_name),
        priceMinor: Number(er.price_minor),
        qty: Number(er.qty),
      });
      extrasByLine.set(lid, list);
    }

    const lines: OrderLine[] = lineRows.map((lr) => {
      const id = Number(lr.id);
      return {
        id,
        nodeId: Number(lr.node_id),
        itemId: Number(lr.item_id),
        itemName: String(lr.item_name),
        qty: Number(lr.qty),
        sentQty: Number(lr.sent_qty ?? 0),
        unitPriceMinor: Number(lr.unit_price_minor),
        discountMinor: Number(lr.discount_minor ?? 0),
        lineTotalMinor: Number(lr.line_total_minor),
        notes: lr.notes === null ? null : String(lr.notes),
        createdAt: String(lr.created_at),
        extras: extrasByLine.get(id) ?? [],
      };
    });

    const payRows = this.engine.queryAll<Record<string, unknown>>(
      'SELECT * FROM bill_payments WHERE bill_id = ? ORDER BY created_at ASC, id ASC',
      [billId]
    );
    const payments: BillPayment[] = payRows.map((pr) => ({
      id: Number(pr.id),
      billId: Number(pr.bill_id),
      method: pr.method as PaymentMethod,
      amountMinor: Number(pr.amount_minor),
      note: pr.note === null ? null : String(pr.note),
      createdAt: String(pr.created_at),
    }));

    const refRows = this.engine.queryAll<Record<string, unknown>>(
      'SELECT * FROM bill_refunds WHERE bill_id = ? ORDER BY created_at ASC, id ASC',
      [billId]
    );
    const refunds: BillRefund[] = refRows.map((rr) => ({
      id: Number(rr.id),
      billId: Number(rr.bill_id),
      method: rr.method as PaymentMethod,
      amountMinor: Number(rr.amount_minor),
      reason: String(rr.reason),
      createdAt: String(rr.created_at),
    }));

    return this.buildTree(bill, nodes, lines, payments, refunds);
  }

  fetchDetailsInScope(opts: {
    billId?: number;
    startUtcIso?: string;
    endUtcExclusiveIso?: string;
    includeVoid?: boolean;
  }): BillDetail[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (opts.billId !== undefined) {
      clauses.push('id = ?');
      args.push(opts.billId);
    }
    if (opts.startUtcIso && opts.endUtcExclusiveIso) {
      clauses.push('created_at >= ? AND created_at < ?');
      args.push(opts.startUtcIso, opts.endUtcExclusiveIso);
    }
    if (!opts.includeVoid) {
      clauses.push("status != 'void'");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.engine.queryAll<{ id: number }>(
      `SELECT id FROM bills ${where} ORDER BY created_at ASC, id ASC`,
      args
    );
    const out: BillDetail[] = [];
    for (const r of rows) {
      const detail = this.fetchDetail(Number(r.id));
      if (detail) out.push(detail);
    }
    return out;
  }

  private _createBillSync(opts?: {
    tableOrTakeaway?: TableOrTakeaway;
    channel?: OrderChannel;
    tableNumber?: string | null;
    guestCount?: number;
    customerName?: string | null;
    customerPhone?: string | null;
    notes?: string | null;
  }): { billId: number; rootNodeId: number; orderNum: number } {
    const row = this.engine.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'next_order_number'"
    );
    let orderNum = Math.max(1, Number(row?.value ?? '1') || 1);
    while (
      this.engine.queryOne<{ id: number }>(
        'SELECT id FROM bills WHERE order_number = ? AND day_closed_at IS NULL',
        [orderNum]
      )
    ) {
      orderNum++;
    }
    this.engine.run(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('next_order_number', ?)",
      [String(orderNum + 1)]
    );

    const openShift = this.engine.queryOne<{ id: number }>(
      'SELECT id FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1'
    );

    const now = nowUtcIso();
    const channel: OrderChannel =
      opts?.channel ??
      (opts?.tableOrTakeaway === 'takeaway' ? 'takeaway' : 'dine_in');
    const tableOrTakeaway: TableOrTakeaway =
      opts?.tableOrTakeaway ??
      (channel === 'dine_in' ? 'table' : 'takeaway');
    const tNum = opts?.tableNumber?.trim() || null;
    const gCount = Math.max(1, Math.floor(opts?.guestCount ?? 1));
    const cName = opts?.customerName?.trim() || null;
    const cPhone = opts?.customerPhone?.trim() || null;
    const bNotes = opts?.notes?.trim() || null;

    this.engine.run(
      `INSERT INTO bills (
        order_number, created_at, updated_at, status, table_or_takeaway, channel,
        table_number, guest_count, customer_name, customer_phone, notes,
        subtotal_minor, discount_type, discount_value, discount_minor, extra_charge_minor,
        total_minor, is_reopened, shift_id
      ) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, 0, 0, 0, ?)`,
      [
        orderNum,
        now,
        now,
        tableOrTakeaway,
        channel,
        tNum,
        gCount,
        cName,
        cPhone,
        bNotes,
        openShift ? Number(openShift.id) : null,
      ]
    );
    const billId = this.engine.lastInsertRowId();
    this.engine.run(
      `INSERT INTO order_nodes (bill_id, parent_node_id, label, sort_order, created_at, updated_at, sent_at)
       VALUES (?, NULL, 'Order', 0, ?, ?, NULL)`,
      [billId, now, now]
    );
    const rootNodeId = this.engine.lastInsertRowId();
    return { billId, rootNodeId, orderNum };
  }

  private _addLineSync(input: {
    billId: number;
    nodeId: number;
    itemId: number;
    qty: number;
    extras?: ExtraSelectionInput[];
    notes?: string | null;
    discountMinor?: number;
  }): number {
    const before = this.requireDetail(input.billId);
    if (!before.nodesById.has(input.nodeId)) {
      throw new Error('Target node not found.');
    }
    const itemRow = this.engine.queryOne<{ price_minor: number }>(
      'SELECT price_minor FROM items WHERE id = ?',
      [input.itemId]
    );
    if (!itemRow) throw new Error('Item not found.');
    const unitPriceMinor = Number(itemRow.price_minor);
    const allowed = this.allowedExtrasSet(input.itemId);

    const resolvedExtras: Array<{
      extraId: number;
      priceMinor: number;
      qty: number;
    }> = [];
    for (const ex of input.extras ?? []) {
      if (ex.qty <= 0) continue;
      if (!allowed.has(ex.extraId)) {
        throw new Error('Selected extra is not allowed for this item.');
      }
      const exRow = this.engine.queryOne<{ price_minor: number }>(
        'SELECT price_minor FROM extras WHERE id = ?',
        [ex.extraId]
      );
      if (!exRow) throw new Error('Selected extra is not allowed for this item.');
      resolvedExtras.push({
        extraId: ex.extraId,
        priceMinor: Number(exRow.price_minor),
        qty: ex.qty,
      });
    }

    const lineDiscount = Math.max(0, Math.round(input.discountMinor ?? 0));
    const lineTotal = computeLineTotalMinor(
      unitPriceMinor,
      input.qty,
      resolvedExtras,
      lineDiscount
    );
    const now = nowUtcIso();
    const cleanNotes = input.notes?.trim() || null;

    this.engine.run(
      `INSERT INTO order_lines (node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [
        input.nodeId,
        input.itemId,
        input.qty,
        unitPriceMinor,
        lineDiscount,
        lineTotal,
        cleanNotes,
        now,
      ]
    );
    const lineId = this.engine.lastInsertRowId();
    for (const ex of resolvedExtras) {
      this.engine.run(
        'INSERT INTO order_line_extras (order_line_id, extra_id, price_minor, qty) VALUES (?, ?, ?, ?)',
        [lineId, ex.extraId, ex.priceMinor, ex.qty]
      );
    }
    this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
      now,
      input.nodeId,
    ]);
    this.finalizeBillAfterMutationSync(before, now);
    return lineId;
  }

  private _deleteBillIfEmptyOpenSync(billId: number): boolean {
    const bill = this.engine.queryOne<{
      id: number;
      order_number: number;
      status: string;
      day_closed_at: string | null;
    }>(
      'SELECT id, order_number, status, day_closed_at FROM bills WHERE id = ?',
      [billId]
    );
    if (!bill || bill.status !== 'open' || bill.day_closed_at !== null) {
      return false;
    }
    const lineRow = this.engine.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM order_lines l
       JOIN order_nodes n ON n.id = l.node_id
       WHERE n.bill_id = ?`,
      [billId]
    );
    if (Number(lineRow?.cnt ?? 0) > 0) return false;
    const payRow = this.engine.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM bill_payments WHERE bill_id = ?',
      [billId]
    );
    if (Number(payRow?.cnt ?? 0) > 0) return false;
    const sentRow = this.engine.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM order_nodes WHERE bill_id = ? AND sent_at IS NOT NULL',
      [billId]
    );
    if (Number(sentRow?.cnt ?? 0) > 0) return false;

    this.engine.run('DELETE FROM order_nodes WHERE bill_id = ?', [billId]);
    this.engine.run('DELETE FROM bills WHERE id = ?', [billId]);

    const nextRow = this.engine.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'next_order_number'"
    );
    const nextNum = Number(nextRow?.value ?? '0') || 0;
    if (nextNum === Number(bill.order_number) + 1) {
      this.engine.run(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('next_order_number', ?)",
        [String(bill.order_number)]
      );
    }
    return true;
  }

  async createBill(opts?: {
    tableOrTakeaway?: TableOrTakeaway;
    channel?: OrderChannel;
    tableNumber?: string | null;
    guestCount?: number;
    customerName?: string | null;
    customerPhone?: string | null;
    notes?: string | null;
  }): Promise<number> {
    return this.engine.transaction(() => {
      return this._createBillSync(opts).billId;
    });
  }

  async createBillWithLine(input: {
    tableOrTakeaway?: TableOrTakeaway;
    channel?: OrderChannel;
    tableNumber?: string | null;
    guestCount?: number;
    customerName?: string | null;
    customerPhone?: string | null;
    notes?: string | null;
    itemId: number;
    qty?: number;
    extras?: ExtraSelectionInput[];
    lineNotes?: string | null;
  }): Promise<number> {
    const qty = input.qty ?? 1;
    if (qty <= 0) throw new Error('Quantity must be at least 1.');
    return this.engine.transaction(() => {
      const { billId, rootNodeId } = this._createBillSync({
        tableOrTakeaway: input.tableOrTakeaway,
        channel: input.channel,
        tableNumber: input.tableNumber,
        guestCount: input.guestCount,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        notes: input.notes,
      });
      this._addLineSync({
        billId,
        nodeId: rootNodeId,
        itemId: input.itemId,
        qty,
        extras: input.extras,
        notes: input.lineNotes,
      });
      return billId;
    });
  }

  async deleteEmptyOpenBill(billId: number): Promise<boolean> {
    return this.engine.transaction(() =>
      this._deleteBillIfEmptyOpenSync(billId)
    );
  }

  async purgeEmptyOpenBills(): Promise<number> {
    return this.engine.transaction(() => {
      const rows = this.engine.queryAll<{ id: number }>(
        "SELECT id FROM bills WHERE status = 'open' AND day_closed_at IS NULL ORDER BY order_number DESC"
      );
      let deleted = 0;
      for (const r of rows) {
        if (this._deleteBillIfEmptyOpenSync(Number(r.id))) deleted++;
      }
      return deleted;
    });
  }

  hasOtherOpenTableOrder(billId: number, tableNumber: string): boolean {
    const trimmed = tableNumber.trim().toLowerCase();
    if (!trimmed) return false;
    const row = this.engine.queryOne<{ cnt: number }>(
      `
      SELECT COUNT(*) AS cnt
      FROM bills
      WHERE id != ?
        AND status IN ('open', 'sent')
        AND table_or_takeaway = 'table'
        AND LOWER(TRIM(COALESCE(table_number, ''))) = ?
    `,
      [billId, trimmed]
    );
    return Number(row?.cnt ?? 0) > 0;
  }

  async updateBillMeta(input: {
    billId: number;
    tableOrTakeaway?: TableOrTakeaway;
    channel?: OrderChannel;
    tableNumber?: string | null;
    updateTableNumber?: boolean;
    guestCount?: number;
    customerName?: string | null;
    updateCustomerName?: boolean;
    customerPhone?: string | null;
    updateCustomerPhone?: boolean;
    notes?: string | null;
    updateNotes?: boolean;
  }): Promise<void> {
    await this.engine.transaction(() => {
      const sets: string[] = ['updated_at = ?'];
      const args: Array<string | number | null> = [nowUtcIso()];
      if (input.channel !== undefined) {
        sets.push('channel = ?');
        args.push(input.channel);
        if (input.tableOrTakeaway === undefined) {
          sets.push('table_or_takeaway = ?');
          args.push(input.channel === 'dine_in' ? 'table' : 'takeaway');
        }
      }
      if (input.tableOrTakeaway !== undefined) {
        sets.push('table_or_takeaway = ?');
        args.push(input.tableOrTakeaway);
        if (input.channel === undefined) {
          sets.push('channel = ?');
          args.push(input.tableOrTakeaway === 'table' ? 'dine_in' : 'takeaway');
        }
      }
      if (input.updateTableNumber) {
        sets.push('table_number = ?');
        args.push(input.tableNumber?.trim() || null);
      }
      if (input.guestCount !== undefined) {
        sets.push('guest_count = ?');
        args.push(Math.max(1, Math.floor(input.guestCount)));
      }
      if (input.updateCustomerName) {
        sets.push('customer_name = ?');
        args.push(input.customerName?.trim() || null);
      }
      if (input.updateCustomerPhone) {
        sets.push('customer_phone = ?');
        args.push(input.customerPhone?.trim() || null);
      }
      if (input.updateNotes) {
        sets.push('notes = ?');
        args.push(input.notes?.trim() || null);
      }
      args.push(input.billId);
      this.engine.run(
        `UPDATE bills SET ${sets.join(', ')} WHERE id = ?`,
        args
      );
    });
  }

  async setBillDiscount(input: {
    billId: number;
    discountType: DiscountType | null;
    discountValue: number;
    reason?: string | null;
  }): Promise<void> {
    await this.engine.transaction(() => {
      const before = this.requireDetail(input.billId);
      const now = nowUtcIso();
      const val = Math.max(0, Math.round(input.discountValue));
      const cleanType = val > 0 ? input.discountType : null;
      const cleanReason = input.reason?.trim() || null;
      this.engine.run(
        'UPDATE bills SET discount_type = ?, discount_value = ?, discount_reason = ?, updated_at = ? WHERE id = ?',
        [cleanType, cleanType ? val : 0, cleanType ? cleanReason : null, now, input.billId]
      );
      this.finalizeBillAfterMutationSync(before, now);
      if (cleanType) {
        const updated = this.requireDetail(input.billId);
        this.logAuditSync(
          input.billId,
          before.bill.orderNumber,
          'discount',
          `Applied ${cleanType === 'percent' ? `${(val / 100).toFixed(1)}%` : `${val / 100}`} discount (${updated.bill.discountMinor / 100})${cleanReason ? `: ${cleanReason}` : ''}`
        );
      }
    });
  }

  async setBillExtraCharge(input: {
    billId: number;
    amountMinor: number;
    label?: string | null;
  }): Promise<void> {
    await this.engine.transaction(() => {
      const before = this.requireDetail(input.billId);
      const now = nowUtcIso();
      const amt = Math.max(0, Math.round(input.amountMinor));
      const lbl = amt > 0 ? input.label?.trim() || 'Packaging / Charge' : null;
      this.engine.run(
        'UPDATE bills SET extra_charge_minor = ?, extra_charge_label = ?, updated_at = ? WHERE id = ?',
        [amt, lbl, now, input.billId]
      );
      this.finalizeBillAfterMutationSync(before, now);
    });
  }

  async addLine(input: {
    billId: number;
    nodeId: number;
    itemId: number;
    qty?: number;
    extras?: ExtraSelectionInput[];
    notes?: string | null;
    discountMinor?: number;
  }): Promise<number> {
    const qty = input.qty ?? 1;
    if (qty <= 0) throw new Error('Quantity must be at least 1.');
    return this.engine.transaction(() =>
      this._addLineSync({
        billId: input.billId,
        nodeId: input.nodeId,
        itemId: input.itemId,
        qty,
        extras: input.extras,
        notes: input.notes,
        discountMinor: input.discountMinor,
      })
    );
  }

  /**
   * Fast +/- 1 adjustment or automatic increment of matching plain line in a node.
   */
  async quickAdjustItemInNode(input: {
    billId: number;
    nodeId: number;
    itemId: number;
    delta: number;
  }): Promise<void> {
    await this.engine.transaction(() => {
      const before = this.requireDetail(input.billId);
      const node = before.nodesById.get(input.nodeId);
      if (!node) throw new Error('Target node not found.');
      const plainLine = [...node.lines]
        .reverse()
        .find(
          (l) =>
            l.itemId === input.itemId &&
            l.extras.length === 0 &&
            !l.notes &&
            l.discountMinor === 0
        );
      if (!plainLine) {
        if (input.delta > 0) {
          this._addLineSync({
            billId: input.billId,
            nodeId: input.nodeId,
            itemId: input.itemId,
            qty: input.delta,
          });
        }
        return;
      }
      const nextQty = plainLine.qty + input.delta;
      const now = nowUtcIso();
      if (nextQty <= 0) {
        this.engine.run('DELETE FROM order_lines WHERE id = ?', [plainLine.id]);
        if (
          node.node.parentNodeId !== null &&
          node.children.length === 0 &&
          node.lines.length === 1
        ) {
          this.engine.run('DELETE FROM order_nodes WHERE id = ?', [node.node.id]);
        } else {
          this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
            now,
            node.node.id,
          ]);
        }
        this.finalizeBillAfterMutationSync(before, now);
      } else {
        const lineTotal = computeLineTotalMinor(plainLine.unitPriceMinor, nextQty, [], 0);
        this.engine.run(
          'UPDATE order_lines SET qty = ?, line_total_minor = ? WHERE id = ?',
          [nextQty, lineTotal, plainLine.id]
        );
        this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
          now,
          node.node.id,
        ]);
        this.finalizeBillAfterMutationSync(before, now);
      }
    });
  }

  async updateLine(input: {
    billId: number;
    lineId: number;
    qty: number;
    extras: ExtraSelectionInput[];
    notes?: string | null;
    discountMinor?: number;
  }): Promise<void> {
    if (input.qty <= 0) throw new Error('Quantity must be at least 1.');
    await this.engine.transaction(() => {
      const before = this.requireDetail(input.billId);
      const existing = before.flatLines.find((l) => l.id === input.lineId);
      if (!existing) throw new Error('Line not found.');
      const allowed = this.allowedExtrasSet(existing.itemId);
      const existingPrices = new Map(
        existing.extras.map((e) => [e.extraId, e.priceMinor])
      );

      const resolvedExtras: Array<{
        extraId: number;
        priceMinor: number;
        qty: number;
      }> = [];
      for (const ex of input.extras) {
        if (ex.qty <= 0) continue;
        if (!allowed.has(ex.extraId)) {
          throw new Error('Selected extra is not allowed for this item.');
        }
        let priceMinor = existingPrices.get(ex.extraId);
        if (priceMinor === undefined) {
          const exRow = this.engine.queryOne<{ price_minor: number }>(
            'SELECT price_minor FROM extras WHERE id = ?',
            [ex.extraId]
          );
          if (!exRow) throw new Error('Selected extra is not allowed for this item.');
          priceMinor = Number(exRow.price_minor);
        }
        resolvedExtras.push({
          extraId: ex.extraId,
          priceMinor,
          qty: ex.qty,
        });
      }

      const discountMinor =
        input.discountMinor !== undefined
          ? Math.max(0, Math.round(input.discountMinor))
          : existing.discountMinor;
      const lineTotal = computeLineTotalMinor(
        existing.unitPriceMinor,
        input.qty,
        resolvedExtras,
        discountMinor
      );
      const now = nowUtcIso();
      const cleanNotes = input.notes?.trim() || null;

      this.engine.run(
        'UPDATE order_lines SET qty = ?, discount_minor = ?, line_total_minor = ?, notes = ? WHERE id = ?',
        [input.qty, discountMinor, lineTotal, cleanNotes, input.lineId]
      );
      this.engine.run(
        'DELETE FROM order_line_extras WHERE order_line_id = ?',
        [input.lineId]
      );
      for (const ex of resolvedExtras) {
        this.engine.run(
          'INSERT INTO order_line_extras (order_line_id, extra_id, price_minor, qty) VALUES (?, ?, ?, ?)',
          [input.lineId, ex.extraId, ex.priceMinor, ex.qty]
        );
      }
      this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
        now,
        existing.nodeId,
      ]);
      this.finalizeBillAfterMutationSync(before, now);
    });
  }

  async duplicateLine(billId: number, lineId: number): Promise<void> {
    await this.engine.transaction(() => {
      const before = this.requireDetail(billId);
      const existing = before.flatLines.find((l) => l.id === lineId);
      if (!existing) throw new Error('Line not found.');
      const now = nowUtcIso();
      this.engine.run(
        `INSERT INTO order_lines (node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        [
          existing.nodeId,
          existing.itemId,
          existing.qty,
          existing.unitPriceMinor,
          existing.discountMinor,
          existing.lineTotalMinor,
          existing.notes,
          now,
        ]
      );
      const newId = this.engine.lastInsertRowId();
      for (const ex of existing.extras) {
        this.engine.run(
          'INSERT INTO order_line_extras (order_line_id, extra_id, price_minor, qty) VALUES (?, ?, ?, ?)',
          [newId, ex.extraId, ex.priceMinor, ex.qty]
        );
      }
      this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
        now,
        existing.nodeId,
      ]);
      this.finalizeBillAfterMutationSync(before, now);
    });
  }

  async moveLine(
    billId: number,
    lineId: number,
    targetNodeId: number
  ): Promise<void> {
    await this.engine.transaction(() => {
      const before = this.requireDetail(billId);
      const line = before.flatLines.find((l) => l.id === lineId);
      if (!line) throw new Error('Line not found.');
      if (!before.nodesById.has(targetNodeId)) {
        throw new Error('Target node not found.');
      }
      if (line.nodeId === targetNodeId) return;
      const now = nowUtcIso();
      this.engine.run('UPDATE order_lines SET node_id = ? WHERE id = ?', [
        targetNodeId,
        lineId,
      ]);
      this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
        now,
        targetNodeId,
      ]);
      const oldNode = before.nodesById.get(line.nodeId);
      if (
        oldNode &&
        oldNode.node.parentNodeId !== null &&
        oldNode.children.length === 0 &&
        oldNode.lines.length === 1
      ) {
        this.engine.run('DELETE FROM order_nodes WHERE id = ?', [
          oldNode.node.id,
        ]);
      } else {
        this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
          now,
          line.nodeId,
        ]);
      }
      this.finalizeBillAfterMutationSync(before, now);
    });
  }

  async deleteLine(billId: number, lineId: number): Promise<UndoAction> {
    return this.engine.transaction(() => {
      const before = this.requireDetail(billId);
      const line = before.flatLines.find((l) => l.id === lineId);
      if (!line) throw new Error('Line not found.');
      const parentComputed = before.nodesById.get(line.nodeId);
      const now = nowUtcIso();

      this.engine.run('DELETE FROM order_lines WHERE id = ?', [lineId]);
      let autoPrunedNode: OrderNode | null = null;
      if (
        parentComputed &&
        parentComputed.node.parentNodeId !== null &&
        parentComputed.children.length === 0 &&
        parentComputed.lines.length === 1
      ) {
        autoPrunedNode = parentComputed.node;
        this.engine.run('DELETE FROM order_nodes WHERE id = ?', [
          parentComputed.node.id,
        ]);
      } else {
        this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
          now,
          line.nodeId,
        ]);
      }
      this.finalizeBillAfterMutationSync(before, now);

      return {
        kind: 'line_delete',
        label: 'Line deleted.',
        billId,
        line,
        autoPrunedNode,
        prevStatus: before.bill.status,
        prevIsReopened: before.bill.isReopened,
        prevOriginalPaidMinor: before.bill.originalPaidMinor,
      };
    });
  }

  async addChildNode(
    billId: number,
    parentNodeId: number,
    label?: string
  ): Promise<number> {
    return this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const parent = detail.nodesById.get(parentNodeId);
      if (!parent) throw new Error('Parent node not found.');
      if (parent.depth >= 5) {
        throw new Error('Maximum node depth of 5 reached.');
      }
      const trimmed = label?.trim() ?? '';
      const finalLabel = trimmed || `Round ${parent.children.length + 1}`;
      const nextOrder =
        parent.children.length === 0
          ? 0
          : Math.max(...parent.children.map((c) => c.node.sortOrder)) + 1;
      const now = nowUtcIso();
      this.engine.run(
        `INSERT INTO order_nodes (bill_id, parent_node_id, label, sort_order, created_at, updated_at, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        [billId, parentNodeId, finalLabel, nextOrder, now, now]
      );
      const newId = this.engine.lastInsertRowId();
      this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
        now,
        billId,
      ]);
      return newId;
    });
  }

  async renameNode(billId: number, nodeId: number, label: string): Promise<void> {
    const trimmed = label.trim();
    if (!trimmed) throw new Error('Node label cannot be empty.');
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const node = detail.nodesById.get(nodeId);
      if (!node) throw new Error('Node not found.');
      if (node.node.parentNodeId === null) {
        throw new Error('Root node cannot be modified.');
      }
      const now = nowUtcIso();
      this.engine.run(
        'UPDATE order_nodes SET label = ?, updated_at = ? WHERE id = ?',
        [trimmed, now, nodeId]
      );
      this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
        now,
        billId,
      ]);
    });
  }

  async reorderNode(
    billId: number,
    nodeId: number,
    direction: -1 | 1
  ): Promise<void> {
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const node = detail.nodesById.get(nodeId);
      if (!node || node.node.parentNodeId === null) return;
      const parent = detail.nodesById.get(node.node.parentNodeId);
      if (!parent) return;
      const siblings = [...parent.children];
      const idx = siblings.findIndex((c) => c.node.id === nodeId);
      const newIdx = idx + direction;
      if (idx < 0 || newIdx < 0 || newIdx >= siblings.length) return;
      const [moved] = siblings.splice(idx, 1);
      siblings.splice(newIdx, 0, moved);
      const now = nowUtcIso();
      siblings.forEach((sib, i) => {
        this.engine.run(
          'UPDATE order_nodes SET sort_order = ?, updated_at = ? WHERE id = ?',
          [i, now, sib.node.id]
        );
      });
      this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
        now,
        billId,
      ]);
    });
  }

  async moveNode(
    billId: number,
    nodeId: number,
    newParentId: number
  ): Promise<void> {
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const node = detail.nodesById.get(nodeId);
      const newParent = detail.nodesById.get(newParentId);
      if (!node || !newParent) throw new Error('Node not found.');
      if (node.node.parentNodeId === null) {
        throw new Error('Root node cannot be modified.');
      }
      if (nodeId === newParentId || this.isDescendant(node, newParentId)) {
        throw new Error('Cannot move node into itself or its descendant.');
      }
      if (newParent.depth + this.subtreeHeight(node) > 5) {
        throw new Error('Maximum node depth of 5 reached.');
      }
      const nextOrder =
        newParent.children.length === 0
          ? 0
          : Math.max(...newParent.children.map((c) => c.node.sortOrder)) + 1;
      const now = nowUtcIso();
      this.engine.run(
        'UPDATE order_nodes SET parent_node_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
        [newParentId, nextOrder, now, nodeId]
      );
      this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
        now,
        billId,
      ]);
    });
  }

  async mergeNodeIntoParent(billId: number, nodeId: number): Promise<void> {
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const target = detail.nodesById.get(nodeId);
      if (!target) throw new Error('Node not found.');
      if (target.node.parentNodeId === null) {
        throw new Error('Root node cannot be modified.');
      }
      const parentId = target.node.parentNodeId;
      const parent = detail.nodesById.get(parentId)!;
      const now = nowUtcIso();

      this.engine.run('UPDATE order_lines SET node_id = ? WHERE node_id = ?', [
        parentId,
        nodeId,
      ]);
      let nextOrder =
        parent.children.length === 0
          ? 0
          : Math.max(...parent.children.map((c) => c.node.sortOrder)) + 1;
      for (const child of target.children) {
        this.engine.run(
          'UPDATE order_nodes SET parent_node_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          [parentId, nextOrder++, now, child.node.id]
        );
      }
      this.engine.run('DELETE FROM order_nodes WHERE id = ?', [nodeId]);
      this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
        now,
        parentId,
      ]);
      this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
        now,
        billId,
      ]);
    });
  }

  async deleteNode(
    billId: number,
    nodeId: number,
    moveLinesToParent: boolean
  ): Promise<UndoAction> {
    return this.engine.transaction(() => {
      const before = this.requireDetail(billId);
      const target = before.nodesById.get(nodeId);
      if (!target) throw new Error('Node not found.');
      if (target.node.parentNodeId === null) {
        throw new Error('Root node cannot be modified.');
      }
      const parentId = target.node.parentNodeId;
      const postOrderNodes: OrderNode[] = [];
      const subtreeLines: OrderLine[] = [];
      const walk = (cur: ComputedNode) => {
        for (const c of cur.children) walk(c);
        postOrderNodes.push(cur.node);
        subtreeLines.push(...cur.lines);
      };
      walk(target);

      const reassigned: Array<[number, number]> = [];
      const now = nowUtcIso();
      if (moveLinesToParent) {
        for (const line of subtreeLines) {
          reassigned.push([line.id, line.nodeId]);
          this.engine.run('UPDATE order_lines SET node_id = ? WHERE id = ?', [
            parentId,
            line.id,
          ]);
        }
      }
      for (const n of postOrderNodes) {
        this.engine.run('DELETE FROM order_nodes WHERE id = ?', [n.id]);
      }
      this.engine.run('UPDATE order_nodes SET updated_at = ? WHERE id = ?', [
        now,
        parentId,
      ]);
      this.finalizeBillAfterMutationSync(before, now);

      return {
        kind: 'node_delete',
        label: 'Node deleted.',
        billId,
        deletedNodes: [...postOrderNodes].reverse(),
        deletedLines: moveLinesToParent ? [] : subtreeLines,
        reassignedLineOriginalNodeIds: reassigned,
        prevStatus: before.bill.status,
        prevIsReopened: before.bill.isReopened,
        prevOriginalPaidMinor: before.bill.originalPaidMinor,
      };
    });
  }

  // ---------------- KOT & KITCHEN ----------------

  async sendKotDelta(billId: number): Promise<KotBatch | null> {
    return this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      if (detail.bill.status === 'void') return null;
      const now = nowUtcIso();

      const deltaItems: Array<{
        lineId: number;
        itemId: number;
        itemName: string;
        nodeLabel: string;
        qtyDelta: number;
        notes: string | null;
        extrasSummary: string | null;
        newSentQty: number;
      }> = [];

      for (const cNode of detail.flatNodes) {
        for (const l of cNode.lines) {
          const delta = l.qty - l.sentQty;
          if (delta > 0) {
            const exStr =
              l.extras.length > 0
                ? l.extras
                    .map((x) =>
                      x.qty > 1 ? `${x.extraName} x${x.qty}` : x.extraName
                    )
                    .join(', ')
                : null;
            deltaItems.push({
              lineId: l.id,
              itemId: l.itemId,
              itemName: l.itemName,
              nodeLabel: cNode.nodePath,
              qtyDelta: delta,
              notes: l.notes,
              extrasSummary: exStr,
              newSentQty: l.qty,
            });
          }
        }
      }

      if (detail.bill.status === 'open') {
        this.engine.run(
          "UPDATE bills SET status = 'sent', updated_at = ? WHERE id = ? AND status = 'open'",
          [now, billId]
        );
      } else {
        this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
          now,
          billId,
        ]);
      }
      this.engine.run(
        'UPDATE order_nodes SET sent_at = ? WHERE bill_id = ?',
        [now, billId]
      );

      if (deltaItems.length === 0) return null;

      const kotRow = this.engine.queryOne<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'next_kot_number'"
      );
      const kotNum = Math.max(1, Number(kotRow?.value ?? '1') || 1);
      this.engine.run(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('next_kot_number', ?)",
        [String(kotNum + 1)]
      );

      this.engine.run(
        "INSERT INTO kot_batches (kot_number, bill_id, batch_type, created_at, bumped_at) VALUES (?, ?, 'new', ?, NULL)",
        [kotNum, billId, now]
      );
      const batchId = this.engine.lastInsertRowId();

      const itemsOut: KotBatchItem[] = [];
      for (const d of deltaItems) {
        this.engine.run(
          'INSERT INTO kot_batch_items (batch_id, item_id, item_name, node_label, qty_delta, notes, extras_summary) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            batchId,
            d.itemId,
            d.itemName,
            d.nodeLabel,
            d.qtyDelta,
            d.notes,
            d.extrasSummary,
          ]
        );
        const kbiId = this.engine.lastInsertRowId();
        this.engine.run('UPDATE order_lines SET sent_qty = ? WHERE id = ?', [
          d.newSentQty,
          d.lineId,
        ]);
        itemsOut.push({
          id: kbiId,
          batchId,
          itemId: d.itemId,
          itemName: d.itemName,
          nodeLabel: d.nodeLabel,
          qtyDelta: d.qtyDelta,
          notes: d.notes,
          extrasSummary: d.extrasSummary,
        });
      }

      return {
        id: batchId,
        kotNumber: kotNum,
        billId,
        orderNumber: detail.bill.orderNumber,
        channel: detail.bill.channel,
        tableOrTakeaway: detail.bill.tableOrTakeaway,
        tableNumber: detail.bill.tableNumber,
        batchType: 'new',
        createdAt: now,
        bumpedAt: null,
        items: itemsOut,
      };
    });
  }

  async markSent(billId: number): Promise<void> {
    await this.sendKotDelta(billId);
  }

  listKotBatches(opts?: { pendingOnly?: boolean; billId?: number }): KotBatch[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (opts?.pendingOnly) {
      clauses.push('k.bumped_at IS NULL');
      clauses.push("b.status != 'void'");
    }
    if (opts?.billId !== undefined) {
      clauses.push('k.bill_id = ?');
      args.push(opts.billId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const batchRows = this.engine.queryAll<{
      id: number;
      kot_number: number;
      bill_id: number;
      order_number: number;
      channel: OrderChannel;
      table_or_takeaway: TableOrTakeaway;
      table_number: string | null;
      batch_type: 'new' | 'cancel';
      created_at: string;
      bumped_at: string | null;
    }>(
      `
      SELECT k.*, b.order_number, b.channel, b.table_or_takeaway, b.table_number
      FROM kot_batches k
      JOIN bills b ON b.id = k.bill_id
      ${where}
      ORDER BY k.created_at ASC, k.id ASC
    `,
      args
    );
    if (batchRows.length === 0) return [];

    const batchIds = batchRows.map((r) => Number(r.id));
    const itemRows = this.engine.queryAll<{
      id: number;
      batch_id: number;
      item_id: number;
      item_name: string;
      node_label: string;
      qty_delta: number;
      notes: string | null;
      extras_summary: string | null;
    }>(
      `SELECT * FROM kot_batch_items WHERE batch_id IN (${batchIds.map(() => '?').join(',')}) ORDER BY id ASC`,
      batchIds
    );
    const itemsMap = new Map<number, KotBatchItem[]>();
    for (const r of itemRows) {
      const bid = Number(r.batch_id);
      const list = itemsMap.get(bid) ?? [];
      list.push({
        id: Number(r.id),
        batchId: bid,
        itemId: Number(r.item_id),
        itemName: String(r.item_name),
        nodeLabel: String(r.node_label),
        qtyDelta: Number(r.qty_delta),
        notes: r.notes === null ? null : String(r.notes),
        extrasSummary:
          r.extras_summary === null ? null : String(r.extras_summary),
      });
      itemsMap.set(bid, list);
    }

    return batchRows.map((b) => ({
      id: Number(b.id),
      kotNumber: Number(b.kot_number),
      billId: Number(b.bill_id),
      orderNumber: Number(b.order_number),
      channel: b.channel,
      tableOrTakeaway: b.table_or_takeaway,
      tableNumber: b.table_number === null ? null : String(b.table_number),
      batchType: b.batch_type,
      createdAt: String(b.created_at),
      bumpedAt: b.bumped_at === null ? null : String(b.bumped_at),
      items: itemsMap.get(Number(b.id)) ?? [],
    }));
  }

  async bumpKotBatch(batchId: number): Promise<void> {
    await this.engine.transaction(() => {
      this.engine.run('UPDATE kot_batches SET bumped_at = ? WHERE id = ?', [
        nowUtcIso(),
        batchId,
      ]);
    });
  }

  async reopenKotBatch(batchId: number): Promise<void> {
    await this.engine.transaction(() => {
      this.engine.run('UPDATE kot_batches SET bumped_at = NULL WHERE id = ?', [
        batchId,
      ]);
    });
  }

  // ---------------- TABLE OPS & SPLIT ----------------

  async transferBillTable(billId: number, targetTable: string): Promise<void> {
    const clean = targetTable.trim();
    if (!clean) throw new Error('Target table name is required.');
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const oldTable = detail.bill.tableNumber || 'Unassigned';
      const now = nowUtcIso();
      this.engine.run(
        "UPDATE bills SET table_or_takeaway = 'table', channel = 'dine_in', table_number = ?, updated_at = ? WHERE id = ?",
        [clean, now, billId]
      );
      this.logAuditSync(
        billId,
        detail.bill.orderNumber,
        'table_transfer',
        `Transferred from ${oldTable} to Table ${clean}`
      );
    });
  }

  async mergeBills(sourceBillId: number, targetBillId: number): Promise<void> {
    if (sourceBillId === targetBillId) {
      throw new Error('Cannot merge an order into itself.');
    }
    await this.engine.transaction(() => {
      const src = this.requireDetail(sourceBillId);
      const dst = this.requireDetail(targetBillId);
      if (src.bill.status === 'void' || dst.bill.status === 'void') {
        throw new Error('Cannot merge voided orders.');
      }
      if (src.bill.status === 'paid' || src.paidSoFarMinor > 0) {
        throw new Error('Cannot merge an order that already has payments.');
      }
      const now = nowUtcIso();
      const dstRootId = dst.rootNode.node.id;

      // Move source root lines directly into target root, and source child nodes under target root
      this.engine.run('UPDATE order_lines SET node_id = ? WHERE node_id = ?', [
        dstRootId,
        src.rootNode.node.id,
      ]);
      let nextSort =
        dst.rootNode.children.length === 0
          ? 0
          : Math.max(...dst.rootNode.children.map((c) => c.node.sortOrder)) + 1;
      for (const child of src.rootNode.children) {
        this.engine.run(
          'UPDATE order_nodes SET bill_id = ?, parent_node_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          [targetBillId, dstRootId, nextSort++, now, child.node.id]
        );
      }
      // Update any deeper descendants' bill_id as well
      this.engine.run(
        'UPDATE order_nodes SET bill_id = ? WHERE bill_id = ? AND parent_node_id IS NOT NULL',
        [targetBillId, sourceBillId]
      );
      // Reassign any KOT batches
      this.engine.run('UPDATE kot_batches SET bill_id = ? WHERE bill_id = ?', [
        targetBillId,
        sourceBillId,
      ]);

      this.engine.run(
        "UPDATE bills SET status = 'void', void_reason = ?, total_minor = 0, subtotal_minor = 0, updated_at = ? WHERE id = ?",
        [`Merged into Order #${dst.bill.orderNumber}`, now, sourceBillId]
      );
      this.finalizeBillAfterMutationSync(dst, now);
      this.logAuditSync(
        targetBillId,
        dst.bill.orderNumber,
        'merge_bills',
        `Merged Order #${src.bill.orderNumber} into Order #${dst.bill.orderNumber}`
      );
    });
  }

  async splitBillByLines(
    sourceBillId: number,
    selections: Array<{ lineId: number; qty: number }>
  ): Promise<number> {
    const cleanSel = selections.filter((s) => s.qty > 0);
    if (cleanSel.length === 0) {
      throw new Error('Select at least one item to split.');
    }
    return this.engine.transaction(() => {
      const src = this.requireDetail(sourceBillId);
      if (src.bill.status === 'void') {
        throw new Error('Cannot split a voided order.');
      }
      const lineMap = new Map(src.flatLines.map((l) => [l.id, l]));
      let movingAll = true;
      for (const l of src.flatLines) {
        const picked = cleanSel.find((s) => s.lineId === l.id);
        if (!picked || picked.qty < l.qty) {
          movingAll = false;
          break;
        }
      }
      if (movingAll) {
        throw new Error('Leave at least one item on the original order.');
      }

      const { billId: newBillId, rootNodeId: newRootId, orderNum } =
        this._createBillSync({
          tableOrTakeaway: src.bill.tableOrTakeaway,
          channel: src.bill.channel,
          tableNumber: src.bill.tableNumber,
          notes: `Split from #${src.bill.orderNumber}`,
        });

      const now = nowUtcIso();
      let anySentMoved = false;

      for (const sel of cleanSel) {
        const line = lineMap.get(sel.lineId);
        if (!line) throw new Error('Selected line not found.');
        const moveQty = Math.min(line.qty, sel.qty);
        const moveSentQty = Math.min(line.sentQty, moveQty);
        if (moveSentQty > 0) anySentMoved = true;

        const moveTotal = computeLineTotalMinor(
          line.unitPriceMinor,
          moveQty,
          line.extras.map((e) => ({ priceMinor: e.priceMinor, qty: e.qty })),
          0
        );

        if (moveQty === line.qty) {
          this.engine.run('UPDATE order_lines SET node_id = ? WHERE id = ?', [
            newRootId,
            line.id,
          ]);
        } else {
          const remainQty = line.qty - moveQty;
          const remainSentQty = Math.max(0, line.sentQty - moveSentQty);
          const remainTotal = computeLineTotalMinor(
            line.unitPriceMinor,
            remainQty,
            line.extras.map((e) => ({ priceMinor: e.priceMinor, qty: e.qty })),
            line.discountMinor
          );
          this.engine.run(
            'UPDATE order_lines SET qty = ?, sent_qty = ?, line_total_minor = ? WHERE id = ?',
            [remainQty, remainSentQty, remainTotal, line.id]
          );
          this.engine.run(
            `INSERT INTO order_lines (node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [
              newRootId,
              line.itemId,
              moveQty,
              moveSentQty,
              line.unitPriceMinor,
              moveTotal,
              line.notes,
              now,
            ]
          );
          const newLineId = this.engine.lastInsertRowId();
          for (const ex of line.extras) {
            this.engine.run(
              'INSERT INTO order_line_extras (order_line_id, extra_id, price_minor, qty) VALUES (?, ?, ?, ?)',
              [newLineId, ex.extraId, ex.priceMinor, ex.qty]
            );
          }
        }
      }

      if (anySentMoved || src.foodSent) {
        this.engine.run(
          "UPDATE bills SET status = 'sent', updated_at = ? WHERE id = ?",
          [now, newBillId]
        );
        this.engine.run(
          'UPDATE order_nodes SET sent_at = ? WHERE id = ?',
          [now, newRootId]
        );
      }

      this.recomputeBillTotalSync(newBillId, now);
      this.finalizeBillAfterMutationSync(src, now);
      this.logAuditSync(
        sourceBillId,
        src.bill.orderNumber,
        'split_bill',
        `Split selected items into Order #${orderNum}`
      );
      return newBillId;
    });
  }

  // ---------------- MENU EXPORT / IMPORT ----------------

  exportMenuJson(): string {
    const categories = this.engine.queryAll<{
      id: number;
      name: string;
      sort_order: number;
      is_active: number;
      created_at: string;
    }>('SELECT id, name, sort_order, is_active, created_at FROM categories ORDER BY sort_order, id');
    const items = this.engine.queryAll<{
      id: number;
      name: string;
      price_minor: number;
      category_id: number;
      is_active: number;
      is_available: number;
      shortcode: string | null;
      diet_type: string;
      sort_order: number;
      created_at: string;
    }>('SELECT id, name, price_minor, category_id, is_active, is_available, shortcode, diet_type, sort_order, created_at FROM items ORDER BY sort_order, id');
    const extras = this.engine.queryAll<{
      id: number;
      name: string;
      price_minor: number;
      is_active: number;
      created_at: string;
    }>('SELECT id, name, price_minor, is_active, created_at FROM extras ORDER BY id');
    const itemExtras = this.engine.queryAll<{
      item_id: number;
      extra_id: number;
    }>('SELECT item_id, extra_id FROM item_extras ORDER BY item_id, extra_id');

    return JSON.stringify(
      {
        version: 1,
        exportedAt: nowUtcIso(),
        categories,
        items,
        extras,
        itemExtras,
      },
      null,
      2
    );
  }

  async importMenuJson(
    jsonText: string
  ): Promise<{ categories: number; items: number; extras: number }> {
    const parsed = JSON.parse(jsonText) as {
      categories?: Array<Record<string, unknown>>;
      items?: Array<Record<string, unknown>>;
      extras?: Array<Record<string, unknown>>;
      itemExtras?: Array<Record<string, unknown>>;
    };
    if (
      !parsed ||
      !Array.isArray(parsed.categories) ||
      !Array.isArray(parsed.items)
    ) {
      throw new Error('Invalid menu JSON file.');
    }
    const categories = parsed.categories;
    const items = parsed.items;
    const extras = Array.isArray(parsed.extras) ? parsed.extras : [];
    const itemExtras = Array.isArray(parsed.itemExtras) ? parsed.itemExtras : [];
    const now = nowUtcIso();

    await this.engine.transaction(
      () => {
        for (const c of categories) {
          this.engine.run(
            `INSERT INTO categories (id, name, sort_order, is_active, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               sort_order = excluded.sort_order,
               is_active = excluded.is_active`,
            [
              Number(c.id),
              String(c.name ?? ''),
              Number(c.sort_order ?? 0),
              Number(c.is_active ?? 1),
              String(c.created_at ?? now),
            ]
          );
        }
        for (const it of items) {
          this.engine.run(
            `INSERT INTO items (id, name, price_minor, category_id, is_active, is_available, shortcode, diet_type, sort_order, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               price_minor = excluded.price_minor,
               category_id = excluded.category_id,
               is_active = excluded.is_active,
               is_available = excluded.is_available,
               shortcode = excluded.shortcode,
               diet_type = excluded.diet_type,
               sort_order = excluded.sort_order`,
            [
              Number(it.id),
              String(it.name ?? ''),
              Number(it.price_minor ?? 0),
              Number(it.category_id),
              Number(it.is_active ?? 1),
              Number(it.is_available ?? 1),
              it.shortcode == null ? null : String(it.shortcode),
              String(it.diet_type ?? 'none'),
              Number(it.sort_order ?? 0),
              String(it.created_at ?? now),
            ]
          );
        }
        for (const ex of extras) {
          this.engine.run(
            `INSERT INTO extras (id, name, price_minor, is_active, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               price_minor = excluded.price_minor,
               is_active = excluded.is_active`,
            [
              Number(ex.id),
              String(ex.name ?? ''),
              Number(ex.price_minor ?? 0),
              Number(ex.is_active ?? 1),
              String(ex.created_at ?? now),
            ]
          );
        }
        for (const ie of itemExtras) {
          this.engine.run(
            `INSERT INTO item_extras (item_id, extra_id) VALUES (?, ?)
             ON CONFLICT(item_id, extra_id) DO NOTHING`,
            [Number(ie.item_id), Number(ie.extra_id)]
          );
        }
      },
      { immediatePersist: true }
    );

    return {
      categories: categories.length,
      items: items.length,
      extras: extras.length,
    };
  }

  // ---------------- VOID / DELETE / DUPLICATE / DAY CLOSE ----------------

  async deleteBill(billId: number): Promise<void> {
    await this.engine.transaction(
      () => {
        this.engine.run(
          `DELETE FROM order_line_extras WHERE order_line_id IN (
            SELECT l.id FROM order_lines l
            JOIN order_nodes n ON n.id = l.node_id
            WHERE n.bill_id = ?
          )`,
          [billId]
        );
        this.engine.run(
          `DELETE FROM order_lines WHERE node_id IN (
            SELECT id FROM order_nodes WHERE bill_id = ?
          )`,
          [billId]
        );
        this.engine.run(
          'UPDATE order_nodes SET parent_node_id = NULL WHERE bill_id = ?',
          [billId]
        );
        this.engine.run('DELETE FROM order_nodes WHERE bill_id = ?', [billId]);
        this.engine.run(
          `DELETE FROM kot_batch_items WHERE batch_id IN (
            SELECT id FROM kot_batches WHERE bill_id = ?
          )`,
          [billId]
        );
        this.engine.run('DELETE FROM kot_batches WHERE bill_id = ?', [billId]);
        this.engine.run('DELETE FROM bill_payments WHERE bill_id = ?', [billId]);
        this.engine.run('DELETE FROM bill_refunds WHERE bill_id = ?', [billId]);
        this.engine.run('DELETE FROM audit_logs WHERE bill_id = ?', [billId]);
        this.engine.run('DELETE FROM bills WHERE id = ?', [billId]);
      },
      { immediatePersist: true }
    );
  }

  async voidBill(billId: number, reason: string): Promise<UndoAction> {
    const trimmed = reason.trim();
    if (!trimmed) throw new Error('Void reason is required.');
    return this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      const now = nowUtcIso();
      this.engine.run(
        "UPDATE bills SET status = 'void', void_reason = ?, updated_at = ? WHERE id = ?",
        [trimmed, now, billId]
      );
      this.logAuditSync(
        billId,
        detail.bill.orderNumber,
        'void',
        `Voided Order #${detail.bill.orderNumber}: ${trimmed}`
      );
      return {
        kind: 'void_bill',
        label: 'Order voided.',
        billId,
        prevStatus: detail.bill.status,
        prevVoidReason: detail.bill.voidReason,
      };
    });
  }

  async duplicateBill(sourceBillId: number): Promise<number> {
    const source = this.fetchDetail(sourceBillId);
    if (!source) throw new Error('Source order not found.');
    const newBillId = await this.createBill({
      tableOrTakeaway: source.bill.tableOrTakeaway,
      channel: source.bill.channel,
      tableNumber: source.bill.tableNumber,
      notes: source.bill.notes,
    });

    await this.engine.transaction(() => {
      const dest = this.requireDetail(newBillId);
      const nodeMap = new Map<number, number>([
        [source.rootNode.node.id, dest.rootNode.node.id],
      ]);
      const now = nowUtcIso();

      const copySubtree = (src: ComputedNode) => {
        const destNodeId = nodeMap.get(src.node.id)!;
        for (const line of src.lines) {
          const allowed = this.allowedExtrasSet(line.itemId);
          const itemRow = this.engine.queryOne<{ price_minor: number }>(
            'SELECT price_minor FROM items WHERE id = ?',
            [line.itemId]
          );
          const unitPrice = itemRow
            ? Number(itemRow.price_minor)
            : line.unitPriceMinor;
          const validExtras: Array<{
            extraId: number;
            priceMinor: number;
            qty: number;
          }> = [];
          for (const ex of line.extras) {
            if (!allowed.has(ex.extraId)) continue;
            const exRow = this.engine.queryOne<{ price_minor: number }>(
              'SELECT price_minor FROM extras WHERE id = ?',
              [ex.extraId]
            );
            validExtras.push({
              extraId: ex.extraId,
              priceMinor: exRow ? Number(exRow.price_minor) : ex.priceMinor,
              qty: ex.qty,
            });
          }
          const lineTotal = computeLineTotalMinor(unitPrice, line.qty, validExtras, 0);
          this.engine.run(
            `INSERT INTO order_lines (node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
             VALUES (?, ?, ?, 0, ?, 0, ?, ?, ?)`,
            [
              destNodeId,
              line.itemId,
              line.qty,
              unitPrice,
              lineTotal,
              line.notes,
              now,
            ]
          );
          const newLineId = this.engine.lastInsertRowId();
          for (const ex of validExtras) {
            this.engine.run(
              'INSERT INTO order_line_extras (order_line_id, extra_id, price_minor, qty) VALUES (?, ?, ?, ?)',
              [newLineId, ex.extraId, ex.priceMinor, ex.qty]
            );
          }
        }
        for (const child of src.children) {
          this.engine.run(
            `INSERT INTO order_nodes (bill_id, parent_node_id, label, sort_order, created_at, updated_at, sent_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)`,
            [
              newBillId,
              destNodeId,
              child.node.label,
              child.node.sortOrder,
              now,
              now,
            ]
          );
          nodeMap.set(child.node.id, this.engine.lastInsertRowId());
          copySubtree(child);
        }
      };

      copySubtree(source.rootNode);
      this.recomputeBillTotalSync(newBillId, now);
    });

    return newBillId;
  }

  async markBillsDayClosed(
    startUtcIso: string,
    endUtcExclusiveIso: string
  ): Promise<void> {
    await this.engine.transaction(
      () => {
        this.engine.run(
          'UPDATE bills SET day_closed_at = ? WHERE created_at >= ? AND created_at < ?',
          [nowUtcIso(), startUtcIso, endUtcExclusiveIso]
        );
        this.engine.run(
          "INSERT OR REPLACE INTO settings (key, value) VALUES ('next_order_number', '1')"
        );
      },
      { immediatePersist: true }
    );
    const backupName = buildBackupFilename({ kind: 'day_close' });
    await this.engine.saveBackupSnapshot(backupName, this.engine.exportBytes(), 30);
  }

  // ---------------- PAYMENTS & REFUNDS ----------------

  async addPayments(billId: number, drafts: PaymentDraft[]): Promise<void> {
    if (drafts.length === 0) throw new Error('Add at least one payment.');
    for (const d of drafts) {
      if (d.amountMinor <= 0) {
        throw new Error('Payment amount must be greater than zero.');
      }
      if (d.method === 'other' && (!d.note || !d.note.trim())) {
        throw new Error(`Note is required for ${d.method}.`);
      }
    }

    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      if (detail.totalItemCount === 0) throw new Error('No items.');
      if (detail.bill.status === 'void') {
        throw new Error('Cannot pay a voided order.');
      }
      let newSum = detail.paidSoFarMinor;
      for (const d of drafts) newSum += d.amountMinor;
      if (newSum > detail.bill.totalMinor) {
        throw new Error('Payments cannot exceed order total.');
      }

      const now = nowUtcIso();
      for (const d of drafts) {
        this.engine.run(
          'INSERT INTO bill_payments (bill_id, method, amount_minor, note, created_at) VALUES (?, ?, ?, ?, ?)',
          [billId, d.method, d.amountMinor, d.note?.trim() || null, now]
        );
      }
      if (newSum === detail.bill.totalMinor) {
        const origPaid = detail.bill.originalPaidMinor ?? detail.bill.totalMinor;
        this.engine.run(
          "UPDATE bills SET status = 'paid', original_paid_minor = ?, updated_at = ? WHERE id = ?",
          [origPaid, now, billId]
        );
      } else {
        this.engine.run('UPDATE bills SET updated_at = ? WHERE id = ?', [
          now,
          billId,
        ]);
      }
    });
  }

  async deletePayment(billId: number, paymentId: number): Promise<void> {
    await this.engine.transaction(() => {
      const detail = this.requireDetail(billId);
      this.engine.run('DELETE FROM bill_payments WHERE id = ?', [paymentId]);
      const remRows = this.engine.queryAll<{ amount_minor: number }>(
        'SELECT amount_minor FROM bill_payments WHERE bill_id = ?',
        [billId]
      );
      let sum = 0;
      for (const r of remRows) sum += Number(r.amount_minor);
      const anySent = detail.flatNodes.some((n) => n.node.sentAt !== null);
      const nextStatus: BillStatus =
        detail.bill.status === 'void'
          ? 'void'
          : remRows.length > 0 && sum === detail.bill.totalMinor
            ? 'paid'
            : anySent
              ? 'sent'
              : 'open';
      this.engine.run(
        'UPDATE bills SET status = ?, updated_at = ? WHERE id = ?',
        [nextStatus, nowUtcIso(), billId]
      );
    });
  }

  async recordRefund(input: {
    billId: number;
    method: PaymentMethod;
    amountMinor: number;
    reason: string;
  }): Promise<void> {
    const reason = input.reason.trim();
    if (!reason) throw new Error('Refund reason is required.');
    if (input.amountMinor <= 0) {
      throw new Error('Refund amount must be greater than zero.');
    }
    await this.engine.transaction(() => {
      const detail = this.requireDetail(input.billId);
      const maxRefundable = Math.max(
        0,
        detail.paidSoFarMinor - detail.refundedSoFarMinor
      );
      if (input.amountMinor > maxRefundable) {
        throw new Error('Refund cannot exceed net paid amount.');
      }
      const now = nowUtcIso();
      this.engine.run(
        'INSERT INTO bill_refunds (bill_id, method, amount_minor, reason, created_at) VALUES (?, ?, ?, ?, ?)',
        [input.billId, input.method, input.amountMinor, reason, now]
      );
      this.logAuditSync(
        input.billId,
        detail.bill.orderNumber,
        'refund',
        `Refunded ${(input.amountMinor / 100).toFixed(2)} via ${input.method}: ${reason}`
      );
    });
  }

  // ---------------- SHIFTS & CASH DRAWER ----------------

  getOpenShiftSummary(): ShiftSummary | null {
    const row = this.engine.queryOne<Record<string, unknown>>(
      'SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1'
    );
    if (!row) return null;
    return this.buildShiftSummary(this.mapShift(row));
  }

  listClosedShifts(limit = 20): ShiftSummary[] {
    const rows = this.engine.queryAll<Record<string, unknown>>(
      'SELECT * FROM shifts WHERE closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT ?',
      [limit]
    );
    return rows.map((r) => this.buildShiftSummary(this.mapShift(r)));
  }

  async openShift(openingFloatMinor: number): Promise<number> {
    if (openingFloatMinor < 0) throw new Error('Opening float cannot be negative.');
    return this.engine.transaction(() => {
      const existing = this.engine.queryOne<{ id: number }>(
        'SELECT id FROM shifts WHERE closed_at IS NULL LIMIT 1'
      );
      if (existing) return Number(existing.id);
      const now = nowUtcIso();
      this.engine.run(
        'INSERT INTO shifts (opened_at, opening_float_minor, expected_cash_minor) VALUES (?, ?, ?)',
        [now, openingFloatMinor, openingFloatMinor]
      );
      return this.engine.lastInsertRowId();
    });
  }

  async addCashMovement(input: {
    shiftId: number;
    kind: CashMovementKind;
    amountMinor: number;
    reason: string;
  }): Promise<void> {
    const reason = input.reason.trim();
    if (!reason) throw new Error('Reason is required.');
    if (input.amountMinor <= 0) throw new Error('Amount must be greater than zero.');
    await this.engine.transaction(() => {
      this.engine.run(
        'INSERT INTO cash_movements (shift_id, kind, amount_minor, reason, created_at) VALUES (?, ?, ?, ?, ?)',
        [input.shiftId, input.kind, input.amountMinor, reason, nowUtcIso()]
      );
    });
  }

  async closeShift(input: {
    shiftId: number;
    countedCashMinor: number;
    denominationsJson?: string | null;
    notes?: string | null;
  }): Promise<ShiftSummary> {
    return this.engine.transaction(
      () => {
        const row = this.engine.queryOne<Record<string, unknown>>(
          'SELECT * FROM shifts WHERE id = ?',
          [input.shiftId]
        );
        if (!row) throw new Error('Shift not found.');
        const shift = this.mapShift(row);
        const summary = this.buildShiftSummary(shift);
        const variance = input.countedCashMinor - summary.expectedCashMinor;
        const now = nowUtcIso();
        this.engine.run(
          'UPDATE shifts SET closed_at = ?, expected_cash_minor = ?, counted_cash_minor = ?, variance_minor = ?, denominations_json = ?, notes = ? WHERE id = ?',
          [
            now,
            summary.expectedCashMinor,
            input.countedCashMinor,
            variance,
            input.denominationsJson ?? null,
            input.notes?.trim() || null,
            input.shiftId,
          ]
        );
        const updatedRow = this.engine.queryOne<Record<string, unknown>>(
          'SELECT * FROM shifts WHERE id = ?',
          [input.shiftId]
        )!;
        return this.buildShiftSummary(this.mapShift(updatedRow));
      },
      { immediatePersist: true }
    );
  }

  // ---------------- REPORTS ----------------

  getSalesReport(opts?: {
    startUtcIso?: string;
    endUtcExclusiveIso?: string;
  }): SalesReport {
    const hasRange = Boolean(opts?.startUtcIso && opts?.endUtcExclusiveIso);
    const billWhere = hasRange ? 'WHERE b.created_at >= ? AND b.created_at < ?' : '';
    const args: Array<string | number> = hasRange
      ? [opts!.startUtcIso!, opts!.endUtcExclusiveIso!]
      : [];

    const agg = this.engine.queryOne<{
      order_count: number;
      settled_count: number;
      void_count: number;
      gross_sales_minor: number;
      discount_minor: number;
      extra_charge_minor: number;
      net_sales_minor: number;
    }>(
      `
      SELECT
        COUNT(*) AS order_count,
        COALESCE(SUM(CASE WHEN b.status != 'void' THEN 1 ELSE 0 END), 0) AS settled_count,
        COALESCE(SUM(CASE WHEN b.status = 'void' THEN 1 ELSE 0 END), 0) AS void_count,
        COALESCE(SUM(CASE WHEN b.status != 'void' THEN b.subtotal_minor ELSE 0 END), 0) AS gross_sales_minor,
        COALESCE(SUM(CASE WHEN b.status != 'void' THEN b.discount_minor ELSE 0 END), 0) AS discount_minor,
        COALESCE(SUM(CASE WHEN b.status != 'void' THEN b.extra_charge_minor ELSE 0 END), 0) AS extra_charge_minor,
        COALESCE(SUM(CASE WHEN b.status != 'void' THEN b.total_minor ELSE 0 END), 0) AS net_sales_minor
      FROM bills b
      ${billWhere}
    `,
      args
    );

    const dishesRow = this.engine.queryOne<{ dishes: number }>(
      `
      SELECT COALESCE(SUM(ol.qty), 0) AS dishes
      FROM order_lines ol
      JOIN order_nodes n ON n.id = ol.node_id
      JOIN bills b ON b.id = n.bill_id
      WHERE b.status != 'void' ${hasRange ? 'AND b.created_at >= ? AND b.created_at < ?' : ''}
    `,
      args
    );

    const payRows = this.engine.queryAll<{ method: PaymentMethod; amt: number }>(
      `
      SELECT bp.method, COALESCE(SUM(bp.amount_minor), 0) AS amt
      FROM bill_payments bp
      JOIN bills b ON b.id = bp.bill_id
      ${hasRange ? 'WHERE b.created_at >= ? AND b.created_at < ?' : ''}
      GROUP BY bp.method
    `,
      args
    );
    const byPaymentMethod: Record<PaymentMethod, number> = {
      cash: 0,
      online: 0,
      zomato: 0,
      swiggy: 0,
      other: 0,
    };
    let collectedMinor = 0;
    for (const p of payRows) {
      const a = Number(p.amt);
      byPaymentMethod[p.method] = a;
      collectedMinor += a;
    }

    const refRow = this.engine.queryOne<{ amt: number }>(
      `
      SELECT COALESCE(SUM(br.amount_minor), 0) AS amt
      FROM bill_refunds br
      JOIN bills b ON b.id = br.bill_id
      ${hasRange ? 'WHERE b.created_at >= ? AND b.created_at < ?' : ''}
    `,
      args
    );
    const refundedMinor = Number(refRow?.amt ?? 0);

    const chRows = this.engine.queryAll<{
      channel: OrderChannel;
      cnt: number;
      net_minor: number;
    }>(
      `
      SELECT b.channel, COUNT(*) AS cnt, COALESCE(SUM(b.total_minor), 0) AS net_minor
      FROM bills b
      WHERE b.status != 'void' ${hasRange ? 'AND b.created_at >= ? AND b.created_at < ?' : ''}
      GROUP BY b.channel
    `,
      args
    );
    const byChannel: Record<OrderChannel, { count: number; netMinor: number }> = {
      dine_in: { count: 0, netMinor: 0 },
      takeaway: { count: 0, netMinor: 0 },
      zomato: { count: 0, netMinor: 0 },
      swiggy: { count: 0, netMinor: 0 },
      delivery: { count: 0, netMinor: 0 },
    };
    for (const c of chRows) {
      if (byChannel[c.channel]) {
        byChannel[c.channel] = {
          count: Number(c.cnt),
          netMinor: Number(c.net_minor),
        };
      }
    }

    const topItems = this.engine
      .queryAll<{
        item_id: number;
        item_name: string;
        category_name: string;
        qty: number;
        revenue_minor: number;
      }>(
        `
        SELECT i.id AS item_id, i.name AS item_name, c.name AS category_name,
          COALESCE(SUM(ol.qty), 0) AS qty,
          COALESCE(SUM(ol.line_total_minor), 0) AS revenue_minor
        FROM order_lines ol
        JOIN order_nodes n ON n.id = ol.node_id
        JOIN bills b ON b.id = n.bill_id
        JOIN items i ON i.id = ol.item_id
        JOIN categories c ON c.id = i.category_id
        WHERE b.status != 'void' ${hasRange ? 'AND b.created_at >= ? AND b.created_at < ?' : ''}
        GROUP BY i.id, i.name, c.name
        ORDER BY qty DESC, revenue_minor DESC
        LIMIT 30
      `,
        args
      )
      .map((r) => ({
        itemId: Number(r.item_id),
        itemName: String(r.item_name),
        categoryName: String(r.category_name),
        qty: Number(r.qty),
        revenueMinor: Number(r.revenue_minor),
      }));

    const byCategory = this.engine
      .queryAll<{
        category_name: string;
        qty: number;
        revenue_minor: number;
      }>(
        `
        SELECT c.name AS category_name,
          COALESCE(SUM(ol.qty), 0) AS qty,
          COALESCE(SUM(ol.line_total_minor), 0) AS revenue_minor
        FROM order_lines ol
        JOIN order_nodes n ON n.id = ol.node_id
        JOIN bills b ON b.id = n.bill_id
        JOIN items i ON i.id = ol.item_id
        JOIN categories c ON c.id = i.category_id
        WHERE b.status != 'void' ${hasRange ? 'AND b.created_at >= ? AND b.created_at < ?' : ''}
        GROUP BY c.id, c.name
        ORDER BY revenue_minor DESC
      `,
        args
      )
      .map((r) => ({
        categoryName: String(r.category_name),
        qty: Number(r.qty),
        revenueMinor: Number(r.revenue_minor),
      }));

    const auditRows = this.engine.queryAll<{
      id: number;
      bill_id: number | null;
      order_number: number | null;
      action: string;
      details: string;
      created_at: string;
    }>(
      `SELECT * FROM audit_logs ${hasRange ? 'WHERE created_at >= ? AND created_at < ?' : ''} ORDER BY created_at DESC, id DESC LIMIT 50`,
      args
    );

    const unpaidRow = this.engine.queryOne<{ cnt: number; due_minor: number }>(
      `
      SELECT
        COUNT(*) AS cnt,
        COALESCE(SUM(MAX(0, b.total_minor - COALESCE((
          SELECT SUM(bp.amount_minor) FROM bill_payments bp WHERE bp.bill_id = b.id
        ), 0))), 0) AS due_minor
      FROM bills b
      WHERE b.status != 'void'
        AND b.status != 'paid'
        AND b.day_closed_at IS NULL
    `
    );

    const settledCount = Number(agg?.settled_count ?? 0);
    const netSalesMinor = Number(agg?.net_sales_minor ?? 0);

    return {
      orderCount: Number(agg?.order_count ?? 0),
      settledCount,
      voidCount: Number(agg?.void_count ?? 0),
      dishesSold: Number(dishesRow?.dishes ?? 0),
      grossSalesMinor: Number(agg?.gross_sales_minor ?? 0),
      discountMinor: Number(agg?.discount_minor ?? 0),
      extraChargeMinor: Number(agg?.extra_charge_minor ?? 0),
      netSalesMinor,
      collectedMinor,
      refundedMinor,
      unpaidCount: Number(unpaidRow?.cnt ?? 0),
      unpaidMinor: Number(unpaidRow?.due_minor ?? 0),
      avgOrderMinor: settledCount > 0 ? Math.round(netSalesMinor / settledCount) : 0,
      byPaymentMethod,
      byChannel,
      topItems,
      byCategory,
      auditLogs: auditRows.map((a) => ({
        id: Number(a.id),
        billId: a.bill_id === null ? null : Number(a.bill_id),
        orderNumber: a.order_number === null ? null : Number(a.order_number),
        action: String(a.action),
        details: String(a.details),
        createdAt: String(a.created_at),
      })),
    };
  }

  // ---------------- UNDO ----------------

  async restoreUndo(action: UndoAction): Promise<void> {
    await this.engine.transaction(() => {
      const now = nowUtcIso();
      if (action.kind === 'line_delete') {
        if (action.autoPrunedNode) {
          const n = action.autoPrunedNode;
          this.engine.run(
            `INSERT INTO order_nodes (id, bill_id, parent_node_id, label, sort_order, created_at, updated_at, sent_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              n.id,
              n.billId,
              n.parentNodeId,
              n.label,
              n.sortOrder,
              n.createdAt,
              n.updatedAt,
              n.sentAt,
            ]
          );
        }
        const l = action.line;
        this.engine.run(
          `INSERT INTO order_lines (id, node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            l.id,
            l.nodeId,
            l.itemId,
            l.qty,
            l.sentQty,
            l.unitPriceMinor,
            l.discountMinor,
            l.lineTotalMinor,
            l.notes,
            l.createdAt,
          ]
        );
        for (const ex of l.extras) {
          this.engine.run(
            `INSERT INTO order_line_extras (id, order_line_id, extra_id, price_minor, qty)
             VALUES (?, ?, ?, ?, ?)`,
            [ex.id, l.id, ex.extraId, ex.priceMinor, ex.qty]
          );
        }
        this.recomputeBillTotalSync(action.billId, now);
        this.engine.run(
          'UPDATE bills SET status = ?, is_reopened = ?, original_paid_minor = ? WHERE id = ?',
          [
            action.prevStatus,
            action.prevIsReopened ? 1 : 0,
            action.prevOriginalPaidMinor,
            action.billId,
          ]
        );
      } else if (action.kind === 'node_delete') {
        for (const n of action.deletedNodes) {
          this.engine.run(
            `INSERT INTO order_nodes (id, bill_id, parent_node_id, label, sort_order, created_at, updated_at, sent_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              n.id,
              n.billId,
              n.parentNodeId,
              n.label,
              n.sortOrder,
              n.createdAt,
              n.updatedAt,
              n.sentAt,
            ]
          );
        }
        for (const [lid, oldNodeId] of action.reassignedLineOriginalNodeIds) {
          this.engine.run('UPDATE order_lines SET node_id = ? WHERE id = ?', [
            oldNodeId,
            lid,
          ]);
        }
        for (const l of action.deletedLines) {
          this.engine.run(
            `INSERT INTO order_lines (id, node_id, item_id, qty, sent_qty, unit_price_minor, discount_minor, line_total_minor, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              l.id,
              l.nodeId,
              l.itemId,
              l.qty,
              l.sentQty,
              l.unitPriceMinor,
              l.discountMinor,
              l.lineTotalMinor,
              l.notes,
              l.createdAt,
            ]
          );
          for (const ex of l.extras) {
            this.engine.run(
              `INSERT INTO order_line_extras (id, order_line_id, extra_id, price_minor, qty)
               VALUES (?, ?, ?, ?, ?)`,
              [ex.id, l.id, ex.extraId, ex.priceMinor, ex.qty]
            );
          }
        }
        this.recomputeBillTotalSync(action.billId, now);
        this.engine.run(
          'UPDATE bills SET status = ?, is_reopened = ?, original_paid_minor = ? WHERE id = ?',
          [
            action.prevStatus,
            action.prevIsReopened ? 1 : 0,
            action.prevOriginalPaidMinor,
            action.billId,
          ]
        );
      } else if (action.kind === 'void_bill') {
        this.engine.run(
          'UPDATE bills SET status = ?, void_reason = ?, updated_at = ? WHERE id = ?',
          [action.prevStatus, action.prevVoidReason, now, action.billId]
        );
      }
    });
  }

  // ---------------- HELPERS ----------------

  private logAuditSync(
    billId: number | null,
    orderNumber: number | null,
    action: string,
    details: string
  ): void {
    this.engine.run(
      'INSERT INTO audit_logs (bill_id, order_number, action, details, created_at) VALUES (?, ?, ?, ?, ?)',
      [billId, orderNumber, action, details, nowUtcIso()]
    );
  }

  private requireDetail(billId: number): BillDetail {
    const d = this.fetchDetail(billId);
    if (!d) throw new Error('Order not found.');
    return d;
  }

  private allowedExtrasSet(itemId: number): Set<number> {
    const rows = this.engine.queryAll<{ extra_id: number }>(
      'SELECT extra_id FROM item_extras WHERE item_id = ?',
      [itemId]
    );
    return new Set(rows.map((r) => Number(r.extra_id)));
  }

  private recomputeBillTotalSync(billId: number, nowIso: string): number {
    const subRow = this.engine.queryOne<{ total: number }>(
      `
      SELECT COALESCE(SUM(ol.line_total_minor), 0) AS total
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      WHERE onode.bill_id = ?
    `,
      [billId]
    );
    const subtotal = Number(subRow?.total ?? 0);
    const billMeta = this.engine.queryOne<{
      discount_type: DiscountType | null;
      discount_value: number;
      extra_charge_minor: number;
    }>(
      'SELECT discount_type, discount_value, extra_charge_minor FROM bills WHERE id = ?',
      [billId]
    );
    const calc = computeBillGrandTotal({
      subtotalMinor: subtotal,
      discountType: billMeta?.discount_type ?? null,
      discountValue: Number(billMeta?.discount_value ?? 0),
      extraChargeMinor: Number(billMeta?.extra_charge_minor ?? 0),
    });
    this.engine.run(
      'UPDATE bills SET subtotal_minor = ?, discount_minor = ?, total_minor = ?, updated_at = ? WHERE id = ?',
      [calc.subtotalMinor, calc.discountMinor, calc.totalMinor, nowIso, billId]
    );
    return calc.totalMinor;
  }

  private finalizeBillAfterMutationSync(
    before: BillDetail,
    nowIso: string
  ): void {
    const newTotal = this.recomputeBillTotalSync(before.bill.id, nowIso);
    if (before.bill.status === 'paid') {
      const origPaid = before.bill.originalPaidMinor ?? before.bill.totalMinor;
      const anySent = before.flatNodes.some((n) => n.node.sentAt !== null);
      const validPaid =
        before.payments.length > 0 && before.paidSoFarMinor === newTotal;
      const nextStatus: BillStatus = validPaid
        ? 'paid'
        : anySent
          ? 'sent'
          : 'open';
      this.engine.run(
        'UPDATE bills SET is_reopened = 1, original_paid_minor = ?, status = ?, updated_at = ? WHERE id = ?',
        [origPaid, nextStatus, nowIso, before.bill.id]
      );
    } else if (
      before.bill.status !== 'void' &&
      before.payments.length > 0 &&
      before.paidSoFarMinor === newTotal &&
      newTotal > 0
    ) {
      this.engine.run(
        "UPDATE bills SET status = 'paid', original_paid_minor = ?, updated_at = ? WHERE id = ?",
        [before.bill.originalPaidMinor ?? newTotal, nowIso, before.bill.id]
      );
    }
  }

  private isDescendant(ancestor: ComputedNode, candidateId: number): boolean {
    for (const c of ancestor.children) {
      if (c.node.id === candidateId || this.isDescendant(c, candidateId)) {
        return true;
      }
    }
    return false;
  }

  private subtreeHeight(node: ComputedNode): number {
    if (node.children.length === 0) return 1;
    return 1 + Math.max(...node.children.map((c) => this.subtreeHeight(c)));
  }

  private mapShift(r: Record<string, unknown>): ShiftRecord {
    return {
      id: Number(r.id),
      openedAt: String(r.opened_at),
      closedAt: r.closed_at === null ? null : String(r.closed_at),
      openingFloatMinor: Number(r.opening_float_minor ?? 0),
      expectedCashMinor: Number(r.expected_cash_minor ?? 0),
      countedCashMinor:
        r.counted_cash_minor === null ? null : Number(r.counted_cash_minor),
      varianceMinor:
        r.variance_minor === null ? null : Number(r.variance_minor),
      denominationsJson:
        r.denominations_json === null ? null : String(r.denominations_json),
      notes: r.notes === null ? null : String(r.notes),
    };
  }

  private buildShiftSummary(shift: ShiftRecord): ShiftSummary {
    const startIso = shift.openedAt;
    const endIso = shift.closedAt ?? nowUtcIso();
    const cashPayRow = this.engine.queryOne<{ amt: number }>(
      `SELECT COALESCE(SUM(bp.amount_minor), 0) AS amt
       FROM bill_payments bp
       JOIN bills b ON b.id = bp.bill_id
       WHERE bp.method = 'cash' AND bp.created_at >= ? AND bp.created_at <= ? AND b.status != 'void'`,
      [startIso, endIso]
    );
    const cashRefRow = this.engine.queryOne<{ amt: number }>(
      `SELECT COALESCE(SUM(br.amount_minor), 0) AS amt
       FROM bill_refunds br
       WHERE br.method = 'cash' AND br.created_at >= ? AND br.created_at <= ?`,
      [startIso, endIso]
    );
    const movRows = this.engine.queryAll<{
      id: number;
      shift_id: number;
      kind: CashMovementKind;
      amount_minor: number;
      reason: string;
      created_at: string;
    }>(
      'SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY created_at DESC, id DESC',
      [shift.id]
    );
    let cashInMinor = 0;
    let cashOutMinor = 0;
    const movements: CashMovement[] = movRows.map((m) => {
      const amt = Number(m.amount_minor);
      if (m.kind === 'in') cashInMinor += amt;
      else cashOutMinor += amt;
      return {
        id: Number(m.id),
        shiftId: Number(m.shift_id),
        kind: m.kind,
        amountMinor: amt,
        reason: String(m.reason),
        createdAt: String(m.created_at),
      };
    });
    const cashSalesMinor = Number(cashPayRow?.amt ?? 0);
    const cashRefundsMinor = Number(cashRefRow?.amt ?? 0);
    const expectedCashMinor =
      shift.openingFloatMinor +
      cashSalesMinor +
      cashInMinor -
      cashOutMinor -
      cashRefundsMinor;
    return {
      shift,
      cashSalesMinor,
      cashRefundsMinor,
      cashInMinor,
      cashOutMinor,
      expectedCashMinor,
      movements,
    };
  }

  private mapBill(r: Record<string, unknown>): Bill {
    const tot = Number(r.total_minor ?? 0);
    const sub =
      r.subtotal_minor !== undefined && r.subtotal_minor !== null
        ? Number(r.subtotal_minor)
        : tot;
    const tableOrTakeaway = r.table_or_takeaway as TableOrTakeaway;
    const rawChannel = r.channel as OrderChannel | undefined;
    const channel: OrderChannel =
      rawChannel ?? (tableOrTakeaway === 'takeaway' ? 'takeaway' : 'dine_in');
    return {
      id: Number(r.id),
      orderNumber: Number(r.order_number),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      status: r.status as BillStatus,
      tableOrTakeaway,
      channel,
      tableNumber: r.table_number === null ? null : String(r.table_number),
      guestCount: Number(r.guest_count ?? 1),
      customerName:
        r.customer_name === null || r.customer_name === undefined
          ? null
          : String(r.customer_name),
      customerPhone:
        r.customer_phone === null || r.customer_phone === undefined
          ? null
          : String(r.customer_phone),
      notes: r.notes === null ? null : String(r.notes),
      subtotalMinor: sub,
      discountType:
        r.discount_type === 'percent' || r.discount_type === 'fixed'
          ? r.discount_type
          : null,
      discountValue: Number(r.discount_value ?? 0),
      discountMinor: Number(r.discount_minor ?? 0),
      discountReason:
        r.discount_reason === null || r.discount_reason === undefined
          ? null
          : String(r.discount_reason),
      extraChargeMinor: Number(r.extra_charge_minor ?? 0),
      extraChargeLabel:
        r.extra_charge_label === null || r.extra_charge_label === undefined
          ? null
          : String(r.extra_charge_label),
      totalMinor: tot,
      isReopened: Number(r.is_reopened) === 1,
      originalPaidMinor:
        r.original_paid_minor === null ? null : Number(r.original_paid_minor),
      voidReason: r.void_reason === null ? null : String(r.void_reason),
      dayClosedAt: r.day_closed_at === null ? null : String(r.day_closed_at),
      shiftId:
        r.shift_id === null || r.shift_id === undefined
          ? null
          : Number(r.shift_id),
    };
  }

  private buildTree(
    bill: Bill,
    nodes: OrderNode[],
    lines: OrderLine[],
    payments: BillPayment[],
    refunds: BillRefund[]
  ): BillDetail {
    const childrenByParent = new Map<number | null, OrderNode[]>();
    for (const n of nodes) {
      const list = childrenByParent.get(n.parentNodeId) ?? [];
      list.push(n);
      childrenByParent.set(n.parentNodeId, list);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) =>
        a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id - b.id
      );
    }
    const linesByNode = new Map<number, OrderLine[]>();
    for (const l of lines) {
      const list = linesByNode.get(l.nodeId) ?? [];
      list.push(l);
      linesByNode.set(l.nodeId, list);
    }

    const billPreviouslySent =
      bill.status === 'sent' || nodes.some((n) => n.sentAt !== null);

    const nodesById = new Map<number, ComputedNode>();
    const flatNodes: ComputedNode[] = [];

    const buildNode = (
      node: OrderNode,
      depth: number,
      parentPath: string
    ): ComputedNode => {
      const nodePath = parentPath ? `${parentPath} > ${node.label}` : node.label;
      const nodeLines = linesByNode.get(node.id) ?? [];
      let ownSub = 0;
      for (const l of nodeLines) ownSub += l.lineTotalMinor;
      const rawChildren = childrenByParent.get(node.id) ?? [];
      const builtChildren: ComputedNode[] = [];
      let childSub = 0;
      let childCount = 0;
      for (const c of rawChildren) {
        const bc = buildNode(c, depth + 1, nodePath);
        builtChildren.push(bc);
        childSub += bc.subtreeSubtotalMinor;
        childCount += bc.subtreeLineCount;
      }
      const lineUnsent = nodeLines.some((l) => l.qty > l.sentQty);
      const hasUnsentChanges =
        lineUnsent ||
        (node.sentAt === null ? billPreviouslySent : node.updatedAt > node.sentAt);
      const computed: ComputedNode = {
        node,
        depth,
        nodePath,
        lines: nodeLines,
        children: builtChildren,
        ownLineCount: nodeLines.length,
        subtreeLineCount: nodeLines.length + childCount,
        ownSubtotalMinor: ownSub,
        subtreeSubtotalMinor: ownSub + childSub,
        hasUnsentChanges,
      };
      nodesById.set(node.id, computed);
      return computed;
    };

    const roots = childrenByParent.get(null) ?? [];
    const rootOrderNode: OrderNode = roots[0] ?? {
      id: -1,
      billId: bill.id,
      parentNodeId: null,
      label: 'Order',
      sortOrder: 0,
      createdAt: bill.createdAt,
      updatedAt: bill.updatedAt,
      sentAt: null,
    };
    const rootNode = buildNode(rootOrderNode, 1, '');
    const walkPre = (cur: ComputedNode) => {
      flatNodes.push(cur);
      for (const c of cur.children) walkPre(c);
    };
    walkPre(rootNode);

    let paidSoFarMinor = 0;
    for (const p of payments) paidSoFarMinor += p.amountMinor;
    let refundedSoFarMinor = 0;
    for (const r of refunds) refundedSoFarMinor += r.amountMinor;

    const unsentDeltaCount = lines.reduce(
      (acc, l) => acc + Math.max(0, l.qty - l.sentQty),
      0
    );

    const foodSent = nodes.some((n) => n.sentAt !== null);
    const isCompleted = foodSent && bill.status === 'paid';

    return {
      bill,
      rootNode,
      nodesById,
      flatNodes,
      flatLines: lines,
      payments,
      refunds,
      paidSoFarMinor,
      refundedSoFarMinor,
      netPaidMinor: Math.max(0, paidSoFarMinor - refundedSoFarMinor),
      totalItemCount: lines.length,
      hasUnsentChanges:
        unsentDeltaCount > 0 || flatNodes.some((n) => n.hasUnsentChanges),
      unsentDeltaCount,
      foodSent,
      isCompleted,
      isSingleNode: flatNodes.length <= 1,
      remainingMinor: bill.totalMinor - paidSoFarMinor,
      needsPaymentReconfirm:
        bill.isReopened &&
        (bill.status !== 'paid' || paidSoFarMinor !== bill.totalMinor),
    };
  }
}

export { computeBillDiscountMinor };
