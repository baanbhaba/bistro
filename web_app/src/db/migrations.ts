import type { Database } from 'sql.js';
import { DEFAULT_FLOOR_TABLES } from './schema';

export const LATEST_SCHEMA_VERSION = 2;

export interface MigrationStep {
  fromVersion: number;
  toVersion: number;
  description: string;
  apply: (db: Database) => void;
}

export function seedDefaultFloorTables(db: Database): void {
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO floor_tables (name, zone, capacity, sort_order, is_active) VALUES (?, ?, ?, ?, 1)'
  );
  for (const t of DEFAULT_FLOOR_TABLES) {
    stmt.run([t.name, t.zone, t.capacity, t.sortOrder]);
  }
  stmt.free();
}

export const DEFAULT_MIGRATIONS: MigrationStep[] = [
  {
    fromVersion: 1,
    toVersion: 2,
    description:
      'Add shortcodes, 86 availability, diet badges, discounts, extra charges, floor tables, delta KOT batches, shifts, refunds, and audit logs.',
    apply: (db: Database) => {
      db.run('ALTER TABLE items ADD COLUMN is_available INTEGER NOT NULL DEFAULT 1');
      db.run('ALTER TABLE items ADD COLUMN shortcode TEXT NULL');
      db.run(
        "ALTER TABLE items ADD COLUMN diet_type TEXT NOT NULL DEFAULT 'none'"
      );
      db.run('CREATE INDEX IF NOT EXISTS idx_items_shortcode ON items(shortcode)');

      db.run(
        "ALTER TABLE bills ADD COLUMN channel TEXT NOT NULL DEFAULT 'dine_in'"
      );
      db.run('ALTER TABLE bills ADD COLUMN guest_count INTEGER NOT NULL DEFAULT 1');
      db.run('ALTER TABLE bills ADD COLUMN customer_name TEXT NULL');
      db.run('ALTER TABLE bills ADD COLUMN customer_phone TEXT NULL');
      db.run(
        'ALTER TABLE bills ADD COLUMN subtotal_minor INTEGER NOT NULL DEFAULT 0'
      );
      db.run('ALTER TABLE bills ADD COLUMN discount_type TEXT NULL');
      db.run(
        'ALTER TABLE bills ADD COLUMN discount_value INTEGER NOT NULL DEFAULT 0'
      );
      db.run(
        'ALTER TABLE bills ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0'
      );
      db.run('ALTER TABLE bills ADD COLUMN discount_reason TEXT NULL');
      db.run(
        'ALTER TABLE bills ADD COLUMN extra_charge_minor INTEGER NOT NULL DEFAULT 0'
      );
      db.run('ALTER TABLE bills ADD COLUMN extra_charge_label TEXT NULL');
      db.run('ALTER TABLE bills ADD COLUMN shift_id INTEGER NULL');
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_bills_day_closed ON bills(day_closed_at, created_at DESC)'
      );

      db.run(
        "UPDATE bills SET subtotal_minor = total_minor, channel = CASE WHEN table_or_takeaway = 'takeaway' THEN 'takeaway' ELSE 'dine_in' END"
      );

      db.run('ALTER TABLE order_lines ADD COLUMN sent_qty INTEGER NOT NULL DEFAULT 0');
      db.run(
        'ALTER TABLE order_lines ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0'
      );
      db.run(
        'UPDATE order_lines SET sent_qty = qty WHERE node_id IN (SELECT id FROM order_nodes WHERE sent_at IS NOT NULL)'
      );

      db.run(`CREATE TABLE IF NOT EXISTS floor_tables (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        zone TEXT NOT NULL DEFAULT 'Main Hall',
        capacity INTEGER NOT NULL DEFAULT 4,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1
      )`);
      seedDefaultFloorTables(db);

      db.run(`CREATE TABLE IF NOT EXISTS shifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        opened_at TEXT NOT NULL,
        closed_at TEXT NULL,
        opening_float_minor INTEGER NOT NULL DEFAULT 0,
        expected_cash_minor INTEGER NOT NULL DEFAULT 0,
        counted_cash_minor INTEGER NULL,
        variance_minor INTEGER NULL,
        denominations_json TEXT NULL,
        notes TEXT NULL
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS cash_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('in','out')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_cash_movements_shift ON cash_movements(shift_id)'
      );

      db.run(`CREATE TABLE IF NOT EXISTS bill_refunds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
        method TEXT NOT NULL CHECK (method IN ('cash','online','zomato','swiggy','other')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_bill_refunds_bill ON bill_refunds(bill_id)'
      );

      db.run(`CREATE TABLE IF NOT EXISTS kot_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kot_number INTEGER NOT NULL,
        bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
        batch_type TEXT NOT NULL DEFAULT 'new' CHECK (batch_type IN ('new','cancel')),
        created_at TEXT NOT NULL,
        bumped_at TEXT NULL
      )`);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_kot_batches_bill ON kot_batches(bill_id, created_at DESC)'
      );
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_kot_batches_pending ON kot_batches(bumped_at, created_at ASC)'
      );

      db.run(`CREATE TABLE IF NOT EXISTS kot_batch_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id INTEGER NOT NULL REFERENCES kot_batches(id) ON DELETE CASCADE,
        item_id INTEGER NOT NULL,
        item_name TEXT NOT NULL,
        node_label TEXT NOT NULL,
        qty_delta INTEGER NOT NULL,
        notes TEXT NULL,
        extras_summary TEXT NULL
      )`);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_kot_batch_items_batch ON kot_batch_items(batch_id)'
      );

      db.run(`CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bill_id INTEGER NULL,
        order_number INTEGER NULL,
        action TEXT NOT NULL,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)'
      );
    },
  },
];

export function readUserVersion(db: Database): number {
  const stmt = db.prepare('PRAGMA user_version');
  try {
    if (stmt.step()) {
      const obj = stmt.getAsObject();
      const val = Object.values(obj)[0];
      return Number(val ?? 0) || 0;
    }
    return 0;
  } finally {
    stmt.free();
  }
}

export function setUserVersion(db: Database, version: number): void {
  const safe = Math.max(0, Math.floor(version));
  db.run(`PRAGMA user_version = ${safe}`);
}

export function hasExistingBillsTable(db: Database): boolean {
  const stmt = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bills'"
  );
  try {
    return stmt.step();
  } finally {
    stmt.free();
  }
}

export async function runForwardMigrations(
  db: Database,
  options?: {
    targetVersion?: number;
    migrations?: MigrationStep[];
    onBeforeUpgrade?: (
      fromVersion: number,
      toVersion: number
    ) => Promise<void> | void;
  }
): Promise<{
  migrated: boolean;
  fromVersion: number;
  toVersion: number;
}> {
  const targetVersion = options?.targetVersion ?? LATEST_SCHEMA_VERSION;
  const migrations = options?.migrations ?? DEFAULT_MIGRATIONS;

  let current = readUserVersion(db);
  if (current === 0 && hasExistingBillsTable(db)) {
    setUserVersion(db, 1);
    current = 1;
  }

  if (current > targetVersion) {
    throw new Error(
      `Database schema version (v${current}) is newer than this version of Bistro supports (v${targetVersion}). Please install the latest Bistro update.`
    );
  }

  if (current >= targetVersion) {
    return { migrated: false, fromVersion: current, toVersion: current };
  }

  await options?.onBeforeUpgrade?.(current, targetVersion);

  const startVersion = current;
  while (current < targetVersion) {
    const nextStep = migrations.find((m) => m.fromVersion === current);
    if (!nextStep) {
      throw new Error(
        `Missing database migration step from schema v${current} toward v${targetVersion}.`
      );
    }
    db.run('BEGIN');
    try {
      nextStep.apply(db);
      setUserVersion(db, nextStep.toVersion);
      db.run('COMMIT');
      current = nextStep.toVersion;
    } catch (err) {
      try {
        db.run('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  return {
    migrated: current !== startVersion,
    fromVersion: startVersion,
    toVersion: current,
  };
}
