import '../core/constants.dart';

/// SQLite DDL for Bistro schema v1.
class BistroSchema {
  BistroSchema._();

  static const int version = BistroConstants.dbSchemaVersion;

  static const List<String> createStatementsV1 = [
    '''
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )
    ''',
    '''
    CREATE TABLE items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
    ''',
    'CREATE INDEX idx_items_cat_active_sort ON items(category_id, is_active, sort_order)',
    '''
    CREATE TABLE extras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )
    ''',
    '''
    CREATE TABLE item_extras (
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      extra_id INTEGER NOT NULL REFERENCES extras(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, extra_id)
    )
    ''',
    '''
    CREATE TABLE bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number INTEGER NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open','sent','paid','void')) DEFAULT 'open',
      table_or_takeaway TEXT NOT NULL CHECK (table_or_takeaway IN ('table','takeaway')) DEFAULT 'table',
      table_number TEXT NULL,
      notes TEXT NULL,
      total_minor INTEGER NOT NULL DEFAULT 0,
      is_reopened INTEGER NOT NULL DEFAULT 0,
      original_paid_minor INTEGER NULL,
      void_reason TEXT NULL,
      day_closed_at TEXT NULL
    )
    ''',
    'CREATE INDEX idx_bills_status_created ON bills(status, created_at DESC)',
    'CREATE INDEX idx_bills_order_number ON bills(order_number)',
    '''
    CREATE TABLE order_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
      parent_node_id INTEGER NULL REFERENCES order_nodes(id) ON DELETE RESTRICT,
      label TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sent_at TEXT NULL
    )
    ''',
    'CREATE INDEX idx_order_nodes_tree ON order_nodes(bill_id, parent_node_id, sort_order)',
    'CREATE UNIQUE INDEX idx_order_nodes_one_root ON order_nodes(bill_id) WHERE parent_node_id IS NULL',
    '''
    CREATE TABLE order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id INTEGER NOT NULL REFERENCES order_nodes(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
      qty INTEGER NOT NULL CHECK (qty > 0),
      unit_price_minor INTEGER NOT NULL,
      line_total_minor INTEGER NOT NULL,
      notes TEXT NULL,
      created_at TEXT NOT NULL
    )
    ''',
    'CREATE INDEX idx_order_lines_node_created ON order_lines(node_id, created_at)',
    '''
    CREATE TABLE order_line_extras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_line_id INTEGER NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE,
      extra_id INTEGER NOT NULL REFERENCES extras(id) ON DELETE RESTRICT,
      price_minor INTEGER NOT NULL,
      qty INTEGER NOT NULL DEFAULT 1
    )
    ''',
    '''
    CREATE TABLE bill_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK (method IN ('cash','online','zomato','swiggy','other')),
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      note TEXT NULL,
      created_at TEXT NOT NULL
    )
    ''',
    'CREATE INDEX idx_bill_payments_bill ON bill_payments(bill_id)',
    '''
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
    ''',
  ];
}
