export type BillStatus = 'open' | 'sent' | 'paid' | 'void';
export type TableOrTakeaway = 'table' | 'takeaway';
export type OrderChannel =
  | 'dine_in'
  | 'takeaway'
  | 'zomato'
  | 'swiggy'
  | 'delivery';
export type DietType = 'none' | 'veg' | 'non_veg' | 'egg' | 'drink';
export type DiscountType = 'percent' | 'fixed';
export type PaymentMethod = 'cash' | 'online' | 'zomato' | 'swiggy' | 'other';
export type ExportFormat = 'pdf' | 'xlsx' | 'csv';
export type CashMovementKind = 'in' | 'out';
export type PrinterMode = 'os_dialog' | 'os_device' | 'network_escpos';

export interface MenuCategory {
  id: number;
  name: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  itemCount: number;
}

export interface MenuItem {
  id: number;
  name: string;
  priceMinor: number;
  categoryId: number;
  isActive: boolean;
  isAvailable: boolean;
  shortcode: string | null;
  dietType: DietType;
  sortOrder: number;
  createdAt: string;
  allowedExtraIds: number[];
  recentFrequency: number;
  categoryName: string;
}

export interface Extra {
  id: number;
  name: string;
  priceMinor: number;
  isActive: boolean;
  createdAt: string;
}

export interface Bill {
  id: number;
  orderNumber: number;
  createdAt: string;
  updatedAt: string;
  status: BillStatus;
  tableOrTakeaway: TableOrTakeaway;
  channel: OrderChannel;
  tableNumber: string | null;
  guestCount: number;
  customerName: string | null;
  customerPhone: string | null;
  notes: string | null;
  subtotalMinor: number;
  discountType: DiscountType | null;
  discountValue: number;
  discountMinor: number;
  discountReason: string | null;
  extraChargeMinor: number;
  extraChargeLabel: string | null;
  totalMinor: number;
  isReopened: boolean;
  originalPaidMinor: number | null;
  voidReason: string | null;
  dayClosedAt: string | null;
  shiftId: number | null;
}

export interface OrderNode {
  id: number;
  billId: number;
  parentNodeId: number | null;
  label: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

export interface OrderLineExtra {
  id: number;
  orderLineId: number;
  extraId: number;
  extraName: string;
  priceMinor: number;
  qty: number;
}

export interface OrderLine {
  id: number;
  nodeId: number;
  itemId: number;
  itemName: string;
  qty: number;
  sentQty: number;
  unitPriceMinor: number;
  discountMinor: number;
  lineTotalMinor: number;
  notes: string | null;
  createdAt: string;
  extras: OrderLineExtra[];
}

export interface BillPayment {
  id: number;
  billId: number;
  method: PaymentMethod;
  amountMinor: number;
  note: string | null;
  createdAt: string;
}

export interface BillRefund {
  id: number;
  billId: number;
  method: PaymentMethod;
  amountMinor: number;
  reason: string;
  createdAt: string;
}

export interface BillSummary {
  bill: Bill;
  itemCount: number;
  dishCount: number;
  paidMinor: number;
  refundedMinor: number;
  paymentMethods: PaymentMethod[];
  hasUnsentChanges: boolean;
  foodSent: boolean;
  isCompleted: boolean;
  itemNames: string[];
  itemPreview: Array<{ name: string; qty: number; notes?: string[] }>;
}

export interface ComputedNode {
  node: OrderNode;
  depth: number;
  nodePath: string;
  lines: OrderLine[];
  children: ComputedNode[];
  ownLineCount: number;
  subtreeLineCount: number;
  ownSubtotalMinor: number;
  subtreeSubtotalMinor: number;
  hasUnsentChanges: boolean;
}

export interface BillDetail {
  bill: Bill;
  rootNode: ComputedNode;
  nodesById: Map<number, ComputedNode>;
  flatNodes: ComputedNode[];
  flatLines: OrderLine[];
  payments: BillPayment[];
  refunds: BillRefund[];
  paidSoFarMinor: number;
  refundedSoFarMinor: number;
  netPaidMinor: number;
  totalItemCount: number;
  hasUnsentChanges: boolean;
  unsentDeltaCount: number;
  foodSent: boolean;
  isCompleted: boolean;
  isSingleNode: boolean;
  remainingMinor: number;
  needsPaymentReconfirm: boolean;
}

export interface FloorTable {
  id: number;
  name: string;
  zone: string;
  capacity: number;
  sortOrder: number;
  isActive: boolean;
}

export interface KotBatchItem {
  id: number;
  batchId: number;
  itemId: number;
  itemName: string;
  nodeLabel: string;
  qtyDelta: number;
  notes: string | null;
  extrasSummary: string | null;
}

export interface KotBatch {
  id: number;
  kotNumber: number;
  billId: number;
  orderNumber: number;
  channel: OrderChannel;
  tableOrTakeaway: TableOrTakeaway;
  tableNumber: string | null;
  batchType: 'new' | 'cancel';
  createdAt: string;
  bumpedAt: string | null;
  items: KotBatchItem[];
}

export interface ShiftRecord {
  id: number;
  openedAt: string;
  closedAt: string | null;
  openingFloatMinor: number;
  expectedCashMinor: number;
  countedCashMinor: number | null;
  varianceMinor: number | null;
  denominationsJson: string | null;
  notes: string | null;
}

export interface CashMovement {
  id: number;
  shiftId: number;
  kind: CashMovementKind;
  amountMinor: number;
  reason: string;
  createdAt: string;
}

export interface ShiftSummary {
  shift: ShiftRecord;
  cashSalesMinor: number;
  cashRefundsMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
  expectedCashMinor: number;
  movements: CashMovement[];
}

export interface AuditLogEntry {
  id: number;
  billId: number | null;
  orderNumber: number | null;
  action: string;
  details: string;
  createdAt: string;
}

export interface SalesReport {
  orderCount: number;
  settledCount: number;
  voidCount: number;
  dishesSold: number;
  grossSalesMinor: number;
  discountMinor: number;
  extraChargeMinor: number;
  netSalesMinor: number;
  collectedMinor: number;
  refundedMinor: number;
  unpaidCount: number;
  unpaidMinor: number;
  avgOrderMinor: number;
  byPaymentMethod: Record<PaymentMethod, number>;
  byChannel: Record<OrderChannel, { count: number; netMinor: number }>;
  topItems: Array<{
    itemId: number;
    itemName: string;
    categoryName: string;
    qty: number;
    revenueMinor: number;
  }>;
  byCategory: Array<{
    categoryName: string;
    qty: number;
    revenueMinor: number;
  }>;
  auditLogs: AuditLogEntry[];
}

export interface AppSettings {
  restaurantName: string;
  restaurantAddress: string;
  restaurantPhone: string;
  upiVpa: string;
  slipFooter: string;
  currencySymbol: string;
  nextOrderNumber: number;
  nextKotNumber: number;
  defaultExportFormat: ExportFormat;
  slipPaperWidthMm: 58 | 80;
  autoPrintKot: boolean;
  autoBackupKeepDays: number;
  lastAutoBackupAt: string;
  autoCloseNudgeEnabled: boolean;
  autoCloseNudgeTime: string;
  appVersion: string;
  tableNumberEnabled: boolean;
  printerMode: PrinterMode;
  printerDeviceName: string;
  printerHost: string;
  printerPort: number;
  printerAutoCut: boolean;
  showPrepSlipPrint: boolean;
}

export type UndoAction =
  | {
      kind: 'line_delete';
      label: string;
      billId: number;
      line: OrderLine;
      autoPrunedNode: OrderNode | null;
      prevStatus: BillStatus;
      prevIsReopened: boolean;
      prevOriginalPaidMinor: number | null;
    }
  | {
      kind: 'node_delete';
      label: string;
      billId: number;
      deletedNodes: OrderNode[];
      deletedLines: OrderLine[];
      reassignedLineOriginalNodeIds: Array<[number, number]>;
      prevStatus: BillStatus;
      prevIsReopened: boolean;
      prevOriginalPaidMinor: number | null;
    }
  | {
      kind: 'void_bill';
      label: string;
      billId: number;
      prevStatus: BillStatus;
      prevVoidReason: string | null;
    };
