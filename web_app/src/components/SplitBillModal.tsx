import React, { useState } from 'react';
import { formatCurrency } from '../core/currency';
import { splitAmountEvenly } from '../core/pricing';
import { BistroRepository } from '../db/repository';
import type { BillDetail } from '../types';

export const SplitBillModal: React.FC<{
  repo: BistroRepository;
  detail: BillDetail;
  currencySymbol: string;
  onSplitCreated: (newBillId: number) => void;
  onUpdated: () => void;
  onClose: () => void;
}> = ({
  repo,
  detail,
  currencySymbol,
  onSplitCreated,
  onUpdated,
  onClose,
}) => {
  const [mode, setMode] = useState<'items' | 'even'>('items');
  const [ways, setWays] = useState(2);
  const [selectedQty, setSelectedQty] = useState<Map<number, number>>(
    () => new Map()
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const evenShares = splitAmountEvenly(detail.remainingMinor > 0 ? detail.remainingMinor : detail.bill.totalMinor, ways);

  let selectedTotalMinor = 0;
  for (const line of detail.flatLines) {
    const q = selectedQty.get(line.id) ?? 0;
    if (q > 0) {
      selectedTotalMinor += Math.round((line.lineTotalMinor * q) / line.qty);
    }
  }

  const toggleLine = (lineId: number, maxQty: number) => {
    setSelectedQty((prev) => {
      const next = new Map(prev);
      if (next.has(lineId)) next.delete(lineId);
      else next.set(lineId, maxQty);
      return next;
    });
    setError(null);
  };

  const adjustLineQty = (lineId: number, delta: number, maxQty: number) => {
    setSelectedQty((prev) => {
      const next = new Map(prev);
      const cur = next.get(lineId) ?? 0;
      const val = Math.max(0, Math.min(maxQty, cur + delta));
      if (val === 0) next.delete(lineId);
      else next.set(lineId, val);
      return next;
    });
    setError(null);
  };

  const runItemSplit = async () => {
    setBusy(true);
    setError(null);
    try {
      const selections = [...selectedQty.entries()].map(([lineId, qty]) => ({
        lineId,
        qty,
      }));
      const newBillId = await repo.splitBillByLines(detail.bill.id, selections);
      onUpdated();
      onSplitCreated(newBillId);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 12 }}>
          <strong style={{ fontSize: 16 }}>
            Split Order #{detail.bill.orderNumber}
          </strong>
          <strong className="tabular">
            {formatCurrency(detail.bill.totalMinor, currencySymbol)}
          </strong>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          <button
            type="button"
            className={`chip ${mode === 'items' ? 'chip-active' : ''}`}
            onClick={() => setMode('items')}
          >
            Split by Items (New Bill)
          </button>
          <button
            type="button"
            className={`chip ${mode === 'even' ? 'chip-active' : ''}`}
            onClick={() => setMode('even')}
          >
            Equal Split Calculator
          </button>
        </div>

        {mode === 'items' ? (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginBottom: 8 }}>
              Pick items to move onto a separate check.
            </div>
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                maxHeight: 280,
                overflowY: 'auto',
              }}
            >
              {detail.flatLines.map((line) => {
                const picked = selectedQty.get(line.id) ?? 0;
                return (
                  <div
                    key={line.id}
                    className="tile-row"
                    style={{
                      padding: '8px 10px',
                      borderBottom: '1px solid var(--divider)',
                      background: picked > 0 ? 'var(--surface-selected)' : 'var(--surface)',
                    }}
                  >
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flex: 1,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={picked > 0}
                        onChange={() => toggleLine(line.id, line.qty)}
                      />
                      <span style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {line.itemName} (×{line.qty})
                      </span>
                    </label>
                    {line.qty > 1 && picked > 0 && (
                      <div className="stepper-group">
                        <button
                          type="button"
                          className="stepper-btn"
                          onClick={() => adjustLineQty(line.id, -1, line.qty)}
                        >
                          -
                        </button>
                        <span className="stepper-val tabular">{picked}</span>
                        <button
                          type="button"
                          className="stepper-btn"
                          onClick={() => adjustLineQty(line.id, 1, line.qty)}
                        >
                          +
                        </button>
                      </div>
                    )}
                    <span className="tabular" style={{ fontSize: 13, fontWeight: 700, minWidth: 68, textAlign: 'right' }}>
                      {formatCurrency(line.lineTotalMinor, currencySymbol)}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="tile-row" style={{ marginTop: 10 }}>
              <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                New check total:
              </span>
              <strong className="tabular">
                {formatCurrency(selectedTotalMinor, currencySymbol)}
              </strong>
            </div>
          </>
        ) : (
          <div>
            <div className="tile-row" style={{ marginBottom: 12 }}>
              <span style={{ fontWeight: 600 }}>Split equally between</span>
              <div className="stepper-group">
                <button
                  type="button"
                  className="stepper-btn"
                  disabled={ways <= 2}
                  onClick={() => setWays((w) => Math.max(2, w - 1))}
                >
                  -
                </button>
                <span className="stepper-val tabular">{ways}</span>
                <button
                  type="button"
                  className="stepper-btn"
                  disabled={ways >= 12}
                  onClick={() => setWays((w) => Math.min(12, w + 1))}
                >
                  +
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {evenShares.map((amt, i) => (
                <div
                  key={i}
                  className="tile-row"
                  style={{
                    padding: '8px 10px',
                    background: 'var(--bg)',
                    border: '1px solid var(--divider)',
                    borderRadius: 6,
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>
                    Guest {i + 1}
                  </span>
                  <strong className="tabular">
                    {formatCurrency(amt, currencySymbol)}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12.5, marginTop: 8 }}>
            {error}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            marginTop: 14,
          }}
        >
          <button className="btn" type="button" onClick={onClose}>
            Close
          </button>
          {mode === 'items' && (
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy || selectedQty.size === 0}
              onClick={runItemSplit}
            >
              {busy ? 'Splitting...' : 'Create Split Bill'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
