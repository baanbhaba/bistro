export const DEFAULT_SETTINGS: Record<string, string> = {
  restaurant_name: '',
  restaurant_address: '',
  restaurant_phone: '',
  upi_vpa: '',
  slip_footer: 'Thank you for dining with us!',
  currency_symbol: '₹',
  next_order_number: '1',
  next_kot_number: '1',
  default_export_format: 'xlsx',
  slip_paper_width_mm: '80',
  auto_print_kot: '0',
  auto_backup_keep_days: '7',
  last_auto_backup_at: '',
  auto_close_nudge_enabled: '1',
  auto_close_nudge_time: '23:00',
  app_version: '2.0.0',
  table_number_enabled: '1',
  printer_mode: 'os_dialog',
  printer_device_name: '',
  printer_host: '',
  printer_port: '9100',
  printer_auto_cut: '1',
  show_prep_slip_print: '0',
};

export const SCHEMA_STATEMENTS_V2: string[] = [
  `CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    is_active INTEGER NOT NULL DEFAULT 1,
    is_available INTEGER NOT NULL DEFAULT 1,
    shortcode TEXT NULL,
    diet_type TEXT NOT NULL DEFAULT 'none' CHECK (diet_type IN ('none','veg','non_veg','egg','drink')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_items_cat_active_sort ON items(category_id, is_active, sort_order)`,
  `CREATE INDEX idx_items_shortcode ON items(shortcode)`,
  `CREATE TABLE extras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE item_extras (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    extra_id INTEGER NOT NULL REFERENCES extras(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, extra_id)
  )`,
  `CREATE TABLE floor_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    zone TEXT NOT NULL DEFAULT 'Main Hall',
    capacity INTEGER NOT NULL DEFAULT 4,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opened_at TEXT NOT NULL,
    closed_at TEXT NULL,
    opening_float_minor INTEGER NOT NULL DEFAULT 0,
    expected_cash_minor INTEGER NOT NULL DEFAULT 0,
    counted_cash_minor INTEGER NULL,
    variance_minor INTEGER NULL,
    denominations_json TEXT NULL,
    notes TEXT NULL
  )`,
  `CREATE TABLE cash_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('in','out')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_cash_movements_shift ON cash_movements(shift_id)`,
  `CREATE TABLE bills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number INTEGER NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open','sent','paid','void')) DEFAULT 'open',
    table_or_takeaway TEXT NOT NULL CHECK (table_or_takeaway IN ('table','takeaway')) DEFAULT 'table',
    channel TEXT NOT NULL DEFAULT 'dine_in' CHECK (channel IN ('dine_in','takeaway','zomato','swiggy','delivery')),
    table_number TEXT NULL,
    guest_count INTEGER NOT NULL DEFAULT 1,
    customer_name TEXT NULL,
    customer_phone TEXT NULL,
    notes TEXT NULL,
    subtotal_minor INTEGER NOT NULL DEFAULT 0,
    discount_type TEXT NULL CHECK (discount_type IN ('percent','fixed')),
    discount_value INTEGER NOT NULL DEFAULT 0,
    discount_minor INTEGER NOT NULL DEFAULT 0,
    discount_reason TEXT NULL,
    extra_charge_minor INTEGER NOT NULL DEFAULT 0,
    extra_charge_label TEXT NULL,
    total_minor INTEGER NOT NULL DEFAULT 0,
    is_reopened INTEGER NOT NULL DEFAULT 0,
    original_paid_minor INTEGER NULL,
    void_reason TEXT NULL,
    day_closed_at TEXT NULL,
    shift_id INTEGER NULL REFERENCES shifts(id) ON DELETE SET NULL
  )`,
  `CREATE INDEX idx_bills_status_created ON bills(status, created_at DESC)`,
  `CREATE INDEX idx_bills_order_number ON bills(order_number)`,
  `CREATE INDEX idx_bills_day_closed ON bills(day_closed_at, created_at DESC)`,
  `CREATE TABLE order_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    parent_node_id INTEGER NULL REFERENCES order_nodes(id) ON DELETE RESTRICT,
    label TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sent_at TEXT NULL
  )`,
  `CREATE INDEX idx_order_nodes_tree ON order_nodes(bill_id, parent_node_id, sort_order)`,
  `CREATE UNIQUE INDEX idx_order_nodes_one_root ON order_nodes(bill_id) WHERE parent_node_id IS NULL`,
  `CREATE TABLE order_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES order_nodes(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
    qty INTEGER NOT NULL CHECK (qty > 0),
    sent_qty INTEGER NOT NULL DEFAULT 0,
    unit_price_minor INTEGER NOT NULL,
    discount_minor INTEGER NOT NULL DEFAULT 0,
    line_total_minor INTEGER NOT NULL,
    notes TEXT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_order_lines_node_created ON order_lines(node_id, created_at)`,
  `CREATE TABLE order_line_extras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_line_id INTEGER NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE,
    extra_id INTEGER NOT NULL REFERENCES extras(id) ON DELETE RESTRICT,
    price_minor INTEGER NOT NULL,
    qty INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE bill_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('cash','online','zomato','swiggy','other')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    note TEXT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_bill_payments_bill ON bill_payments(bill_id)`,
  `CREATE TABLE bill_refunds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('cash','online','zomato','swiggy','other')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_bill_refunds_bill ON bill_refunds(bill_id)`,
  `CREATE TABLE kot_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kot_number INTEGER NOT NULL,
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    batch_type TEXT NOT NULL DEFAULT 'new' CHECK (batch_type IN ('new','cancel')),
    created_at TEXT NOT NULL,
    bumped_at TEXT NULL
  )`,
  `CREATE INDEX idx_kot_batches_bill ON kot_batches(bill_id, created_at DESC)`,
  `CREATE INDEX idx_kot_batches_pending ON kot_batches(bumped_at, created_at ASC)`,
  `CREATE TABLE kot_batch_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES kot_batches(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    node_label TEXT NOT NULL,
    qty_delta INTEGER NOT NULL,
    notes TEXT NULL,
    extras_summary TEXT NULL
  )`,
  `CREATE INDEX idx_kot_batch_items_batch ON kot_batch_items(batch_id)`,
  `CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id INTEGER NULL,
    order_number INTEGER NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC)`,
  `CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

export const DEFAULT_FLOOR_TABLES: Array<{
  name: string;
  zone: string;
  capacity: number;
  sortOrder: number;
}> = [
  { name: '1', zone: 'Main Hall', capacity: 4, sortOrder: 1 },
  { name: '2', zone: 'Main Hall', capacity: 4, sortOrder: 2 },
  { name: '3', zone: 'Main Hall', capacity: 4, sortOrder: 3 },
  { name: '4', zone: 'Main Hall', capacity: 4, sortOrder: 4 },
  { name: '5', zone: 'Main Hall', capacity: 6, sortOrder: 5 },
  { name: '6', zone: 'Main Hall', capacity: 6, sortOrder: 6 },
  { name: '7', zone: 'Main Hall', capacity: 2, sortOrder: 7 },
  { name: '8', zone: 'Main Hall', capacity: 2, sortOrder: 8 },
];
