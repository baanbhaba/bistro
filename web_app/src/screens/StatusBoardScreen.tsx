import React, { useMemo, useState } from 'react';
import { capTileOrderNumber, formatCurrency } from '../core/currency';
import { encodeSlipOrderCode } from '../core/orderCode';
import { scoreHomeOrder } from '../core/search';
import { BistroRepository } from '../db/repository';
import type { AppSettings, BillSummary, OrderChannel } from '../types';
import {
  CloseIcon,
  PrinterIcon,
  SearchIcon,
} from '../components/Icons';
import { PaymentModal, SlipPreviewModal } from '../components/Modals';

type BoardChannelFilter =
  | 'all'
  | 'dine_in'
  | 'takeaway'
  | 'delivery_group'
  | 'delivery'
  | 'zomato'
  | 'swiggy';

const PRIMARY_FILTERS: Array<{
  id: 'all' | 'dine_in' | 'takeaway' | 'delivery_group';
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'dine_in', label: 'Dine-In' },
  { id: 'takeaway', label: 'Parcel' },
  { id: 'delivery_group', label: 'Delivery' },
];

const DELIVERY_SUBFILTERS: Array<{
  id: 'delivery_group' | 'delivery' | 'zomato' | 'swiggy';
  label: string;
}> = [
  { id: 'delivery_group', label: 'All Delivery' },
  { id: 'delivery', label: 'Direct' },
  { id: 'zomato', label: 'Zomato' },
  { id: 'swiggy', label: 'Swiggy' },
];

function isDeliveryChannel(ch: OrderChannel): boolean {
  return ch === 'delivery' || ch === 'zomato' || ch === 'swiggy';
}

function formatOrderLoc(s: BillSummary): string {
  const b = s.bill;
  if (b.channel === 'dine_in') {
    return b.tableNumber ? `Table ${b.tableNumber}` : 'Dine-In';
  }
  if (b.channel === 'takeaway') return 'Parcel';
  return b.channel.charAt(0).toUpperCase() + b.channel.slice(1);
}

export const StatusBoardScreen: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  summaries: BillSummary[];
  reconfirmIds: Set<number>;
  onClearReconfirm: (billId: number) => void;
  onOpenOrder: (billId: number) => void;
  onRefresh: () => void;
  onShowSnack: (msg: string) => void;
}> = ({
  repo,
  settings,
  summaries,
  reconfirmIds,
  onClearReconfirm,
  onOpenOrder,
  onRefresh,
  onShowSnack,
}) => {
  const [channelFilter, setChannelFilter] = useState<BoardChannelFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [showDishTally, setShowDishTally] = useState(true);
  const [payBillId, setPayBillId] = useState<number | null>(null);
  const [slipBillId, setSlipBillId] = useState<number | null>(null);

  const activeOrders = useMemo(() => {
    const q = searchInput.trim();
    return summaries.filter((s) => {
      const b = s.bill;
      if (b.dayClosedAt || b.status === 'void' || s.isCompleted) return false;
      if (channelFilter === 'delivery_group') {
        if (!isDeliveryChannel(b.channel)) return false;
      } else if (channelFilter !== 'all' && b.channel !== channelFilter) {
        return false;
      }
      if (!q) return true;
      return (
        scoreHomeOrder({
          query: q,
          orderNumber: String(b.orderNumber),
          slipCode: encodeSlipOrderCode(b.orderNumber),
          tableNumber: b.tableNumber,
          itemNames: s.itemNames,
          notes: b.notes,
          customerName: b.customerName,
          customerPhone: b.customerPhone,
          channel: b.channel,
        }) !== null
      );
    });
  }, [summaries, channelFilter, searchInput]);

  // Split active orders cleanly into the 3 actionable states
  const { notSentUnpaid, paidNotSent, sentUnpaid } = useMemo(() => {
    const a: BillSummary[] = [];
    const b: BillSummary[] = [];
    const c: BillSummary[] = [];
    for (const s of activeOrders) {
      const needsSend = !s.foodSent || s.hasUnsentChanges;
      const isPaid = s.bill.status === 'paid';
      if (needsSend && !isPaid) a.push(s);
      else if (needsSend && isPaid) b.push(s);
      else c.push(s);
    }
    return { notSentUnpaid: a, paidNotSent: b, sentUnpaid: c };
  }, [activeOrders]);

  // Aggregate dishes from orders that still need to be sent to customers
  const pendingDishTally = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of [...notSentUnpaid, ...paidNotSent]) {
      for (const it of s.itemPreview) {
        counts.set(it.name, (counts.get(it.name) ?? 0) + it.qty);
      }
    }
    return [...counts.entries()].sort((a, b) =>
      b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
    );
  }, [notSentUnpaid, paidNotSent]);

  const payDetail = payBillId !== null ? repo.fetchDetail(payBillId) : null;
  const slipDetail = slipBillId !== null ? repo.fetchDetail(slipBillId) : null;

  const renderCard = (
    s: BillSummary,
    variant: 'warn' | 'paid' | 'sent'
  ) => {
    const b = s.bill;
    const dueMinor = Math.max(0, b.totalMinor - s.paidMinor);
    const needsSend = !s.foodSent || s.hasUnsentChanges;

    return (
      <div
        key={b.id}
        className={`board-card board-card-${variant}`}
        onClick={() => onOpenOrder(b.id)}
      >
        <div className="tile-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <strong
              className="tabular"
              style={{ fontSize: 16 }}
              title="Customer slip number"
            >
              #{encodeSlipOrderCode(b.orderNumber)}
            </strong>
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
            <span
              className="pill pill-open"
              style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', padding: '2px 10px' }}
            >
              {formatOrderLoc(s)}
            </span>
          </div>
          <strong className="tabular" style={{ fontSize: 15 }}>
            {formatCurrency(b.totalMinor, settings.currencySymbol)}
          </strong>
        </div>

        {(b.customerName || b.customerPhone) && (
          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            {[b.customerName, b.customerPhone].filter(Boolean).join(' · ')}
          </div>
        )}

        {s.itemPreview.length > 0 && (
          <div className="tile-items" style={{ fontSize: 12 }}>
            {s.itemPreview
              .slice(0, 4)
              .map((it) => `${it.qty}× ${it.name}`)
              .join(', ')}
            {s.itemPreview.length > 4
              ? ` +${s.itemPreview.length - 4} more`
              : ''}
          </div>
        )}

        {b.notes && <div className="tile-note">Note: {b.notes}</div>}

        <div
          className="tile-actions"
          style={{ paddingTop: 7 }}
          onClick={(e) => e.stopPropagation()}
        >
          {needsSend && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              style={{ flex: 1 }}
              onClick={async () => {
                await repo.markSent(b.id);
                onRefresh();
                onShowSnack(`Order #${b.orderNumber} marked Sent.`);
              }}
            >
              {s.foodSent && s.hasUnsentChanges ? 'Update Sent' : 'Mark Sent'}
            </button>
          )}
          {b.status !== 'paid' && (
            <>
              <button
                type="button"
                className="btn btn-xs"
                disabled={s.itemCount === 0 || dueMinor <= 0}
                onClick={async () => {
                  await repo.addPayments(b.id, [
                    { method: 'cash', amountMinor: dueMinor },
                  ]);
                  onClearReconfirm(b.id);
                  onRefresh();
                  onShowSnack(`#${b.orderNumber} settled in Cash.`);
                }}
              >
                Cash {formatCurrency(dueMinor, settings.currencySymbol)}
              </button>
              <button
                type="button"
                className={`btn btn-xs ${!needsSend ? 'btn-primary' : ''}`}
                disabled={s.itemCount === 0}
                onClick={() => setPayBillId(b.id)}
              >
                Pay
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-xs"
            title="Print Slip"
            onClick={() => setSlipBillId(b.id)}
          >
            <PrinterIcon size={13} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <div className="topbar-title" style={{ flex: '0 0 auto' }}>
          Live Status Board
        </div>

        <div
          style={{
            position: 'relative',
            flex: 1,
            minWidth: 200,
            maxWidth: 380,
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
            className="input"
            style={{ width: '100%', paddingLeft: 32, paddingRight: 30 }}
            placeholder="Filter by #, table, guest, dish..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          {searchInput && (
            <button
              type="button"
              className="icon-btn"
              style={{
                position: 'absolute',
                right: 2,
                border: 'none',
                minHeight: 28,
                padding: 4,
              }}
              onClick={() => setSearchInput('')}
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowDishTally((v) => !v)}
        >
          {showDishTally ? 'Hide Dish Tally' : 'Show Dish Tally'}
        </button>
      </div>

      <div className="chip-bar">
        <div className="seg-group seg-group-lg">
          {PRIMARY_FILTERS.map((ch) => {
            const isDeliveryActive =
              ch.id === 'delivery_group' &&
              (channelFilter === 'delivery_group' ||
                channelFilter === 'delivery' ||
                channelFilter === 'zomato' ||
                channelFilter === 'swiggy');
            const active =
              ch.id === 'delivery_group'
                ? isDeliveryActive
                : channelFilter === ch.id;
            return (
              <button
                key={ch.id}
                type="button"
                className={`seg-btn seg-btn-lg ${active ? 'seg-btn-active' : ''}`}
                onClick={() => setChannelFilter(ch.id)}
              >
                {ch.label}
              </button>
            );
          })}
        </div>
        {(channelFilter === 'delivery_group' ||
          channelFilter === 'delivery' ||
          channelFilter === 'zomato' ||
          channelFilter === 'swiggy') && (
          <div className="seg-group seg-group-lg">
            {DELIVERY_SUBFILTERS.map((sub) => (
              <button
                key={sub.id}
                type="button"
                className={`seg-btn seg-btn-lg ${channelFilter === sub.id ? 'seg-btn-active' : ''}`}
                onClick={() => setChannelFilter(sub.id)}
              >
                {sub.label}
              </button>
            ))}
          </div>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 12.5, color: 'var(--ink-muted)' }}>
          {activeOrders.length} active orders
        </span>
      </div>

      {showDishTally && pendingDishTally.length > 0 && (
        <div className="dish-tally-bar">
          <span className="dish-tally-label">To Send Out:</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {pendingDishTally.slice(0, 14).map(([name, qty]) => (
              <span key={name} className="pill pill-warn tabular">
                {qty}× {name}
              </span>
            ))}
            {pendingDishTally.length > 14 && (
              <span className="pill pill-open">
                +{pendingDishTally.length - 14} more
              </span>
            )}
          </div>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: 14 }}>
        <div className="status-board-grid">
          <div className="board-col">
            <div className="board-col-hdr">
              <span>Not Sent · Unpaid</span>
              <span className="pill pill-warn tabular">
                {notSentUnpaid.length}
              </span>
            </div>
            <div className="board-col-body">
              {notSentUnpaid.length === 0 ? (
                <div className="empty-state" style={{ padding: 20 }}>
                  None awaiting delivery &amp; payment.
                </div>
              ) : (
                notSentUnpaid.map((s) => renderCard(s, 'warn'))
              )}
            </div>
          </div>

          <div className="board-col">
            <div className="board-col-hdr">
              <span>Paid · Not Sent Yet</span>
              <span className="pill pill-paid tabular">
                {paidNotSent.length}
              </span>
            </div>
            <div className="board-col-body">
              {paidNotSent.length === 0 ? (
                <div className="empty-state" style={{ padding: 20 }}>
                  No prepaid orders waiting to go out.
                </div>
              ) : (
                paidNotSent.map((s) => renderCard(s, 'paid'))
              )}
            </div>
          </div>

          <div className="board-col">
            <div className="board-col-hdr">
              <span>Sent · Awaiting Payment</span>
              <span className="pill pill-sent tabular">
                {sentUnpaid.length}
              </span>
            </div>
            <div className="board-col-body">
              {sentUnpaid.length === 0 ? (
                <div className="empty-state" style={{ padding: 20 }}>
                  Everyone served has paid.
                </div>
              ) : (
                sentUnpaid.map((s) => renderCard(s, 'sent'))
              )}
            </div>
          </div>
        </div>
      </div>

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
