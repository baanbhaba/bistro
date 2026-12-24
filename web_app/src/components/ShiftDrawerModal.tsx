import React, { useState } from 'react';
import {
  formatCurrency,
  formatLocalDateTime,
  formatPlainMinor,
  parseToMinor,
} from '../core/currency';
import { getDesktopApi } from '../core/desktopBridge';
import { BistroRepository } from '../db/repository';
import { buildZReportHtml, printHtmlViaIframe } from '../services/exports';
import type { AppSettings, CashMovementKind, ShiftSummary } from '../types';

const DENOMINATIONS = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100];

export const ShiftDrawerModal: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  onUpdated: () => void;
  onClose: () => void;
}> = ({ repo, settings, onUpdated, onClose }) => {
  const openSummary = repo.getOpenShiftSummary();
  const closedShifts = repo.listClosedShifts(5);
  const sym = settings.currencySymbol;

  const [openingFloat, setOpeningFloat] = useState('0');
  const [movKind, setMovKind] = useState<CashMovementKind>('out');
  const [movAmt, setMovAmt] = useState('');
  const [movReason, setMovReason] = useState('');
  const [closingMode, setClosingMode] = useState(false);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [looseCash, setLooseCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [lastClosed, setLastClosed] = useState<ShiftSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const printZReport = async (sum: ShiftSummary) => {
    const html = buildZReportHtml(sum, settings);
    const api = getDesktopApi();
    if (api) {
      await api.printSlipHtml({
        html,
        paperWidthMm: settings.slipPaperWidthMm,
      });
    } else {
      printHtmlViaIframe(html);
    }
  };

  let denomTotalMinor = 0;
  for (const d of DENOMINATIONS) {
    const cnt = Math.max(0, Math.floor(Number(counts[d] || 0) || 0));
    denomTotalMinor += d * cnt;
  }
  const looseMinor = parseToMinor(looseCash || '0') ?? 0;
  const countedMinor = denomTotalMinor + looseMinor;

  const handleOpenShift = async () => {
    const amt = parseToMinor(openingFloat || '0');
    if (amt === null) {
      setError('Enter a valid non-negative opening float.');
      return;
    }
    try {
      await repo.openShift(amt);
      setError(null);
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAddMovement = async () => {
    if (!openSummary) return;
    const amt = parseToMinor(movAmt);
    if (amt === null || amt <= 0) {
      setError('Enter a valid amount > 0.');
      return;
    }
    if (!movReason.trim()) {
      setError('Enter a reason for cash movement.');
      return;
    }
    try {
      await repo.addCashMovement({
        shiftId: openSummary.shift.id,
        kind: movKind,
        amountMinor: amt,
        reason: movReason,
      });
      setMovAmt('');
      setMovReason('');
      setError(null);
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCloseShift = async () => {
    if (!openSummary) return;
    try {
      const closed = await repo.closeShift({
        shiftId: openSummary.shift.id,
        countedCashMinor: countedMinor,
        denominationsJson: JSON.stringify({ counts, looseMinor }),
        notes: closeNotes,
      });
      setLastClosed(closed);
      setClosingMode(false);
      setError(null);
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 620 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 12 }}>
          <strong style={{ fontSize: 17 }}>Cash Drawer &amp; Z-Report</strong>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {lastClosed ? (
          <div>
            <div
              className="pill pill-paid"
              style={{ marginBottom: 10 }}
            >
              Drawer Closed — Z-Report #{lastClosed.shift.id}
            </div>
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 12,
                background: 'var(--bg)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div className="tile-row">
                <span>Expected Cash</span>
                <strong className="tabular">
                  {formatCurrency(lastClosed.expectedCashMinor, sym)}
                </strong>
              </div>
              <div className="tile-row">
                <span>Counted Cash</span>
                <strong className="tabular">
                  {formatCurrency(lastClosed.shift.countedCashMinor ?? 0, sym)}
                </strong>
              </div>
              <div className="tile-row">
                <span>Variance</span>
                <strong
                  className="tabular"
                  style={{
                    color:
                      (lastClosed.shift.varianceMinor ?? 0) === 0
                        ? 'var(--status-paid)'
                        : 'var(--warn-amber)',
                  }}
                >
                  {formatCurrency(lastClosed.shift.varianceMinor ?? 0, sym)}
                </strong>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
                marginTop: 12,
              }}
            >
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void printZReport(lastClosed)}
              >
                Print Z-Report
              </button>
            </div>
          </div>
        ) : !openSummary ? (
          <div>
            <div
              style={{
                fontSize: 13.5,
                color: 'var(--ink-muted)',
                marginBottom: 12,
              }}
            >
              Open the cash drawer with your starting float to track cash in/out
              and reconcile at close.
            </div>
            <label style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>
              Opening Float ({sym})
              <input
                className="input tabular"
                style={{ width: '100%', marginTop: 4 }}
                value={openingFloat}
                onChange={(e) => setOpeningFloat(e.target.value)}
                autoFocus
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleOpenShift}
              >
                Open Cash Drawer
              </button>
            </div>

            {closedShifts.length > 0 && (
              <div style={{ marginTop: 18 }}>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: 'var(--ink-muted)',
                    textTransform: 'uppercase',
                    marginBottom: 6,
                  }}
                >
                  Recent Closed Drawers
                </div>
                {closedShifts.map((cs) => (
                  <div
                    key={cs.shift.id}
                    className="tile-row"
                    style={{
                      padding: '8px 0',
                      borderBottom: '1px solid var(--divider)',
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <strong>Z-Report #{cs.shift.id}</strong>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {cs.shift.closedAt
                          ? formatLocalDateTime(cs.shift.closedAt)
                          : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="tabular">
                        {formatCurrency(cs.shift.countedCashMinor ?? 0, sym)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => void printZReport(cs)}
                      >
                        Print
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : closingMode ? (
          <div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 10 }}>
              Count physical notes/coins in drawer to calculate variance against
              expected cash ({formatCurrency(openSummary.expectedCashMinor, sym)}).
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: 8,
                marginBottom: 10,
              }}
            >
              {DENOMINATIONS.map((d) => (
                <label key={d} style={{ fontSize: 12, fontWeight: 600 }}>
                  {sym}
                  {d / 100} ×
                  <input
                    className="input tabular"
                    type="number"
                    min={0}
                    style={{ width: '100%', marginTop: 2 }}
                    placeholder="0"
                    value={counts[d] ?? ''}
                    onChange={(e) =>
                      setCounts((prev) => ({ ...prev, [d]: e.target.value }))
                    }
                  />
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              <label style={{ flex: 1, fontSize: 12, fontWeight: 600 }}>
                Loose Coins / Other ({sym})
                <input
                  className="input tabular"
                  style={{ width: '100%', marginTop: 2 }}
                  placeholder="0"
                  value={looseCash}
                  onChange={(e) => setLooseCash(e.target.value)}
                />
              </label>
              <label style={{ flex: 1, fontSize: 12, fontWeight: 600 }}>
                Notes (optional)
                <input
                  className="input"
                  style={{ width: '100%', marginTop: 2 }}
                  placeholder="Closing note"
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                />
              </label>
            </div>
            <div
              style={{
                background: 'var(--bg)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  Counted Total
                </div>
                <strong className="tabular" style={{ fontSize: 18 }}>
                  {formatCurrency(countedMinor, sym)}
                </strong>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  Variance vs Expected
                </div>
                <strong
                  className="tabular"
                  style={{
                    fontSize: 16,
                    color:
                      countedMinor - openSummary.expectedCashMinor === 0
                        ? 'var(--status-paid)'
                        : 'var(--warn-amber)',
                  }}
                >
                  {formatCurrency(
                    countedMinor - openSummary.expectedCashMinor,
                    sym
                  )}
                </strong>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => setClosingMode(false)}
              >
                Back
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleCloseShift}
              >
                Close Drawer &amp; Generate Z-Report
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 8,
                marginBottom: 12,
              }}
            >
              <div className="kpi-card">
                <div className="kpi-label">Expected Cash</div>
                <div className="kpi-value tabular">
                  {formatCurrency(openSummary.expectedCashMinor, sym)}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Cash Sales</div>
                <div className="kpi-value tabular">
                  {formatCurrency(openSummary.cashSalesMinor, sym)}
                </div>
              </div>
            </div>

            <div
              style={{
                fontSize: 12.5,
                color: 'var(--ink-muted)',
                marginBottom: 12,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <span>
                Float: {formatCurrency(openSummary.shift.openingFloatMinor, sym)}
              </span>
              <span>In: +{formatCurrency(openSummary.cashInMinor, sym)}</span>
              <span>Out: -{formatCurrency(openSummary.cashOutMinor, sym)}</span>
              <span>
                Refunds: -{formatCurrency(openSummary.cashRefundsMinor, sym)}
              </span>
            </div>

            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                marginBottom: 12,
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>
                Record Petty Cash In / Out
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <select
                  className="select"
                  value={movKind}
                  onChange={(e) => setMovKind(e.target.value as CashMovementKind)}
                >
                  <option value="out">Cash Out (-)</option>
                  <option value="in">Cash In (+)</option>
                </select>
                <input
                  className="input tabular"
                  style={{ width: 110 }}
                  placeholder={`Amount (${sym})`}
                  value={movAmt}
                  onChange={(e) => setMovAmt(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 140 }}
                  placeholder="Reason (e.g. Ice, Milk)"
                  value={movReason}
                  onChange={(e) => setMovReason(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleAddMovement}
                >
                  Add
                </button>
              </div>
              {openSummary.movements.length > 0 && (
                <div style={{ marginTop: 8, maxHeight: 110, overflowY: 'auto' }}>
                  {openSummary.movements.map((m) => (
                    <div
                      key={m.id}
                      className="tile-row"
                      style={{
                        fontSize: 12.5,
                        padding: '4px 0',
                        borderTop: '1px solid var(--divider)',
                      }}
                    >
                      <span>
                        {m.kind === 'in' ? '+ ' : '- '}
                        {m.reason}
                      </span>
                      <strong className="tabular">
                        {formatCurrency(m.amountMinor, sym)}
                      </strong>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {error && (
              <div style={{ color: 'var(--status-void)', fontSize: 12.5, marginBottom: 8 }}>
                {error}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => void printZReport(openSummary)}
              >
                Print Snapshot
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setCounts({});
                  setLooseCash(formatPlainMinor(0));
                  setClosingMode(true);
                }}
              >
                Count &amp; Close Drawer
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
