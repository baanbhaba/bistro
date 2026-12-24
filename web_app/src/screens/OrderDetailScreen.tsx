import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatCurrency, formatPlainMinor, parseToMinor } from '../core/currency';
import { encodeSlipOrderCode } from '../core/orderCode';
import { fzfFilterAndRank, parseShortcodeEntry } from '../core/search';
import {
  BistroRepository,
  type ExtraSelectionInput,
} from '../db/repository';
import type {
  AppSettings,
  BillDetail,
  ComputedNode,
  DietType,
  DiscountType,
  Extra,
  MenuItem,
  OrderChannel,
  OrderLine,
  TableOrTakeaway,
  UndoAction,
} from '../types';
import {
  AddIcon,
  BackIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EditIcon,
  MoreIcon,
  PrinterIcon,
  SearchIcon,
} from '../components/Icons';
import {
  PaymentModal,
  SlipPreviewModal,
  ConfirmModal,
  TextPromptModal,
} from '../components/Modals';
import { SplitBillModal } from '../components/SplitBillModal';

const PRIMARY_ORDER_TYPES: Array<{ id: 'dine_in' | 'takeaway' | 'delivery'; label: string }> = [
  { id: 'dine_in', label: 'Dine-In' },
  { id: 'takeaway', label: 'Parcel' },
  { id: 'delivery', label: 'Delivery' },
];

const DELIVERY_PARTNERS: Array<{ id: OrderChannel; label: string }> = [
  { id: 'delivery', label: 'Direct' },
  { id: 'zomato', label: 'Zomato' },
  { id: 'swiggy', label: 'Swiggy' },
];

function isDeliveryChannel(ch: OrderChannel): boolean {
  return ch === 'delivery' || ch === 'zomato' || ch === 'swiggy';
}

export const OrderDetailScreen: React.FC<{
  repo: BistroRepository;
  billId: number | null;
  initialTable?: string | null;
  settings: AppSettings;
  reconfirmIds: Set<number>;
  onMarkReconfirm: (id: number) => void;
  onClearReconfirm: (id: number) => void;
  onRefresh: () => void;
  onBillCreated: (billId: number) => void;
  onOpenOrder: (billId: number | null) => void;
  onBack: () => void;
  onOpenMenuManager: () => void;
  onOpenExport: (billId: number) => void;
  onRecordUndo: (action: UndoAction) => void;
  onShowSnack: (msg: string, withUndo?: boolean) => void;
}> = ({
  repo,
  billId,
  initialTable = null,
  settings,
  reconfirmIds,
  onMarkReconfirm,
  onClearReconfirm,
  onRefresh,
  onBillCreated,
  onOpenOrder,
  onBack,
  onOpenMenuManager,
  onOpenExport,
  onRecordUndo,
  onShowSnack,
}) => {
  const detail = billId !== null ? repo.fetchDetail(billId) : null;
  const categories = repo.listCategories(true);
  const items = repo.listItems(true);
  const extras = repo.listExtras();

  const [showPopularOnly, setShowPopularOnly] = useState(false);
  const [dietFilter, setDietFilter] = useState<'all' | DietType>('all');
  const [menuInput, setMenuInput] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
  const [collapsedNodes, setCollapsedNodes] = useState<Set<number>>(new Set());
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [nodeMenuOpenId, setNodeMenuOpenId] = useState<number | null>(null);
  const [showPayment, setShowPayment] = useState(false);
  const [showSplitModal, setShowSplitModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showDiscountModal, setShowDiscountModal] = useState(false);
  const [showChargeModal, setShowChargeModal] = useState(false);

  const [lineModal, setLineModal] = useState<{
    item?: MenuItem;
    existing?: OrderLine;
  } | null>(null);
  const [moveLineTarget, setMoveLineTarget] = useState<OrderLine | null>(null);
  const [moveNodeTarget, setMoveNodeTarget] = useState<ComputedNode | null>(null);
  const [deleteNodeTarget, setDeleteNodeTarget] = useState<ComputedNode | null>(null);
  const [addNodeParentId, setAddNodeParentId] = useState<number | null>(null);
  const [renameNodeTarget, setRenameNodeTarget] = useState<ComputedNode | null>(null);
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [showSlipPreview, setShowSlipPreview] = useState(false);

  const [draftChannel, setDraftChannel] = useState<OrderChannel>(
    initialTable ? 'dine_in' : 'dine_in'
  );
  const [tableInput, setTableInput] = useState(
    detail?.bill.tableNumber ?? initialTable ?? ''
  );
  const [notesInput, setNotesInput] = useState(detail?.bill.notes ?? '');
  const [customerNameInput, setCustomerNameInput] = useState(
    detail?.bill.customerName ?? ''
  );
  const [customerPhoneInput, setCustomerPhoneInput] = useState(
    detail?.bill.customerPhone ?? ''
  );
  const [showGuestMeta, setShowGuestMeta] = useState(false);

  const lastWarnedTable = useRef<string | null>(null);
  const warnedDepth3 = useRef(false);
  const menuSearchRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreMenuOpen && nodeMenuOpenId === null) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        moreMenuOpen &&
        moreMenuRef.current &&
        !moreMenuRef.current.contains(e.target as Node)
      ) {
        setMoreMenuOpen(false);
      }
      if (nodeMenuOpenId !== null) {
        setNodeMenuOpenId(null);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [moreMenuOpen, nodeMenuOpenId]);

  useEffect(() => {
    if (!detail) {
      setTableInput(initialTable ?? '');
      setNotesInput('');
      setCustomerNameInput('');
      setCustomerPhoneInput('');
      return;
    }
    setTableInput(detail.bill.tableNumber ?? '');
    setNotesInput(detail.bill.notes ?? '');
    setCustomerNameInput(detail.bill.customerName ?? '');
    setCustomerPhoneInput(detail.bill.customerPhone ?? '');
  }, [
    detail?.bill.id,
    detail?.bill.tableNumber,
    detail?.bill.notes,
    detail?.bill.customerName,
    detail?.bill.customerPhone,
    initialTable,
  ]);

  const effectiveNodeId =
    detail && selectedNodeId !== null && detail.nodesById.has(selectedNodeId)
      ? selectedNodeId
      : detail?.rootNode.node.id ?? -1;

  const activeNode = detail?.nodesById.get(effectiveNodeId);
  const activeNodeLabel = activeNode?.node.label ?? 'Order';

  // Map item_id -> total qty in currently selected node for instant menu tile steppers
  const activeNodeItemQty = useMemo(() => {
    const m = new Map<number, number>();
    if (!activeNode) return m;
    for (const l of activeNode.lines) {
      m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.qty);
    }
    return m;
  }, [activeNode]);

  const recentTop = useMemo(
    () =>
      items
        .filter((i) => i.recentFrequency > 0 && i.isAvailable)
        .sort((a, b) =>
          b.recentFrequency !== a.recentFrequency
            ? b.recentFrequency - a.recentFrequency
            : a.name.localeCompare(b.name)
        )
        .slice(0, 12),
    [items]
  );

  // Instant 0ms fuzzy search across dish name, section/category name, and shortcodes
  const displayedMenu = useMemo(() => {
    let base = showPopularOnly && !menuInput.trim() ? recentTop : items;
    if (dietFilter !== 'all') {
      base = base.filter((i) => i.dietType === dietFilter);
    }
    const sc = parseShortcodeEntry(menuInput);
    const searchStr = sc && menuInput.includes('*') ? sc.code : menuInput;
    return fzfFilterAndRank(
      searchStr,
      base,
      (i) => i.name,
      (i) => i.recentFrequency,
      (i) => i.shortcode,
      (i) => i.categoryName
    );
  }, [items, recentTop, showPopularOnly, dietFilter, menuInput]);

  const printSlip = (_d: BillDetail) => {
    setShowSlipPreview(true);
  };

  const handleConfirmOrder = async () => {
    if (!detail) return;
    if (tableInput !== (detail.bill.tableNumber ?? '')) {
      await repo.updateBillMeta({
        billId: detail.bill.id,
        tableNumber: tableInput,
        updateTableNumber: true,
      });
    }
    if (notesInput !== (detail.bill.notes ?? '')) {
      await repo.updateBillMeta({
        billId: detail.bill.id,
        notes: notesInput,
        updateNotes: true,
      });
    }
    onRefresh();
    onBack();
    onShowSnack(`Order #${detail.bill.orderNumber} confirmed.`);
  };

  const handleBack = async () => {
    if (
      detail &&
      detail.bill.status === 'open' &&
      detail.totalItemCount === 0 &&
      detail.paidSoFarMinor === 0 &&
      !detail.foodSent
    ) {
      await repo.deleteEmptyOpenBill(detail.bill.id);
      onRefresh();
    }
    onBack();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F3') {
        e.preventDefault();
        menuSearchRef.current?.focus();
        menuSearchRef.current?.select();
      } else if (e.key === 'F9') {
        if (detail && detail.totalItemCount > 0 && detail.bill.status !== 'void') {
          e.preventDefault();
          setShowPayment(true);
        }
      } else if (e.key === 'Escape') {
        if (moreMenuOpen) setMoreMenuOpen(false);
        else if (lineModal) setLineModal(null);
        else if (showSlipPreview) setShowSlipPreview(false);
        else if (showPayment) setShowPayment(false);
        else if (showSplitModal) setShowSplitModal(false);
        else if (showTransferModal) setShowTransferModal(false);
        else if (showDiscountModal) setShowDiscountModal(false);
        else if (showChargeModal) setShowChargeModal(false);
        else if (addNodeParentId !== null) setAddNodeParentId(null);
        else if (renameNodeTarget) setRenameNodeTarget(null);
        else if (showVoidModal) setShowVoidModal(false);
        else if (moveLineTarget) setMoveLineTarget(null);
        else if (moveNodeTarget) setMoveNodeTarget(null);
        else if (deleteNodeTarget) setDeleteNodeTarget(null);
        else if (menuInput) setMenuInput('');
        else void handleBack();
      } else if (e.ctrlKey && e.key.toLowerCase() === 'e') {
        if (billId !== null) {
          e.preventDefault();
          onOpenExport(billId);
        }
      } else if (e.ctrlKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (detail) printSlip(detail);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (billId !== null && !detail) {
    return (
      <div className="app-shell">
        <div className="topbar">
          <button className="icon-btn" onClick={onBack}>
            <BackIcon />
          </button>
          <div className="topbar-title">Order</div>
        </div>
        <div className="empty-state">Order not found.</div>
      </div>
    );
  }

  const channel: OrderChannel = detail ? detail.bill.channel : draftChannel;
  const serviceType: TableOrTakeaway =
    channel === 'dine_in' ? 'table' : 'takeaway';

  const saveTableNum = async (val: string) => {
    if (!detail) return;
    await repo.updateBillMeta({
      billId: detail.bill.id,
      tableNumber: val,
      updateTableNumber: true,
    });
    onRefresh();
    const clean = val.trim().toLowerCase();
    if (clean && lastWarnedTable.current !== clean) {
      if (repo.hasOtherOpenTableOrder(detail.bill.id, clean)) {
        lastWarnedTable.current = clean;
        onShowSnack(`Table ${val.trim()} already has an open order.`);
      }
    }
  };

  const saveOrderNotes = async (val: string) => {
    if (!detail) return;
    await repo.updateBillMeta({
      billId: detail.bill.id,
      notes: val,
      updateNotes: true,
    });
    onRefresh();
  };

  const saveCustomerMeta = async (name: string, phone: string) => {
    if (!detail) return;
    await repo.updateBillMeta({
      billId: detail.bill.id,
      customerName: name,
      updateCustomerName: true,
      customerPhone: phone,
      updateCustomerPhone: true,
    });
    onRefresh();
  };

  const flagReopenIfPaid = () => {
    if (detail && detail.bill.status === 'paid') {
      onMarkReconfirm(detail.bill.id);
    }
  };

  const addDish = async (
    itemId: number,
    qty: number,
    selectedExtras: ExtraSelectionInput[],
    notes?: string
  ) => {
    if (!detail) {
      const newBillId = await repo.createBillWithLine({
        tableOrTakeaway: serviceType,
        channel,
        tableNumber: tableInput,
        customerName: customerNameInput,
        customerPhone: customerPhoneInput,
        notes: notesInput,
        itemId,
        qty,
        extras: selectedExtras,
        lineNotes: notes,
      });
      onBillCreated(newBillId);
      onRefresh();
      return;
    }
    flagReopenIfPaid();
    await repo.addLine({
      billId: detail.bill.id,
      nodeId: effectiveNodeId,
      itemId,
      qty,
      extras: selectedExtras,
      notes,
    });
    onRefresh();
  };

  const quickAddItem = async (item: MenuItem, qty = 1) => {
    if (!item.isAvailable) {
      onShowSnack(`${item.name} is marked Sold Out (86).`);
      return;
    }
    const allowed = extras.filter(
      (e) => item.allowedExtraIds.includes(e.id) && e.isActive
    );
    if (allowed.length > 0 && qty === 1 && !detail) {
      setLineModal({ item });
      return;
    }
    if (allowed.length > 0 && qty === 1 && activeNodeItemQty.get(item.id) === undefined) {
      setLineModal({ item });
      return;
    }
    try {
      if (detail) {
        flagReopenIfPaid();
        await repo.quickAdjustItemInNode({
          billId: detail.bill.id,
          nodeId: effectiveNodeId,
          itemId: item.id,
          delta: qty,
        });
        onRefresh();
      } else {
        await addDish(item.id, qty, []);
      }
    } catch (e) {
      onShowSnack(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSearchEnter = async () => {
    if (displayedMenu.length === 0) return;
    const sc = parseShortcodeEntry(menuInput);
    const exactCodeItem = sc
      ? items.find(
          (i) => i.shortcode && i.shortcode.toLowerCase() === sc.code
        )
      : undefined;
    const target = exactCodeItem ?? displayedMenu[0];
    const qty = sc ? sc.qty : 1;
    await quickAddItem(target, qty);
    setMenuInput('');
  };

  const changeLineQty = async (line: OrderLine, delta: number) => {
    if (!detail) return;
    const nextQty = line.qty + delta;
    if (nextQty <= 0) {
      await removeLineDirect(line);
      return;
    }
    flagReopenIfPaid();
    await repo.updateLine({
      billId: detail.bill.id,
      lineId: line.id,
      qty: nextQty,
      extras: line.extras.map((e) => ({ extraId: e.extraId, qty: e.qty })),
      notes: line.notes,
      discountMinor: line.discountMinor,
    });
    onRefresh();
  };

  const removeLineDirect = async (line: OrderLine) => {
    if (!detail) return;
    flagReopenIfPaid();
    const undo = await repo.deleteLine(detail.bill.id, line.id);
    onRecordUndo(undo);
    onRefresh();
    onShowSnack(`Removed ${line.itemName}.`, true);
  };

  const openAddNodeModal = (parentId: number) => {
    if (!detail) return;
    const parent = detail.nodesById.get(parentId);
    if (!parent) return;
    if (parent.depth >= 5) {
      onShowSnack('Maximum node depth of 5 reached.');
      return;
    }
    if (parent.depth >= 3 && !warnedDepth3.current) {
      warnedDepth3.current = true;
      onShowSnack('Nesting beyond 3 levels reduces readability.');
    }
    setAddNodeParentId(parentId);
  };

  const isAmberBadge = Boolean(
    detail && (detail.needsPaymentReconfirm || reconfirmIds.has(detail.bill.id))
  );

  const badgeText = (() => {
    if (!detail) return 'Add dish to start order';
    if (isAmberBadge) {
      if (detail.remainingMinor === 0) return 'Payment needs re-confirm';
      const sign = detail.remainingMinor > 0 ? '+' : '';
      return `Payment mismatch (${sign}${formatCurrency(detail.remainingMinor, settings.currencySymbol)})`;
    }
    if (detail.bill.status === 'paid') {
      if (detail.payments.length === 0) return 'Paid';
      return [...new Set(detail.payments.map((p) => p.method))]
        .map((m) => m.charAt(0).toUpperCase() + m.slice(1))
        .join(' + ');
    }
    if (detail.paidSoFarMinor > 0) {
      return `Paid ${formatCurrency(detail.paidSoFarMinor, settings.currencySymbol)} · Due ${formatCurrency(detail.remainingMinor, settings.currencySymbol)}`;
    }
    return 'Unpaid';
  })();

  const renderLineRow = (line: OrderLine, indentPx: number) => {
    const unsentQty = Math.max(0, line.qty - line.sentQty);
    return (
      <div
        key={line.id}
        style={{
          padding: `9px 12px 9px ${12 + indentPx}px`,
          borderBottom: '1px solid var(--divider)',
          background: 'var(--surface)',
        }}
      >
        <div className="tile-row" style={{ alignItems: 'center', gap: 8 }}>
          <div className="stepper-group">
            <button
              type="button"
              className="stepper-btn"
              aria-label="Decrease quantity"
              onClick={() => changeLineQty(line, -1)}
            >
              -
            </button>
            <span className="stepper-val tabular">{line.qty}</span>
            <button
              type="button"
              className="stepper-btn"
              aria-label="Increase quantity"
              onClick={() => changeLineQty(line, 1)}
            >
              +
            </button>
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.25 }}>
              {line.itemName}
              {unsentQty > 0 && detail && detail.foodSent && (
                <span
                  className="pill pill-warn"
                  style={{ marginLeft: 6, padding: '0 5px', fontSize: 10 }}
                >
                  +{unsentQty} new
                </span>
              )}
            </div>
            <div
              className="tabular"
              style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}
            >
              {formatCurrency(line.unitPriceMinor, settings.currencySymbol)}
              {line.discountMinor > 0
                ? ` · -${formatCurrency(line.discountMinor, settings.currencySymbol)} disc`
                : ''}
            </div>
          </div>

          <strong className="tabular" style={{ fontSize: 14, whiteSpace: 'nowrap' }}>
            {formatCurrency(line.lineTotalMinor, settings.currencySymbol)}
          </strong>

          <button
            type="button"
            className="btn btn-xs"
            style={{ padding: '2px 5px', borderColor: 'transparent', background: 'transparent' }}
            title="Edit extras / note"
            aria-label={`Edit ${line.itemName}`}
            onClick={() => setLineModal({ existing: line })}
          >
            <EditIcon size={13} />
          </button>

          <button
            type="button"
            className="btn btn-xs btn-ghost-danger"
            aria-label={`Remove ${line.itemName}`}
            title="Remove item"
            onClick={() => removeLineDirect(line)}
          >
            <CloseIcon size={12} />
          </button>
        </div>

        {(line.extras.length > 0 || line.notes) && (
          <div style={{ marginTop: 4, paddingLeft: 4 }}>
            {line.extras.map((ex) => (
              <div
                key={ex.id}
                className="tabular"
                style={{ fontSize: 12, color: 'var(--ink-muted)' }}
              >
                + {ex.extraName}
                {ex.qty > 1 ? ` x${ex.qty}` : ''} (
                {formatCurrency(ex.priceMinor, settings.currencySymbol)})
              </div>
            ))}
            {line.notes && (
              <div
                style={{
                  fontSize: 12,
                  fontStyle: 'italic',
                  color: 'var(--warn-amber)',
                }}
              >
                Note: {line.notes}
              </div>
            )}
          </div>
        )}

        {detail && detail.flatNodes.length > 1 && (
          <div style={{ marginTop: 4 }}>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setMoveLineTarget(line)}
            >
              Move to round
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderMenuTile = (item: MenuItem) => {
    const inQty = activeNodeItemQty.get(item.id) ?? 0;
    const hasExtras = item.allowedExtraIds.length > 0;
    return (
      <div
        key={item.id}
        className={`menu-tile ${inQty > 0 ? 'menu-tile-active' : ''} ${!item.isAvailable ? 'menu-tile-disabled' : ''}`}
        onClick={() => void quickAddItem(item)}
      >
        <div className="tile-row" style={{ alignItems: 'flex-start' }}>
          <div className="menu-tile-name">
            {item.dietType !== 'none' && (
              <span
                className={`diet-dot diet-${item.dietType}`}
                style={{ marginRight: 6, verticalAlign: 'middle' }}
              />
            )}
            {item.name}
          </div>
          {item.shortcode && (
            <span className="shortcode-badge tabular">#{item.shortcode}</span>
          )}
        </div>

        <div className="tile-row">
          <span
            className="tabular"
            style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}
          >
            {formatCurrency(item.priceMinor, settings.currencySymbol)}
          </span>

          {!item.isAvailable ? (
            <span className="pill pill-void" style={{ fontSize: 10 }}>
              Sold Out
            </span>
          ) : inQty > 0 && detail && !hasExtras ? (
            <div
              className="stepper-group"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="stepper-btn"
                onClick={() => void quickAddItem(item, -1)}
              >
                -
              </button>
              <span className="stepper-val tabular">{inQty}</span>
              <button
                type="button"
                className="stepper-btn"
                onClick={() => void quickAddItem(item, 1)}
              >
                +
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="menu-tile-cust"
              title={hasExtras ? 'Extras / Note' : 'Qty / Note'}
              onClick={(e) => {
                e.stopPropagation();
                setLineModal({ item });
              }}
            >
              <EditIcon size={13} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderTree = (node: ComputedNode): React.ReactNode => {
    const selected = node.node.id === effectiveNodeId;
    const collapsed = collapsedNodes.has(node.node.id);
    const indent = (node.depth - 1) * 12;
    const isRoot = node.node.parentNodeId === null;
    const menuOpen = nodeMenuOpenId === node.node.id;

    return (
      <div key={node.node.id}>
        <div
          style={{
            padding: `7px 10px 7px ${8 + indent}px`,
            background: selected ? 'var(--surface-selected)' : 'var(--bg)',
            borderLeft: selected
              ? '3px solid var(--primary)'
              : '3px solid transparent',
            borderBottom: '1px solid var(--divider)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            position: 'relative',
          }}
          onClick={() => setSelectedNodeId(node.node.id)}
        >
          <span
            onClick={(e) => {
              e.stopPropagation();
              const next = new Set(collapsedNodes);
              if (collapsed) next.delete(node.node.id);
              else next.add(node.node.id);
              setCollapsedNodes(next);
            }}
          >
            {collapsed ? <ChevronRightIcon size={15} /> : <ChevronDownIcon size={15} />}
          </span>
          <span style={{ fontWeight: selected ? 700 : 600, fontSize: 13 }}>
            {node.node.label}
          </span>
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            ({node.subtreeLineCount})
          </span>
          {node.hasUnsentChanges && <span className="unsent-dot" />}
          <span
            className="tabular"
            style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700 }}
          >
            {formatCurrency(node.subtreeSubtotalMinor, settings.currencySymbol)}
          </span>
          <button
            type="button"
            className="btn btn-xs"
            onClick={(e) => {
              e.stopPropagation();
              openAddNodeModal(node.node.id);
            }}
            title="Add child round"
          >
            +
          </button>
          {!isRoot && (
            <div
              style={{ position: 'relative' }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="btn btn-xs"
                onClick={() =>
                  setNodeMenuOpenId(menuOpen ? null : node.node.id)
                }
              >
                <MoreIcon size={13} />
              </button>
              {menuOpen && (
                <div className="dropdown-panel" style={{ minWidth: 150 }}>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setNodeMenuOpenId(null);
                      setRenameNodeTarget(node);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={async () => {
                      setNodeMenuOpenId(null);
                      if (!detail) return;
                      await repo.reorderNode(detail.bill.id, node.node.id, -1);
                      onRefresh();
                    }}
                  >
                    Move Up
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={async () => {
                      setNodeMenuOpenId(null);
                      if (!detail) return;
                      await repo.reorderNode(detail.bill.id, node.node.id, 1);
                      onRefresh();
                    }}
                  >
                    Move Down
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      setNodeMenuOpenId(null);
                      setMoveNodeTarget(node);
                    }}
                  >
                    Move Under...
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={async () => {
                      setNodeMenuOpenId(null);
                      if (!detail) return;
                      await repo.mergeNodeIntoParent(detail.bill.id, node.node.id);
                      setSelectedNodeId(node.node.parentNodeId);
                      onRefresh();
                    }}
                  >
                    Merge into Parent
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    style={{ color: 'var(--status-void)' }}
                    onClick={async () => {
                      setNodeMenuOpenId(null);
                      if (!detail) return;
                      if (node.children.length === 0 && node.lines.length === 0) {
                        const undo = await repo.deleteNode(
                          detail.bill.id,
                          node.node.id,
                          true
                        );
                        onRecordUndo(undo);
                        setSelectedNodeId(detail.rootNode.node.id);
                        onRefresh();
                        onShowSnack('Round deleted.', true);
                      } else {
                        setDeleteNodeTarget(node);
                      }
                    }}
                  >
                    Delete Round
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {!collapsed && (
          <>
            {node.lines.map((l) => renderLineRow(l, indent + 10))}
            {node.children.map((c) => renderTree(c))}
          </>
        )}
      </div>
    );
  };

  const isSingleNode = detail ? detail.isSingleNode : true;

  return (
    <div className="app-shell">
      <div className="topbar">
        <button
          className="btn btn-sm"
          type="button"
          onClick={() => void handleBack()}
        >
          <BackIcon size={15} /> Orders
        </button>
        <div
          className="topbar-title tabular"
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span title="Customer slip number">
            {detail
              ? `Order #${encodeSlipOrderCode(detail.bill.orderNumber)}`
              : 'New Order'}
          </span>
          {detail && (
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
              title="Actual order number"
            >
              (#{detail.bill.orderNumber})
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {!detail ? (
            <span className="pill pill-open">Draft</span>
          ) : detail.bill.status === 'void' ? (
            <span className="pill pill-void">Void</span>
          ) : detail.isCompleted ? (
            <span className="pill pill-paid">Completed</span>
          ) : (
            <>
              <span
                className={`pill ${detail.foodSent ? 'pill-sent' : 'pill-open'}`}
              >
                {detail.foodSent ? 'Sent' : 'Not Sent'}
              </span>
              <span
                className={`pill ${detail.bill.status === 'paid' ? 'pill-paid' : 'pill-open'}`}
              >
                {detail.bill.status === 'paid' ? 'Paid' : 'Unpaid'}
              </span>
            </>
          )}
        </div>

        {detail && (
          <div className="dropdown-menu" ref={moreMenuRef}>
            <button
              className="btn btn-sm"
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
            >
              Actions ▾
            </button>
            {moreMenuOpen && (
              <div className="dropdown-panel">
                <button
                  type="button"
                  className="dropdown-item"
                  disabled={detail.totalItemCount < 2 && (detail.flatLines[0]?.qty ?? 0) < 2}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setShowSplitModal(true);
                  }}
                >
                  Split Bill
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setShowTransferModal(true);
                  }}
                >
                  Transfer Table
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setShowGuestMeta((v) => !v);
                  }}
                >
                  {showGuestMeta ? 'Hide Customer Info' : 'Add Customer Info'}
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenExport(detail.bill.id);
                  }}
                >
                  Export Order
                </button>
                {!detail.isSingleNode && (
                  <>
                    <button
                      type="button"
                      className="dropdown-item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setCollapsedNodes(
                          new Set(detail.flatNodes.map((n) => n.node.id))
                        );
                      }}
                    >
                      Collapse All Rounds
                    </button>
                    <button
                      type="button"
                      className="dropdown-item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setCollapsedNodes(new Set());
                      }}
                    >
                      Expand All Rounds
                    </button>
                  </>
                )}
                  <button
                    type="button"
                    className="dropdown-item"
                    style={{ color: 'var(--status-void)' }}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setShowVoidModal(true);
                    }}
                  >
                    Delete Order
                  </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Channel, Table & Notes strip */}
      <div
        style={{
          background: 'var(--surface)',
          borderBottom: '1px solid var(--border)',
          padding: '6px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div className="seg-group seg-group-lg">
            {PRIMARY_ORDER_TYPES.map((t) => {
              const active =
                t.id === 'delivery' ? isDeliveryChannel(channel) : channel === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`seg-btn seg-btn-lg ${active ? 'seg-btn-active' : ''}`}
                  onClick={async () => {
                    const target: OrderChannel =
                      t.id === 'delivery'
                        ? isDeliveryChannel(channel)
                          ? channel
                          : 'delivery'
                        : t.id;
                    if (!detail) {
                      setDraftChannel(target);
                      return;
                    }
                    await repo.updateBillMeta({
                      billId: detail.bill.id,
                      channel: target,
                    });
                    onRefresh();
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {isDeliveryChannel(channel) && (
            <div className="seg-group seg-group-lg">
              {DELIVERY_PARTNERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-btn seg-btn-lg ${channel === p.id ? 'seg-btn-active' : ''}`}
                  onClick={async () => {
                    if (!detail) {
                      setDraftChannel(p.id);
                      return;
                    }
                    await repo.updateBillMeta({
                      billId: detail.bill.id,
                      channel: p.id,
                    });
                    onRefresh();
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}

          {channel === 'dine_in' && settings.tableNumberEnabled && (
            <input
              className="input"
              style={{ width: 98 }}
              placeholder="Table #"
              value={tableInput}
              onChange={(e) => setTableInput(e.target.value)}
              onBlur={() => saveTableNum(tableInput)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveTableNum(tableInput);
              }}
            />
          )}

          <input
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            placeholder="Order note (e.g. spicy, packing)..."
            value={notesInput}
            onChange={(e) => setNotesInput(e.target.value)}
            onBlur={() => saveOrderNotes(notesInput)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveOrderNotes(notesInput);
            }}
          />
        </div>

        {(showGuestMeta ||
          Boolean(detail?.bill.customerName || detail?.bill.customerPhone)) && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 150 }}
              placeholder="Customer name"
              value={customerNameInput}
              onChange={(e) => setCustomerNameInput(e.target.value)}
              onBlur={() =>
                saveCustomerMeta(customerNameInput, customerPhoneInput)
              }
            />
            <input
              className="input tabular"
              style={{ width: 170 }}
              placeholder="Phone #"
              value={customerPhoneInput}
              onChange={(e) => setCustomerPhoneInput(e.target.value)}
              onBlur={() =>
                saveCustomerMeta(customerNameInput, customerPhoneInput)
              }
            />
          </div>
        )}
      </div>

      <div className="detail-split">
        {/* LEFT: FAST MENU GRID */}
        <div className="detail-menu-pane">
          {items.length === 0 ? (
            <div className="empty-state">
              <div>No items in menu yet.</div>
              <button
                className="btn btn-primary"
                style={{ marginTop: 10 }}
                onClick={onOpenMenuManager}
              >
                Open Menu Manager
              </button>
            </div>
          ) : (
            <>
              <div
                style={{
                  padding: '6px 14px',
                  borderBottom: '1px solid var(--divider)',
                  background: 'var(--surface)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    flex: 1,
                    minWidth: 180,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      left: 10,
                      color: 'var(--ink-muted)',
                      display: 'inline-flex',
                      pointerEvents: 'none',
                    }}
                  >
                    <SearchIcon size={15} />
                  </span>
                  <input
                    ref={menuSearchRef}
                    className="input"
                    style={{ width: '100%', paddingLeft: 32, paddingRight: 30 }}
                    placeholder={
                      isSingleNode
                        ? 'Search dish, section (combo), or #code (2*101) — F3'
                        : `Search dish/section to add to ${activeNodeLabel} (F3)`
                    }
                    value={menuInput}
                    onChange={(e) => setMenuInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSearchEnter();
                      }
                    }}
                  />
                  {menuInput && (
                    <button
                      type="button"
                      className="icon-btn"
                      style={{
                        position: 'absolute',
                        right: 4,
                        border: 'none',
                        minHeight: 26,
                        padding: 4,
                      }}
                      onClick={() => setMenuInput('')}
                    >
                      <CloseIcon size={14} />
                    </button>
                  )}
                </div>

                <div className="seg-group">
                  {(
                    [
                      ['all', 'All'],
                      ['veg', 'Veg'],
                      ['non_veg', 'Non-Veg'],
                      ['drink', 'Drink'],
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      className={`seg-btn ${dietFilter === id ? 'seg-btn-active' : ''}`}
                      onClick={() => setDietFilter(id)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                {recentTop.length > 0 && (
                  <button
                    type="button"
                    className={`btn btn-sm ${showPopularOnly ? 'btn-primary' : ''}`}
                    onClick={() => setShowPopularOnly((v) => !v)}
                    title="Toggle frequently ordered dishes"
                  >
                    Popular
                  </button>
                )}
              </div>

              {/* Full-width grouped menu grid */}
              <div className="menu-workspace">
                <div className="menu-grid-scroll">
                  {displayedMenu.length === 0 ? (
                    <div className="empty-state">No matching dishes or sections.</div>
                  ) : !showPopularOnly && !menuInput.trim() ? (
                    categories.map((cat) => {
                      const catItems = displayedMenu.filter(
                        (i) => i.categoryId === cat.id
                      );
                      if (catItems.length === 0) return null;
                      return (
                        <div key={cat.id}>
                          <div className="menu-section-hdr">
                            <span>{cat.name}</span>
                            <span className="tabular">{catItems.length}</span>
                          </div>
                          <div className="menu-grid">
                            {catItems.map(renderMenuTile)}
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <>
                      {menuInput.trim() && (
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--ink-muted)',
                            marginBottom: 8,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span>
                            {displayedMenu.length}{' '}
                            {displayedMenu.length === 1 ? 'dish' : 'dishes'} matched
                          </span>
                          {(() => {
                            const matchedCats = Array.from(
                              new Set(displayedMenu.map((d) => d.categoryName))
                            ).slice(0, 4);
                            return matchedCats.length > 0 ? (
                              <span>· Sections: {matchedCats.join(', ')}</span>
                            ) : null;
                          })()}
                        </div>
                      )}
                      <div className="menu-grid">
                        {displayedMenu.map(renderMenuTile)}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* RIGHT: STICKY TICKET CART & CHECKOUT DOCK */}
        <div className="detail-tree-pane">
          <div className="pane-header">
            <div>
              <span className="pane-label">Ticket</span>
              {detail && !isSingleNode && (
                <span
                  style={{
                    fontSize: 12,
                    color: 'var(--primary)',
                    fontWeight: 700,
                    marginLeft: 8,
                  }}
                >
                  Adding to: {activeNodeLabel}
                </span>
              )}
            </div>
            {detail && (
              <button
                className="btn btn-xs"
                type="button"
                onClick={() => openAddNodeModal(effectiveNodeId)}
              >
                <AddIcon size={13} /> Round
              </button>
            )}
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {!detail ? (
              <div className="empty-state">
                Tap any dish or type its shortcode + Enter to start this order.
              </div>
            ) : detail.totalItemCount === 0 && isSingleNode ? (
              <div className="empty-state">
                No items yet. Tap dishes from the menu to add them.
              </div>
            ) : isSingleNode ? (
              detail.rootNode.lines.map((l) => renderLineRow(l, 0))
            ) : (
              renderTree(detail.rootNode)
            )}
          </div>

          {/* Discount / Charge / Totals Summary */}
          {detail && (
            <div className="ticket-summary-box">
              <div
                style={{
                  display: 'flex',
                  gap: 6,
                  marginBottom: 4,
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={detail.bill.status === 'void'}
                  onClick={() => setShowDiscountModal(true)}
                >
                  {detail.bill.discountMinor > 0 ? 'Edit Discount' : '+ Discount'}
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={detail.bill.status === 'void'}
                  onClick={() => setShowChargeModal(true)}
                >
                  {detail.bill.extraChargeMinor > 0
                    ? `Edit ${detail.bill.extraChargeLabel || 'Charge'}`
                    : '+ Charge / Pack'}
                </button>
              </div>

              {(detail.bill.discountMinor > 0 ||
                detail.bill.extraChargeMinor > 0) && (
                <>
                  <div className="tile-row" style={{ fontSize: 12.5 }}>
                    <span style={{ color: 'var(--ink-muted)' }}>Subtotal</span>
                    <span className="tabular">
                      {formatCurrency(
                        detail.bill.subtotalMinor,
                        settings.currencySymbol
                      )}
                    </span>
                  </div>
                  {detail.bill.discountMinor > 0 && (
                    <div className="tile-row" style={{ fontSize: 12.5 }}>
                      <span style={{ color: 'var(--status-paid)' }}>
                        Discount
                        {detail.bill.discountReason
                          ? ` (${detail.bill.discountReason})`
                          : ''}
                      </span>
                      <span
                        className="tabular"
                        style={{ color: 'var(--status-paid)' }}
                      >
                        -
                        {formatCurrency(
                          detail.bill.discountMinor,
                          settings.currencySymbol
                        )}
                      </span>
                    </div>
                  )}
                  {detail.bill.extraChargeMinor > 0 && (
                    <div className="tile-row" style={{ fontSize: 12.5 }}>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {detail.bill.extraChargeLabel || 'Charge'}
                      </span>
                      <span className="tabular">
                        +
                        {formatCurrency(
                          detail.bill.extraChargeMinor,
                          settings.currencySymbol
                        )}
                      </span>
                    </div>
                  )}
                </>
              )}

              <div className="tile-row" style={{ marginTop: 2 }}>
                <div>
                  <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                    Total ({detail.totalItemCount}{' '}
                    {detail.totalItemCount === 1 ? 'line' : 'lines'})
                  </span>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: isAmberBadge
                        ? 'var(--warn-amber)'
                        : 'var(--ink-muted)',
                      background: isAmberBadge
                        ? 'var(--warn-bg)'
                        : 'transparent',
                      display: 'inline-block',
                      padding: isAmberBadge ? '1px 5px' : 0,
                      marginLeft: 6,
                      borderRadius: 4,
                    }}
                  >
                    {badgeText}
                  </div>
                </div>
                <strong className="tabular" style={{ fontSize: 22 }}>
                  {formatCurrency(
                    detail.bill.totalMinor,
                    settings.currencySymbol
                  )}
                </strong>
              </div>
            </div>
          )}

          {/* Thumb-zone Action Dock */}
          <div className="ticket-dock">
            <div className="ticket-dock-actions">
              <button
                className="btn"
                type="button"
                disabled={!detail}
                onClick={() => detail && printSlip(detail)}
              >
                <PrinterIcon size={15} /> Print Slip
              </button>
              <button
                className="btn"
                type="button"
                disabled={!detail || detail.totalItemCount === 0}
                onClick={() => void handleConfirmOrder()}
              >
                Confirm
              </button>
            </div>
            <button
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              type="button"
              disabled={
                !detail ||
                detail.totalItemCount === 0 ||
                detail.bill.status === 'void'
              }
              onClick={() => setShowPayment(true)}
            >
              {detail?.bill.status === 'paid'
                ? 'Paid ✓ (Manage)'
                : detail
                  ? `Pay ${formatCurrency(detail.remainingMinor > 0 ? detail.remainingMinor : detail.bill.totalMinor, settings.currencySymbol)}`
                  : 'Pay'}
              <kbd className="kbd kbd-light">F9</kbd>
            </button>
          </div>
        </div>
      </div>

      {/* Modals */}
      {detail && addNodeParentId !== null && (
        <TextPromptModal
          title="Add section / round"
          label="Label"
          initialValue={`Round ${(detail.nodesById.get(addNodeParentId)?.children.length ?? 0) + 1}`}
          confirmLabel="Add"
          onConfirm={async (label) => {
            const parentId = addNodeParentId;
            setAddNodeParentId(null);
            try {
              const id = await repo.addChildNode(
                detail.bill.id,
                parentId,
                label
              );
              setSelectedNodeId(id);
              onRefresh();
            } catch (e) {
              onShowSnack(e instanceof Error ? e.message : String(e));
            }
          }}
          onClose={() => setAddNodeParentId(null)}
        />
      )}

      {detail && renameNodeTarget && (
        <TextPromptModal
          title="Rename round"
          label="Label"
          initialValue={renameNodeTarget.node.label}
          confirmLabel="Apply"
          onConfirm={async (label) => {
            const target = renameNodeTarget;
            setRenameNodeTarget(null);
            await repo.renameNode(detail.bill.id, target.node.id, label);
            onRefresh();
          }}
          onClose={() => setRenameNodeTarget(null)}
        />
      )}

      {detail && showVoidModal && (
        <ConfirmModal
          title="Delete order?"
          message="This will permanently delete the order from the database."
          confirmLabel="Delete"
          danger
          onConfirm={async () => {
            setShowVoidModal(false);
            await repo.deleteBill(detail.bill.id);
            onRefresh();
            onBack();
            onShowSnack('Order deleted.');
          }}
          onClose={() => setShowVoidModal(false)}
        />
      )}

      {detail && showDiscountModal && (
        <DiscountModal
          detail={detail}
          currencySymbol={settings.currencySymbol}
          onApply={async (type, val, reason) => {
            flagReopenIfPaid();
            await repo.setBillDiscount({
              billId: detail.bill.id,
              discountType: type,
              discountValue: val,
              reason,
            });
            setShowDiscountModal(false);
            onRefresh();
          }}
          onClose={() => setShowDiscountModal(false)}
        />
      )}

      {detail && showChargeModal && (
        <ExtraChargeModal
          detail={detail}
          currencySymbol={settings.currencySymbol}
          onApply={async (amountMinor, label) => {
            flagReopenIfPaid();
            await repo.setBillExtraCharge({
              billId: detail.bill.id,
              amountMinor,
              label,
            });
            setShowChargeModal(false);
            onRefresh();
          }}
          onClose={() => setShowChargeModal(false)}
        />
      )}

      {detail && showTransferModal && (
        <TextPromptModal
          title="Transfer Table"
          label="Target Table #"
          initialValue={detail.bill.tableNumber ?? ''}
          placeholder="Enter table number or name"
          confirmLabel="Transfer"
          onConfirm={async (tbl) => {
            setShowTransferModal(false);
            await repo.transferBillTable(detail.bill.id, tbl);
            onRefresh();
            onShowSnack(`Transferred to Table ${tbl}.`);
          }}
          onClose={() => setShowTransferModal(false)}
        />
      )}

      {detail && showSplitModal && (
        <SplitBillModal
          repo={repo}
          detail={detail}
          currencySymbol={settings.currencySymbol}
          onSplitCreated={(newId) => {
            setShowSplitModal(false);
            onOpenOrder(newId);
            onShowSnack('Split bill created.');
          }}
          onUpdated={onRefresh}
          onClose={() => setShowSplitModal(false)}
        />
      )}

      {lineModal && (
        <LineEditModal
          item={
            lineModal.item ??
            items.find((i) => i.id === lineModal.existing!.itemId)
          }
          existing={lineModal.existing}
          allExtras={extras}
          currencySymbol={settings.currencySymbol}
          onSubmit={async (qty, selectedExtras, notes) => {
            if (detail && lineModal.existing) {
              flagReopenIfPaid();
              await repo.updateLine({
                billId: detail.bill.id,
                lineId: lineModal.existing.id,
                qty,
                extras: selectedExtras,
                notes,
              });
              setLineModal(null);
              onRefresh();
            } else if (lineModal.item) {
              await addDish(lineModal.item.id, qty, selectedExtras, notes);
              setLineModal(null);
            }
          }}
          onClose={() => setLineModal(null)}
        />
      )}

      {detail && moveLineTarget && (
        <div
          className="modal-backdrop"
          onClick={() => setMoveLineTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, marginBottom: 10 }}>
              Move line to round
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {detail.flatNodes
                .filter((n) => n.node.id !== moveLineTarget.nodeId)
                .map((n) => (
                  <button
                    key={n.node.id}
                    className="btn"
                    onClick={async () => {
                      const l = moveLineTarget;
                      setMoveLineTarget(null);
                      flagReopenIfPaid();
                      await repo.moveLine(detail.bill.id, l.id, n.node.id);
                      onRefresh();
                    }}
                  >
                    {n.nodePath}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {detail && moveNodeTarget && (
        <div
          className="modal-backdrop"
          onClick={() => setMoveNodeTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, marginBottom: 10 }}>
              Move "{moveNodeTarget.node.label}" under
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {detail.flatNodes
                .filter((n) => n.node.id !== moveNodeTarget.node.id)
                .map((n) => (
                  <button
                    key={n.node.id}
                    className="btn"
                    onClick={async () => {
                      const target = moveNodeTarget;
                      setMoveNodeTarget(null);
                      try {
                        await repo.moveNode(
                          detail.bill.id,
                          target.node.id,
                          n.node.id
                        );
                        onRefresh();
                      } catch (e) {
                        onShowSnack(
                          e instanceof Error ? e.message : String(e)
                        );
                      }
                    }}
                  >
                    {n.nodePath}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {detail && deleteNodeTarget && (
        <DeleteNodeModal
          node={deleteNodeTarget}
          onConfirm={async (moveLinesToParent) => {
            const n = deleteNodeTarget;
            setDeleteNodeTarget(null);
            flagReopenIfPaid();
            const undo = await repo.deleteNode(
              detail.bill.id,
              n.node.id,
              moveLinesToParent
            );
            onRecordUndo(undo);
            setSelectedNodeId(detail.rootNode.node.id);
            onRefresh();
            onShowSnack('Round deleted.', true);
          }}
          onClose={() => setDeleteNodeTarget(null)}
        />
      )}

      {detail && showPayment && (
        <PaymentModal
          repo={repo}
          detail={detail}
          currencySymbol={settings.currencySymbol}
          upiVpa={settings.upiVpa}
          restaurantName={settings.restaurantName}
          reconfirmPending={reconfirmIds.has(detail.bill.id)}
          onClearReconfirm={onClearReconfirm}
          onUpdated={onRefresh}
          onPayAndNew={() => onOpenOrder(null)}
          onClose={() => setShowPayment(false)}
        />
      )}

      {detail && showSlipPreview && (
        <SlipPreviewModal
          detail={detail}
          settings={settings}
          onClose={() => setShowSlipPreview(false)}
        />
      )}
    </div>
  );
};

const DiscountModal: React.FC<{
  detail: BillDetail;
  currencySymbol: string;
  onApply: (
    type: DiscountType | null,
    val: number,
    reason: string
  ) => Promise<void>;
  onClose: () => void;
}> = ({ detail, currencySymbol, onApply, onClose }) => {
  const [type, setType] = useState<DiscountType>(
    detail.bill.discountType ?? 'percent'
  );
  const [rawVal, setRawVal] = useState(() => {
    if (!detail.bill.discountType || detail.bill.discountValue <= 0) return '';
    return detail.bill.discountType === 'percent'
      ? String(detail.bill.discountValue / 100)
      : formatPlainMinor(detail.bill.discountValue);
  });
  const [reason, setReason] = useState(detail.bill.discountReason ?? '');

  const submit = async () => {
    const trimmed = rawVal.trim();
    if (!trimmed || Number(trimmed) === 0) {
      await onApply(null, 0, '');
      return;
    }
    const parsed = parseToMinor(trimmed);
    if (parsed === null || parsed < 0) return;
    await onApply(type, parsed, reason);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 10 }}>
          Bill Discount (Subtotal{' '}
          {formatCurrency(detail.bill.subtotalMinor, currencySymbol)})
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <button
            type="button"
            className={`chip ${type === 'percent' ? 'chip-active' : ''}`}
            onClick={() => setType('percent')}
          >
            Percentage (%)
          </button>
          <button
            type="button"
            className={`chip ${type === 'fixed' ? 'chip-active' : ''}`}
            onClick={() => setType('fixed')}
          >
            Flat Amount ({currencySymbol})
          </button>
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
          {[5, 10, 15, 20].map((pct) => (
            <button
              key={pct}
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setType('percent');
                setRawVal(String(pct));
              }}
            >
              {pct}%
            </button>
          ))}
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => {
              setType('percent');
              setRawVal('100');
              if (!reason) setReason('Complimentary');
            }}
          >
            100% Comp
          </button>
        </div>
        <input
          className="input tabular"
          style={{ width: '100%', marginBottom: 8 }}
          placeholder={type === 'percent' ? 'Percent (e.g. 10)' : `Amount (${currencySymbol})`}
          value={rawVal}
          autoFocus
          onChange={(e) => setRawVal(e.target.value)}
        />
        <input
          className="input"
          style={{ width: '100%' }}
          placeholder="Reason (optional, e.g. Regular Guest)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 14,
            gap: 8,
          }}
        >
          <button
            className="btn btn-danger"
            type="button"
            onClick={() => void onApply(null, 0, '')}
          >
            Remove Discount
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => void submit()}
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const ExtraChargeModal: React.FC<{
  detail: BillDetail;
  currencySymbol: string;
  onApply: (amountMinor: number, label: string) => Promise<void>;
  onClose: () => void;
}> = ({ detail, currencySymbol, onApply, onClose }) => {
  const [label, setLabel] = useState(
    detail.bill.extraChargeLabel ?? 'Packaging'
  );
  const [rawAmt, setRawAmt] = useState(
    detail.bill.extraChargeMinor > 0
      ? formatPlainMinor(detail.bill.extraChargeMinor)
      : ''
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 10 }}>
          Packaging / Extra Charge
        </div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          {['Packaging', 'Delivery Fee', 'Service Charge'].map((preset) => (
            <button
              key={preset}
              type="button"
              className={`chip ${label === preset ? 'chip-active' : ''}`}
              onClick={() => setLabel(preset)}
            >
              {preset}
            </button>
          ))}
        </div>
        <input
          className="input"
          style={{ width: '100%', marginBottom: 8 }}
          placeholder="Charge label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <input
          className="input tabular"
          style={{ width: '100%' }}
          placeholder={`Amount (${currencySymbol})`}
          value={rawAmt}
          autoFocus
          onChange={(e) => setRawAmt(e.target.value)}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 14,
            gap: 8,
          }}
        >
          <button
            className="btn btn-danger"
            type="button"
            onClick={() => void onApply(0, '')}
          >
            Remove
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => {
                const parsed = parseToMinor(rawAmt || '0') ?? 0;
                void onApply(parsed, label);
              }}
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const DeleteNodeModal: React.FC<{
  node: ComputedNode;
  onConfirm: (moveLinesToParent: boolean) => void;
  onClose: () => void;
}> = ({ node, onConfirm, onClose }) => {
  const [moveToParent, setMoveToParent] = useState(true);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>
          Delete "{node.node.label}"
        </div>
        <label style={{ display: 'block', marginBottom: 8 }}>
          <input
            type="radio"
            checked={moveToParent}
            onChange={() => setMoveToParent(true)}
          />{' '}
          Move lines to parent
        </label>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <input
            type="radio"
            checked={!moveToParent}
            onChange={() => setMoveToParent(false)}
          />{' '}
          Delete subtree
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={() => onConfirm(moveToParent)}
          >
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
};

const LineEditModal: React.FC<{
  item?: MenuItem;
  existing?: OrderLine;
  allExtras: Extra[];
  currencySymbol: string;
  onSubmit: (
    qty: number,
    extras: ExtraSelectionInput[],
    notes: string
  ) => Promise<void>;
  onClose: () => void;
}> = ({ item, existing, allExtras, currencySymbol, onSubmit, onClose }) => {
  const [qty, setQty] = useState(existing?.qty ?? 1);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [extraQtys, setExtraQtys] = useState<Map<number, number>>(() => {
    const m = new Map<number, number>();
    if (existing) {
      for (const ex of existing.extras) m.set(ex.extraId, ex.qty);
    }
    return m;
  });

  const allowedIds = new Set(
    item?.allowedExtraIds ?? existing?.extras.map((e) => e.extraId) ?? []
  );
  const allowedExtras = allExtras.filter(
    (e) => allowedIds.has(e.id) && (e.isActive || extraQtys.has(e.id))
  );
  const unitPrice = existing?.unitPriceMinor ?? item?.priceMinor ?? 0;
  const title = existing?.itemName ?? item?.name ?? '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="tile-row" style={{ marginBottom: 12 }}>
          <strong>{title}</strong>
          <strong className="tabular">
            {formatCurrency(unitPrice, currencySymbol)}
          </strong>
        </div>

        <div className="tile-row" style={{ marginBottom: 12 }}>
          <span>Quantity</span>
          <div className="stepper-group">
            <button
              className="stepper-btn"
              type="button"
              disabled={qty <= 1}
              onClick={() => setQty((q) => Math.max(1, q - 1))}
            >
              -
            </button>
            <span className="stepper-val tabular">{qty}</span>
            <button
              className="stepper-btn"
              type="button"
              disabled={qty >= 99}
              onClick={() => setQty((q) => Math.min(99, q + 1))}
            >
              +
            </button>
          </div>
        </div>

        {allowedExtras.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              Extras
            </div>
            {allowedExtras.map((ex) => {
              const exQty = extraQtys.get(ex.id) ?? 0;
              return (
                <div
                  key={ex.id}
                  className="tile-row"
                  style={{ padding: '4px 0' }}
                >
                  <label style={{ fontSize: 14 }}>
                    <input
                      type="checkbox"
                      checked={exQty > 0}
                      onChange={(e) => {
                        const next = new Map(extraQtys);
                        if (e.target.checked) next.set(ex.id, 1);
                        else next.delete(ex.id);
                        setExtraQtys(next);
                      }}
                    />{' '}
                    {ex.name} ({formatCurrency(ex.priceMinor, currencySymbol)})
                  </label>
                  {exQty > 0 && (
                    <div className="stepper-group">
                      <button
                        className="stepper-btn"
                        type="button"
                        disabled={exQty <= 1}
                        onClick={() => {
                          const next = new Map(extraQtys);
                          next.set(ex.id, exQty - 1);
                          setExtraQtys(next);
                        }}
                      >
                        -
                      </button>
                      <span className="stepper-val tabular">{exQty}</span>
                      <button
                        className="stepper-btn"
                        type="button"
                        onClick={() => {
                          const next = new Map(extraQtys);
                          next.set(ex.id, exQty + 1);
                          setExtraQtys(next);
                        }}
                      >
                        +
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <input
          className="input"
          style={{ width: '100%' }}
          placeholder="Prep notes (e.g. no onions, extra spicy)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            marginTop: 14,
          }}
        >
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() =>
              onSubmit(
                qty,
                [...extraQtys.entries()].map(([extraId, q]) => ({
                  extraId,
                  qty: q,
                })),
                notes
              )
            }
          >
            {existing ? 'Apply' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
};
