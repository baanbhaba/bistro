import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  capTileOrderNumber,
  formatDisplayDate,
  formatLocalDate,
  formatRelative,
  localRangeToUtcBounds,
} from '../core/currency';
import { saveExportArtifact } from '../core/desktopBridge';
import { buildReportPathSpec } from '../core/filenames';
import { encodeSlipOrderCode } from '../core/orderCode';
import { scoreHomeOrder } from '../core/search';
import { BistroRepository } from '../db/repository';
import { generateExportPdfBytes, generateXlsxBytes } from '../services/exports';
import type {
  AppSettings,
  BillStatus,
  BillSummary,
  OrderChannel,
  UndoAction,
} from '../types';
import {
  AddIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  DeleteIcon,
  PrinterIcon,
  SearchIcon,
} from '../components/Icons';
import {
  DayCloseModal,
  OrdersSummaryModal,
  PaymentModal,
  SlipPreviewModal,
  ConfirmModal,
} from '../components/Modals';

type HomeFilter = 'in_progress' | 'completed' | 'void' | 'closed';
type HomeSort = 'newest' | 'oldest' | 'status';

const FILTERS: Array<{ id: HomeFilter; label: string }> = [
  { id: 'in_progress', label: 'In Progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'closed', label: 'Closed' },
];

const STATUS_RANK: Record<BillStatus, number> = {
  open: 0,
  sent: 1,
  paid: 2,
  void: 3,
};

function channelLabel(ch: OrderChannel, tableNumber: string | null): string {
  switch (ch) {
    case 'dine_in':
      return tableNumber ? `Table ${tableNumber}` : 'Dine-In';
    case 'takeaway':
      return 'Parcel';
    case 'zomato':
      return 'Zomato';
    case 'swiggy':
      return 'Swiggy';
    case 'delivery':
      return 'Delivery';
  }
}

function formatClosedDayHeading(dateKey: string): string {
  const dt = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return dateKey;
  const now = new Date();
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short' }).format(dt);
  const ddmmyyyy = formatDisplayDate(dateKey);
  if (dateKey === formatLocalDate(now)) return `Today · ${ddmmyyyy}`;
  if (dateKey === formatLocalDate(yest)) return `Yesterday · ${ddmmyyyy}`;
  return `${ddmmyyyy} (${weekday})`;
}

export const HomeScreen: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  summaries: BillSummary[];
  reconfirmIds: Set<number>;
  onClearReconfirm: (id: number) => void;
  onRefresh: () => void;
  onOpenOrder: (billId: number | null) => void;
  onNavigate: (
    screen: 'menu_manager' | 'settings' | 'export' | 'reports',
    billId?: number
  ) => void;
  onRecordUndo: (action: UndoAction) => void;
  onShowSnack: (msg: string, withUndo?: boolean) => void;
}> = ({
  repo,
  settings,
  summaries,
  reconfirmIds,
  onClearReconfirm,
  onRefresh,
  onOpenOrder,
  onNavigate,
  onRecordUndo: _onRecordUndo,
  onShowSnack,
}) => {
  const [filter, setFilter] = useState<HomeFilter>('in_progress');
  const [subFilter, setSubFilter] = useState<'all' | 'not_sent' | 'unpaid'>('all');
  const [sort, setSort] = useState<HomeSort>('oldest');
  const [searchInput, setSearchInput] = useState('');
  const [showDayClose, setShowDayClose] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [expandedClosedDays, setExpandedClosedDays] = useState<Set<string>>(
    () => new Set()
  );
  const [payBillId, setPayBillId] = useState<number | null>(null);
  const [voidBillId, setVoidBillId] = useState<number | null>(null);
  const [deleteDayGroup, setDeleteDayGroup] = useState<{
    label: string;
    billIds: number[];
  } | null>(null);
  const [slipBillId, setSlipBillId] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [moreOpen]);

  const filterCounts = useMemo(() => {
    const counts: Record<HomeFilter, number> = {
      in_progress: 0,
      completed: 0,
      void: 0,
      closed: 0,
    };
    const closedDayKeys = new Set<string>();
    for (const s of summaries) {
      const b = s.bill;
      if (b.dayClosedAt) {
        closedDayKeys.add(formatLocalDate(new Date(b.createdAt)));
      } else if (b.status === 'void') {
        counts.void++;
      } else if (s.isCompleted) {
        counts.completed++;
      } else {
        counts.in_progress++;
      }
    }
    counts.closed = closedDayKeys.size;
    return counts;
  }, [summaries]);

  const displayed = useMemo(() => {
    const filtered = summaries.filter((s) => {
      const b = s.bill;
      if (filter === 'closed') return b.dayClosedAt !== null;
      if (b.dayClosedAt !== null) return false;
      if (filter === 'void') return b.status === 'void';
      if (b.status === 'void') return false;
      if (filter === 'completed') return s.isCompleted;
      if (s.isCompleted) return false;
      if (subFilter === 'not_sent') return !s.foodSent || s.hasUnsentChanges;
      if (subFilter === 'unpaid') return b.status !== 'paid';
      return true;
    });

    const compareSort = (a: BillSummary, b: BillSummary) => {
      if (sort === 'newest') {
        const c = b.bill.createdAt.localeCompare(a.bill.createdAt);
        return c !== 0 ? c : b.bill.id - a.bill.id;
      }
      if (sort === 'oldest') {
        const c = a.bill.createdAt.localeCompare(b.bill.createdAt);
        return c !== 0 ? c : a.bill.id - b.bill.id;
      }
      const sr = STATUS_RANK[a.bill.status] - STATUS_RANK[b.bill.status];
      return sr !== 0 ? sr : b.bill.createdAt.localeCompare(a.bill.createdAt);
    };

    const q = searchInput.trim();
    if (!q) {
      return [...filtered].sort(compareSort);
    }

    const scored: Array<{ summary: BillSummary; score: number }> = [];
    for (const s of filtered) {
      const score = scoreHomeOrder({
        query: q,
        orderNumber: String(s.bill.orderNumber),
        slipCode: encodeSlipOrderCode(s.bill.orderNumber),
        tableNumber: s.bill.tableNumber,
        itemNames: s.itemNames,
        notes: s.bill.notes,
        customerName: s.bill.customerName,
        customerPhone: s.bill.customerPhone,
        channel: s.bill.channel,
      });
      if (score !== null) scored.push({ summary: s, score });
    }
    scored.sort((a, b) =>
      b.score !== a.score ? b.score - a.score : compareSort(a.summary, b.summary)
    );
    return scored.map((x) => x.summary);
  }, [summaries, filter, subFilter, sort, searchInput]);

  const closedDayGroups = useMemo(() => {
    if (filter !== 'closed') return [];
    const byDay = new Map<string, BillSummary[]>();
    for (const s of displayed) {
      const key = formatLocalDate(new Date(s.bill.createdAt));
      const arr = byDay.get(key) ?? [];
      arr.push(s);
      byDay.set(key, arr);
    }
    const keys = [...byDay.keys()].sort((a, b) =>
      sort === 'oldest' ? a.localeCompare(b) : b.localeCompare(a)
    );
    return keys.map((dateKey) => {
      const orders = byDay.get(dateKey) ?? [];
      let settledCount = 0;
      let voidCount = 0;
      let dishCount = 0;
      for (const o of orders) {
        if (o.bill.status === 'void') {
          voidCount++;
        } else {
          settledCount++;
          dishCount += o.dishCount;
        }
      }
      return {
        dateKey,
        label: formatClosedDayHeading(dateKey),
        orders,
        settledCount,
        voidCount,
        dishCount,
      };
    });
  }, [filter, displayed, sort]);

  const toggleClosedDay = (dateKey: string) => {
    setExpandedClosedDays((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) next.delete(dateKey);
      else next.add(dateKey);
      return next;
    });
  };

  const handleExportClosedDay = async (
    dateKey: string,
    label: string,
    format: 'pdf' | 'xlsx'
  ) => {
    const [startUtcIso, endUtcExclusiveIso] = localRangeToUtcBounds(
      dateKey,
      dateKey
    );
    const bills = repo
      .fetchDetailsInScope({
        startUtcIso,
        endUtcExclusiveIso,
        includeVoid: true,
      })
      .filter((d) => d.bill.dayClosedAt !== null);

    if (bills.length === 0) {
      onShowSnack(`No closed orders found for ${label}.`);
      return;
    }

    const bytes =
      format === 'pdf'
        ? generateExportPdfBytes(bills, settings, label, true)
        : await generateXlsxBytes(bills, true);
    const spec = buildReportPathSpec({
      kind: 'day_close',
      format,
      startDate: dateKey,
      endDate: dateKey,
    });
    const res = await saveExportArtifact({
      spec,
      bytes,
      mimeType:
        format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    if (!res.canceled) {
      onShowSnack(
        res.savedToDisk
          ? `Saved ${res.displayName}`
          : `Downloaded ${res.displayName}`
      );
    }
  };

  const handleExportNow = async () => {
    const bills = repo.fetchDetailsInScope({ includeVoid: true });
    const bytes = await generateXlsxBytes(bills, true);
    const spec = buildReportPathSpec({ kind: 'full_ledger', format: 'xlsx' });
    const res = await saveExportArtifact({
      spec,
      bytes,
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    if (!res.canceled) {
      onShowSnack(
        res.savedToDisk
          ? `Saved to ${res.displayName}`
          : `Downloaded ${res.displayName}`
      );
    }
  };

  const handleDuplicateLast = async () => {
    const source = summaries.find((s) => s.itemCount > 0);
    if (!source) {
      onShowSnack('No orders with dishes to duplicate.');
      return;
    }
    const newId = await repo.duplicateBill(source.bill.id);
    onRefresh();
    onOpenOrder(newId);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        onOpenOrder(null);
      } else if (e.key === 'F3') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (moreOpen) setMoreOpen(false);
        else if (voidBillId !== null) setVoidBillId(null);
        else if (slipBillId !== null) setSlipBillId(null);
        else if (showSummary) setShowSummary(false);
        else if (showDayClose) setShowDayClose(false);
        else if (searchInput) setSearchInput('');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        onNavigate('export');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        const openOrder = summaries.find(
          (s) =>
            !s.bill.dayClosedAt &&
            s.bill.status !== 'void' &&
            !s.isCompleted
        );
        if (openOrder) setSlipBillId(openOrder.bill.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const paymentShortLabel = (s: BillSummary): string | null => {
    if (s.bill.status === 'paid') {
      if (s.paymentMethods.length === 0) return 'Paid';
      return [...new Set(s.paymentMethods)]
        .map((m) => (m === 'online' ? 'UPI/Card' : m.charAt(0).toUpperCase() + m.slice(1)))
        .join('/');
    }
    if (s.paidMinor > 0) {
      return 'Partial';
    }
    return null;
  };

  const renderTile = (s: BillSummary) => {
    const b = s.bill;
    const loc = channelLabel(b.channel, b.tableNumber);
    const payLabel = paymentShortLabel(s);
    const itemsText =
      s.dishCount === 0
        ? 'Empty'
        : s.dishCount === 1
          ? '1 dish'
          : `${s.dishCount} dishes`;
    const meta = [
      itemsText,
      ...(b.customerName ? [b.customerName] : []),
      ...(payLabel ? [payLabel] : []),
      formatRelative(b.createdAt),
    ].join(' · ');

    const tileClass =
      b.status === 'void'
        ? 'order-tile-void'
        : s.isCompleted
          ? 'order-tile-paid'
          : s.foodSent
            ? 'order-tile-sent'
            : 'order-tile-open';

    return (
      <div
        key={b.id}
        className={`order-tile ${tileClass}`}
        onClick={() => onOpenOrder(b.id)}
      >
        <div className="tile-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              className="tile-order-num tabular"
              title="Customer slip number"
            >
              #{encodeSlipOrderCode(b.orderNumber)}
            </span>
            <span
              className="tabular"
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
              title="Actual order number"
            >
              (#{capTileOrderNumber(b.orderNumber)})
            </span>
            {s.hasUnsentChanges && (
              <span className="unsent-dot" title="Unsent items" />
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {b.status === 'void' ? (
              <span className="pill pill-void">Void</span>
            ) : s.isCompleted ? (
              <span className="pill pill-paid">Completed</span>
            ) : (
              <>
                <span className={`pill ${s.foodSent ? 'pill-sent' : 'pill-warn'}`}>
                  {s.foodSent ? 'Sent' : 'Not Sent'}
                </span>
                <span
                  className={`pill ${b.status === 'paid' ? 'pill-paid' : 'pill-open'}`}
                >
                  {b.status === 'paid' ? 'Paid' : 'Unpaid'}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="tile-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              fontWeight: 700,
              fontSize: 13,
              color: 'var(--ink)',
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              borderRadius: 5,
              padding: '1px 7px',
              flexShrink: 0,
            }}
          >
            {loc}
          </span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {meta}
          </span>
          {b.isReopened && (
            <span
              className="corner-tag"
              style={{
                color: 'var(--warn-amber)',
                borderColor: 'var(--warn-amber)',
                flexShrink: 0,
              }}
            >
              reopened
            </span>
          )}
        </div>

        {s.itemPreview.length > 0 && (
          <div className="tile-items" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {s.itemPreview.slice(0, 6).map((it, idx) => (
              <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {it.qty}× {it.name}
                </span>
                {it.notes && it.notes.length > 0 && (
                  <span style={{ fontSize: 11, color: 'var(--ink-muted)', paddingLeft: 10 }}>
                    ↳ {it.notes.join('; ')}
                  </span>
                )}
              </div>
            ))}
            {s.itemPreview.length > 6 && (
              <span style={{ color: 'var(--ink-muted)', fontSize: 11.5 }}>
                +{s.itemPreview.length - 6} more items
              </span>
            )}
          </div>
        )}
        {(b.customerName || b.customerPhone) && (
          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 2 }}>
            {[b.customerName, b.customerPhone].filter(Boolean).join(' · ')}
          </div>
        )}
        {b.notes && <div className="tile-note">Note: {b.notes}</div>}

        <div
          className="tabular"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '4px 10px',
            marginTop: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--divider)',
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px', color: 'var(--ink-muted)' }}>
            {(b.discountMinor > 0 || b.extraChargeMinor > 0) && (
              <span>Sub: {settings.currencySymbol}{(b.subtotalMinor / 100).toFixed(2)}</span>
            )}
            {b.discountMinor > 0 && (
              <span style={{ color: 'var(--danger, #dc2626)' }}>
                Disc: -{settings.currencySymbol}{(b.discountMinor / 100).toFixed(2)}
              </span>
            )}
            {b.extraChargeMinor > 0 && (
              <span style={{ color: 'var(--primary, #2563eb)' }}>
                {b.extraChargeLabel || 'Chg'}: +{settings.currencySymbol}{(b.extraChargeMinor / 100).toFixed(2)}
              </span>
            )}
          </div>
          <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>
            Total: {settings.currencySymbol}{(b.totalMinor / 100).toFixed(2)}
          </strong>
        </div>

        <div className="tile-actions" onClick={(e) => e.stopPropagation()}>
          {(!s.foodSent || s.hasUnsentChanges) && b.status !== 'void' && (
            <button
              type="button"
              className="btn btn-xs"
              onClick={async () => {
                await repo.markSent(b.id);
                onRefresh();
                onShowSnack(`Marked #${b.orderNumber} sent`);
              }}
            >
              Mark Sent
            </button>
          )}
          <button
            type="button"
            className={`btn btn-xs ${b.status === 'paid' ? '' : 'btn-primary'}`}
            style={{ flex: 1, minWidth: 80 }}
            disabled={s.itemCount === 0 || b.status === 'void'}
            onClick={() => setPayBillId(b.id)}
          >
            {b.status === 'paid' ? 'Paid' : 'Pay'}
          </button>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => setSlipBillId(b.id)}
            title="Print Slip"
          >
            <PrinterIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost-danger"
            onClick={() => setVoidBillId(b.id)}
            title="Delete order"
          >
            <DeleteIcon size={13} />
          </button>
        </div>
      </div>
    );
  };

  const payDetail = payBillId !== null ? repo.fetchDetail(payBillId) : null;
  const slipDetail = slipBillId !== null ? repo.fetchDetail(slipBillId) : null;

  return (
    <div className="app-shell">
      <div className="topbar">
        <div className="topbar-title" style={{ flex: '0 0 auto' }}>
          Orders
        </div>

        <div
          style={{
            position: 'relative',
            flex: 1,
            minWidth: 220,
            maxWidth: 440,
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
            <SearchIcon size={16} />
          </span>
          <input
            ref={searchRef}
            className="input"
            style={{ width: '100%', paddingLeft: 32, paddingRight: 30 }}
            placeholder="Search order #, table, guest, item (F3)"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && displayed.length > 0) {
                onOpenOrder(displayed[0].bill.id);
              }
            }}
          />
          {searchInput && (
            <button
              type="button"
              className="icon-btn"
              style={{
                position: 'absolute',
                right: 2,
                border: 'none',
                minHeight: 30,
                padding: 4,
              }}
              onClick={() => setSearchInput('')}
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>

        <button
          className="btn btn-sm"
          type="button"
          onClick={() => setShowDayClose(true)}
        >
          Day Close
        </button>

        <div className="dropdown-menu" ref={moreRef}>
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
          >
            More ▾
          </button>
          {moreOpen && (
            <div className="dropdown-panel">
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  setMoreOpen(false);
                  setShowSummary(true);
                }}
              >
                Quick Shift Summary
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  setMoreOpen(false);
                  void handleExportNow();
                }}
              >
                Export Excel Now
              </button>
              <button
                type="button"
                className="dropdown-item"
                disabled={!summaries.some((s) => s.itemCount > 0)}
                onClick={() => {
                  setMoreOpen(false);
                  void handleDuplicateLast();
                }}
              >
                Duplicate Last Order
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="chip-bar">
        <div style={{ display: 'flex', gap: 6, flex: 1, overflowX: 'auto' }}>
          {FILTERS.map((f) => {
            const cnt = filterCounts[f.id];
            const countText =
              f.id === 'closed'
                ? `${cnt} ${cnt === 1 ? 'day' : 'days'}`
                : String(cnt);
            return (
              <button
                key={f.id}
                type="button"
                className={`chip ${filter === f.id ? 'chip-active' : ''}`}
                onClick={() => {
                  setFilter(f.id);
                  if (f.id !== 'in_progress') setSubFilter('all');
                }}
              >
                {f.label} ({countText})
              </button>
            );
          })}
        </div>
        {filter === 'in_progress' && (
          <div className="seg-group">
            {(
              [
                ['all', 'All'],
                ['not_sent', 'Not Sent'],
                ['unpaid', 'Unpaid'],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                className={`seg-btn ${subFilter === id ? 'seg-btn-active' : ''}`}
                onClick={() => setSubFilter(id)}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}
        <select
          className="select"
          value={sort}
          onChange={(e) => setSort(e.target.value as HomeSort)}
        >
          <option value="newest">Sort: Newest</option>
          <option value="oldest">Sort: Oldest</option>
          <option value="status">Sort: Status</option>
        </select>
      </div>

      <div className="order-grid-wrap">
        {summaries.length === 0 ? (
          <div className="empty-state">
            <div>No orders yet.</div>
            <button
              className="btn btn-primary"
              style={{ marginTop: 12 }}
              onClick={() => onOpenOrder(null)}
            >
              <AddIcon /> Create First Order
            </button>
          </div>
        ) : displayed.length === 0 ? (
          <div className="empty-state">
            {filter === 'in_progress' && !searchInput.trim()
              ? 'No in-progress orders. Orders move to Completed once both Sent and Paid.'
              : filter === 'closed' && !searchInput.trim()
                ? 'No closed days yet. Run Day Close to archive settled days here.'
                : 'No matches.'}
          </div>
        ) : filter === 'closed' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {closedDayGroups.length > 1 && !searchInput.trim() && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                  {closedDayGroups.length} closed days
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() =>
                      setExpandedClosedDays(
                        new Set(closedDayGroups.map((g) => g.dateKey))
                      )
                    }
                  >
                    Expand all
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setExpandedClosedDays(new Set())}
                  >
                    Collapse all
                  </button>
                </div>
              </div>
            )}
            <div className="closed-days-grid">
              {closedDayGroups.map((group) => {
                const isExpanded =
                  Boolean(searchInput.trim()) ||
                  expandedClosedDays.has(group.dateKey);
                return (
                  <div
                    key={group.dateKey}
                    className={`closed-day-card${isExpanded ? ' closed-day-card-expanded' : ''}`}
                  >
                    <div className="closed-day-hdr">
                      <button
                        type="button"
                        className="closed-day-toggle"
                        onClick={() => toggleClosedDay(group.dateKey)}
                      >
                        {isExpanded ? (
                          <ChevronDownIcon size={18} />
                        ) : (
                          <ChevronRightIcon size={18} />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 15,
                              fontWeight: 700,
                              color: 'var(--ink)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {group.label}
                          </div>
                          <div
                            style={{
                              fontSize: 12.5,
                              color: 'var(--ink-muted)',
                              marginTop: 2,
                            }}
                          >
                            {group.settledCount}{' '}
                            {group.settledCount === 1 ? 'order' : 'orders'}
                            {group.voidCount > 0
                              ? ` · ${group.voidCount} void`
                              : ''}
                            {` · ${group.dishCount} ${group.dishCount === 1 ? 'dish' : 'dishes'}`}
                          </div>
                        </div>
                      </button>

                      <div className="closed-day-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          title={`Download ${group.label} PDF`}
                          onClick={() =>
                            void handleExportClosedDay(
                              group.dateKey,
                              group.label,
                              'pdf'
                            )
                          }
                        >
                          PDF
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          title={`Download ${group.label} Excel`}
                          onClick={() =>
                            void handleExportClosedDay(
                              group.dateKey,
                              group.label,
                              'xlsx'
                            )
                          }
                        >
                          Excel
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost-danger"
                          title={`Delete all ${group.label} orders`}
                          onClick={() =>
                            setDeleteDayGroup({
                              label: group.label,
                              billIds: group.orders.map((b) => b.bill.id),
                            })
                          }
                        >
                          <DeleteIcon size={14} />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="closed-orders-list">
                        {group.orders.map((s) => {
                          const b = s.bill;
                          const payLabel = paymentShortLabel(s);
                          const timeStr = new Date(
                            b.createdAt
                          ).toLocaleTimeString(undefined, {
                            hour: 'numeric',
                            minute: '2-digit',
                          });
                          return (
                            <div
                              key={b.id}
                              className="closed-order-row"
                              onClick={() => onOpenOrder(b.id)}
                            >
                              <span
                                className="tabular"
                                style={{
                                  fontWeight: 700,
                                  minWidth: 102,
                                  color: 'var(--ink)',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                #{encodeSlipOrderCode(b.orderNumber)}{' '}
                                <span
                                  style={{
                                    fontWeight: 500,
                                    fontSize: 11.5,
                                    color: 'var(--ink-muted)',
                                  }}
                                >
                                  (#{capTileOrderNumber(b.orderNumber)})
                                </span>
                              </span>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: 'var(--ink-muted)',
                                  minWidth: 74,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {channelLabel(b.channel, b.tableNumber)}
                              </span>
                              <span
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  color: 'var(--ink)',
                                }}
                              >
                                {s.itemPreview.length > 0
                                  ? s.itemPreview
                                      .map((p) => `${p.qty}x ${p.name}`)
                                      .join(', ')
                                  : `${s.itemCount} dishes`}
                                {b.notes ? (
                                  <span style={{ color: 'var(--ink-muted)', fontSize: 11.5, marginLeft: 6 }}>
                                    · {b.notes}
                                  </span>
                                ) : null}
                              </span>
                              {b.discountMinor > 0 && (
                                <span
                                  className="pill"
                                  style={{
                                    fontSize: 10.5,
                                    background: 'rgba(239, 68, 68, 0.12)',
                                    color: 'var(--danger, #dc2626)',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  -{settings.currencySymbol}{(b.discountMinor / 100).toFixed(2)}
                                </span>
                              )}
                              {b.extraChargeMinor > 0 && (
                                <span
                                  className="pill"
                                  style={{
                                    fontSize: 10.5,
                                    background: 'rgba(59, 130, 246, 0.12)',
                                    color: 'var(--primary, #2563eb)',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  +{settings.currencySymbol}{(b.extraChargeMinor / 100).toFixed(2)}
                                </span>
                              )}
                              <span
                                className={`pill ${b.status === 'void' ? 'pill-void' : 'pill-paid'}`}
                                style={{ fontSize: 10.5 }}
                              >
                                {b.status === 'void' ? 'Void' : 'Paid'}
                                {payLabel && payLabel !== 'Paid'
                                  ? ` · ${payLabel}`
                                  : ''}
                              </span>
                              <span
                                className="tabular"
                                style={{
                                  fontSize: 11.5,
                                  color: 'var(--ink-muted)',
                                  minWidth: 56,
                                  textAlign: 'right',
                                }}
                              >
                                {timeStr}
                              </span>
                              <button
                                type="button"
                                className="btn btn-xs"
                                title="Print Slip"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSlipBillId(b.id);
                                }}
                              >
                                <PrinterIcon size={12} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="order-grid">{displayed.map(renderTile)}</div>
        )}
      </div>

      {voidBillId !== null && (
        <ConfirmModal
          title="Delete order?"
          message="This will permanently delete the order from the database."
          confirmLabel="Delete"
          danger
          onConfirm={async () => {
            const id = voidBillId;
            setVoidBillId(null);
            await repo.deleteBill(id);
            onRefresh();
            onShowSnack('Order deleted.');
          }}
          onClose={() => setVoidBillId(null)}
        />
      )}

      {deleteDayGroup !== null && (
        <ConfirmModal
          title={`Delete ${deleteDayGroup.label}?`}
          message={`This will permanently delete all ${deleteDayGroup.billIds.length} orders from ${deleteDayGroup.label} from the database.`}
          confirmLabel="Delete All"
          danger
          onConfirm={async () => {
            const group = deleteDayGroup;
            setDeleteDayGroup(null);
            for (const id of group.billIds) {
              await repo.deleteBill(id);
            }
            onRefresh();
            onShowSnack(`Deleted ${group.billIds.length} orders from ${group.label}.`);
          }}
          onClose={() => setDeleteDayGroup(null)}
        />
      )}

      {payDetail && (
        <PaymentModal
          repo={repo}
          detail={payDetail}
          currencySymbol={settings.currencySymbol}
          upiVpa={settings.upiVpa}
          restaurantName={settings.restaurantName}
          reconfirmPending={reconfirmIds.has(payDetail.bill.id)}
          onClearReconfirm={onClearReconfirm}
          onUpdated={onRefresh}
          onClose={() => setPayBillId(null)}
        />
      )}

      {showDayClose && (
        <DayCloseModal
          repo={repo}
          onUpdated={onRefresh}
          onClose={() => setShowDayClose(false)}
        />
      )}

      {showSummary && (
        <OrdersSummaryModal
          repo={repo}
          summaries={summaries}
          currencySymbol={settings.currencySymbol}
          onOpenOrder={onOpenOrder}
          onClose={() => setShowSummary(false)}
        />
      )}

      {slipDetail && (
        <SlipPreviewModal
          detail={slipDetail}
          settings={settings}
          onClose={() => setSlipBillId(null)}
        />
      )}
    </div>
  );
};
