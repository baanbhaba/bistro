import React, { useMemo, useState } from 'react';
import {
  formatCurrency,
  formatLocalDate,
  localRangeToUtcBounds,
} from '../core/currency';
import { BistroRepository } from '../db/repository';
import type { AppSettings, OrderChannel, PaymentMethod } from '../types';

type ReportPreset = 'today' | '7d' | '30d' | 'all' | 'custom';

export const ReportsScreen: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  onOpenOrder: (billId: number) => void;
  onOpenExport: () => void;
}> = ({ repo, settings, onOpenOrder, onOpenExport }) => {
  const today = formatLocalDate(new Date());
  const [preset, setPreset] = useState<ReportPreset>('today');
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const sym = settings.currencySymbol;

  const report = useMemo(() => {
    if (preset === 'all') return repo.getSalesReport();
    let f = fromDate;
    let t = toDate;
    const now = new Date();
    if (preset === 'today') {
      f = today;
      t = today;
    } else if (preset === '7d') {
      const d = new Date(now);
      d.setDate(now.getDate() - 6);
      f = formatLocalDate(d);
      t = today;
    } else if (preset === '30d') {
      const d = new Date(now);
      d.setDate(now.getDate() - 29);
      f = formatLocalDate(d);
      t = today;
    }
    const [startUtcIso, endUtcExclusiveIso] = localRangeToUtcBounds(f, t);
    return repo.getSalesReport({ startUtcIso, endUtcExclusiveIso });
  }, [repo, preset, fromDate, toDate, today]);

  const paymentMethods: PaymentMethod[] = [
    'cash',
    'online',
    'zomato',
    'swiggy',
    'other',
  ];
  const channels: OrderChannel[] = [
    'dine_in',
    'takeaway',
    'zomato',
    'swiggy',
    'delivery',
  ];
  const maxItemRev = Math.max(
    1,
    ...report.topItems.map((i) => i.revenueMinor)
  );

  return (
    <div className="app-shell">
      <div className="topbar">
        <div className="topbar-title">Sales Reports &amp; Analytics</div>
        <button type="button" className="btn btn-sm" onClick={onOpenExport}>
          Export Ledger
        </button>
      </div>

      <div className="chip-bar">
        {(
          [
            ['today', 'Today'],
            ['7d', 'Last 7 Days'],
            ['30d', 'Last 30 Days'],
            ['all', 'All Time'],
            ['custom', 'Custom Range'],
          ] as const
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            className={`chip ${preset === id ? 'chip-active' : ''}`}
            onClick={() => setPreset(id)}
          >
            {lbl}
          </button>
        ))}

        {preset === 'custom' && (
          <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
            <input
              type="date"
              className="input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <input
              type="date"
              className="input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
        <div
          className="kpi-strip"
          style={{ padding: 0, marginBottom: 14 }}
        >
          <div className="kpi-card">
            <div className="kpi-label">Net Sales</div>
            <div className="kpi-value tabular">
              {formatCurrency(report.netSalesMinor, sym)}
            </div>
            <div className="kpi-sub">
              Gross {formatCurrency(report.grossSalesMinor, sym)} · Disc -
              {formatCurrency(report.discountMinor, sym)}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Orders &amp; Dishes</div>
            <div className="kpi-value tabular">
              {report.settledCount} orders
            </div>
            <div className="kpi-sub">
              {report.dishesSold} dishes sold
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Collected / Avg Ticket</div>
            <div className="kpi-value tabular">
              {formatCurrency(report.collectedMinor, sym)}
            </div>
            <div className="kpi-sub">
              Avg {formatCurrency(report.avgOrderMinor, sym)} / order
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Active Unpaid &amp; Refunds</div>
            <div className="kpi-value tabular">
              {formatCurrency(report.unpaidMinor, sym)}
            </div>
            <div className="kpi-sub">
              {report.unpaidCount} unpaid orders · Refunds{' '}
              {formatCurrency(report.refundedMinor, sym)}
            </div>
          </div>
        </div>

        <div className="report-grid">
          {/* Payment Breakdown */}
          <div className="report-card">
            <div className="report-card-header">
              <span>Payment Mode Breakdown</span>
              <span className="tabular">
                {formatCurrency(report.collectedMinor, sym)}
              </span>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {paymentMethods.map((m) => {
                const amt = report.byPaymentMethod[m];
                const pct =
                  report.collectedMinor > 0
                    ? Math.round((amt / report.collectedMinor) * 100)
                    : 0;
                return (
                  <div key={m}>
                    <div className="tile-row" style={{ fontSize: 13 }}>
                      <span style={{ fontWeight: 600 }}>
                        {m === 'online'
                          ? 'UPI / Card'
                          : m.charAt(0).toUpperCase() + m.slice(1)}
                      </span>
                      <span className="tabular">
                        <strong>{formatCurrency(amt, sym)}</strong> ({pct}%)
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Channel Breakdown */}
          <div className="report-card">
            <div className="report-card-header">
              <span>Order Channels</span>
              <span className="tabular">{report.settledCount} orders</span>
            </div>
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {channels.map((ch) => {
                const data = report.byChannel[ch];
                const pct =
                  report.netSalesMinor > 0
                    ? Math.round((data.netMinor / report.netSalesMinor) * 100)
                    : 0;
                return (
                  <div key={ch}>
                    <div className="tile-row" style={{ fontSize: 13 }}>
                      <span style={{ fontWeight: 600 }}>
                        {ch === 'dine_in'
                          ? 'Dine-In'
                          : ch === 'takeaway'
                            ? 'Parcel'
                            : ch.charAt(0).toUpperCase() + ch.slice(1)}{' '}
                        ({data.count})
                      </span>
                      <span className="tabular">
                        <strong>{formatCurrency(data.netMinor, sym)}</strong> (
                        {pct}%)
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Top Selling Items */}
          <div className="report-card">
            <div className="report-card-header">
              <span>Top Selling Dishes</span>
              <span>{report.topItems.length}</span>
            </div>
            <div style={{ padding: 14, maxHeight: 340, overflowY: 'auto' }}>
              {report.topItems.length === 0 ? (
                <div className="empty-state">No dishes sold in range.</div>
              ) : (
                report.topItems.map((it) => {
                  const pct = Math.round((it.revenueMinor / maxItemRev) * 100);
                  return (
                    <div key={it.itemId} style={{ marginBottom: 10 }}>
                      <div className="tile-row" style={{ fontSize: 13 }}>
                        <span style={{ fontWeight: 600 }}>
                          {it.itemName}{' '}
                          <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>
                            (×{it.qty})
                          </span>
                        </span>
                        <strong className="tabular">
                          {formatCurrency(it.revenueMinor, sym)}
                        </strong>
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Category Breakdown + Audit Log */}
          <div className="report-card">
            <div className="report-card-header">
              <span>Category Sales &amp; Audit Log</span>
            </div>
            <div style={{ padding: 14, maxHeight: 340, overflowY: 'auto' }}>
              {report.byCategory.map((cat) => (
                <div
                  key={cat.categoryName}
                  className="tile-row"
                  style={{
                    fontSize: 13,
                    padding: '5px 0',
                    borderBottom: '1px solid var(--divider)',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>
                    {cat.categoryName} ({cat.qty})
                  </span>
                  <strong className="tabular">
                    {formatCurrency(cat.revenueMinor, sym)}
                  </strong>
                </div>
              ))}

              {report.auditLogs.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      color: 'var(--ink-muted)',
                      marginBottom: 6,
                    }}
                  >
                    Recent Audit Events
                  </div>
                  {report.auditLogs.slice(0, 15).map((log) => (
                    <div
                      key={log.id}
                      style={{
                        fontSize: 12,
                        padding: '5px 0',
                        borderBottom: '1px solid var(--divider)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span>{log.details}</span>
                      {log.billId && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => onOpenOrder(log.billId!)}
                        >
                          #{log.orderNumber ?? log.billId}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
