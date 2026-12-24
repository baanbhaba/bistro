import type { Database } from 'sql.js';

export interface SeedCategory {
  name: string;
  items: Array<[name: string, priceRupees: number]>;
}

export const RESTAURANT_MENU_SEED: SeedCategory[] = [];

export function applyRestaurantMenuSeed(db: Database): void {
  const now = new Date().toISOString();
  db.run('BEGIN');
  try {
    const catStmt = db.prepare(
      'INSERT INTO categories (name, sort_order, is_active, created_at) VALUES (?, ?, 1, ?)'
    );
    const itemStmt = db.prepare(
      'INSERT INTO items (name, price_minor, category_id, is_active, sort_order, created_at) VALUES (?, ?, ?, 1, ?, ?)'
    );

    RESTAURANT_MENU_SEED.forEach((cat, catIdx) => {
      catStmt.run([cat.name, catIdx, now]);
      const idStmt = db.prepare('SELECT last_insert_rowid() AS id');
      idStmt.step();
      const catId = Number(idStmt.getAsObject().id);
      idStmt.free();
      cat.items.forEach(([itemName, priceRupees], itemIdx) => {
        itemStmt.run([
          itemName,
          Math.round(priceRupees * 100),
          catId,
          itemIdx,
          now,
        ]);
      });
    });

    catStmt.free();
    itemStmt.free();
    db.run('COMMIT');
  } catch (err) {
    try {
      db.run('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
