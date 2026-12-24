import React, { useState } from 'react';
import {
  formatCurrency,
  formatDisplayDate,
  formatLocalDate,
  formatLocalDateTime,
  formatPlainMinor,
  localRangeToUtcBounds,
  parseToMinor,
} from '../core/currency';
import { getDesktopApi, saveExportArtifact } from '../core/desktopBridge';
import { buildReportPathSpec, buildSlipPathSpec } from '../core/filenames';
import { computeCashChange } from '../core/pricing';
import { buildUpiPaymentUri, renderQrSvgString } from '../core/qr';
import { encodeSlipOrderCode } from '../core/orderCode';
import { BistroRepository, type PaymentDraft } from '../db/repository';
import {
  buildKotHtml,
  buildSlipHtml,
  generateExportPdfBytes,
  generateSlipPdfBytes,
  generateXlsxBytes,
  printHtmlViaIframe,
  printSlipViaIframe,
} from '../services/exports';
import type {
  AppSettings,
  BillDetail,
  BillPayment,
  BillSummary,
  KotBatch,
  PaymentMethod,
} from '../types';
import { DeleteIcon } from './Icons';

const METHODS: PaymentMethod[] = ['cash', 'online', 'zomato', 'swiggy', 'other'];

export const PaymentModal: React.FC<{
  repo: BistroRepository;
  detail: BillDetail;
  currencySymbol: string;
  upiVpa?: string;
  restaurantName?: string;
  reconfirmPending: boolean;
  onClearReconfirm: (billId: number) => void;
  onUpdated: () => void;
  onPayAndNew?: () => void;
  onClose: () => void;
}> = ({
  repo,
  detail,
  currencySymbol,
  upiVpa = '',
  restaurantName = 'Bistro',
  reconfirmPending,
  onClearReconfirm,
  onUpdated,
  onPayAndNew,
  onClose,
}) => {
  const remaining = Math.max(0, detail.bill.totalMinor - detail.paidSoFarMinor);
  const [tab, setTab] = useState<'pay' | 'refund'>('pay');
  const [drafts, setDrafts] = useState<
    Array<{ method: PaymentMethod; amount: string; note: string }>
  >(
    remaining > 0
      ? [{ method: 'cash', amount: formatPlainMinor(remaining), note: '' }]
      : []
  );
  const [cashTendered, setCashTendered] = useState(
    remaining > 0 ? formatPlainMinor(remaining) : ''
  );
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  const [refundAmt, setRefundAmt] = useState(
    detail.netPaidMinor > 0 ? formatPlainMinor(detail.netPaidMinor) : ''
  );
  const [refundReason, setRefundReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  let draftSum = 0;
  let amountsOk = true;
  let notesOk = true;
  let cashDueInDraft = 0;
  let onlineDueInDraft = 0;
  for (const d of drafts) {
    const parsed = parseToMinor(d.amount);
    if (parsed === null || parsed <= 0) amountsOk = false;
    else {
      draftSum += parsed;
      if (d.method === 'cash') cashDueInDraft += parsed;
      if (d.method === 'online') onlineDueInDraft += parsed;
    }
    if (d.method === 'other' && !d.note.trim()) {
      notesOk = false;
    }
  }

  const combined = detail.paidSoFarMinor + draftSum;
  const canConfirm =
    drafts.length > 0 &&
    amountsOk &&
    notesOk &&
    combined === detail.bill.totalMinor &&
    !busy;
  const canPartial =
    drafts.length > 0 &&
    amountsOk &&
    notesOk &&
    combined > detail.paidSoFarMinor &&
    combined < detail.bill.totalMinor &&
    !busy;

  const needsConfirmNoChange =
    (detail.needsPaymentReconfirm || reconfirmPending) &&
    detail.paidSoFarMinor === detail.bill.totalMinor &&
    detail.payments.length > 0;

  const tenderedMinor = parseToMinor(cashTendered) ?? 0;
  const changeDueMinor =
    cashDueInDraft > 0 ? computeCashChange(tenderedMinor, cashDueInDraft) : 0;

  const upiUri =
    onlineDueInDraft > 0 && upiVpa.trim()
      ? buildUpiPaymentUri({
          vpa: upiVpa,
          payeeName: restaurantName || 'Bistro',
          amountMinor: onlineDueInDraft,
          note: `Order #${detail.bill.orderNumber}`,
        })
      : null;

  const submit = async (goToNewAfter = false) => {
    setBusy(true);
    setError(null);
    try {
      const payload: PaymentDraft[] = drafts.map((d) => ({
        method: d.method,
        amountMinor: parseToMinor(d.amount) ?? 0,
        note: d.note.trim(),
      }));
      await repo.addPayments(detail.bill.id, payload);
      onClearReconfirm(detail.bill.id);
      onUpdated();
      onClose();
      if (goToNewAfter && onPayAndNew) {
        onPayAndNew();
      }
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const submitRefund = async () => {
    const parsed = parseToMinor(refundAmt);
    if (parsed === null || parsed <= 0) {
      setError('Enter a valid refund amount > 0.');
      return;
    }
    if (!refundReason.trim()) {
      setError('Refund reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.recordRefund({
        billId: detail.bill.id,
        method: refundMethod,
        amountMinor: parsed,
        reason: refundReason,
      });
      setBusy(false);
      setRefundReason('');
      onUpdated();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const removePayment = async (p: BillPayment) => {
    if (
      detail.bill.status === 'paid' &&
      !window.confirm('Removing this payment will reopen the paid order.')
    ) {
      return;
    }
    await repo.deletePayment(detail.bill.id, p.id);
    onUpdated();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 10 }}>
          <strong style={{ fontSize: 16 }}>
            Payment — Order #{detail.bill.orderNumber}
          </strong>
          <strong className="tabular" style={{ fontSize: 18 }}>
            {formatCurrency(detail.bill.totalMinor, currencySymbol)}
          </strong>
        </div>

        {(detail.paidSoFarMinor > 0 || detail.refunds.length > 0) && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <button
              type="button"
              className={`chip ${tab === 'pay' ? 'chip-active' : ''}`}
              onClick={() => {
                setTab('pay');
                setError(null);
              }}
            >
              Collect Payment
            </button>
            <button
              type="button"
              className={`chip ${tab === 'refund' ? 'chip-active' : ''}`}
              onClick={() => {
                setTab('refund');
                setError(null);
              }}
            >
              Issue Refund
            </button>
          </div>
        )}

        {detail.paidSoFarMinor > 0 && (
          <div className="tile-meta tabular" style={{ marginBottom: 8 }}>
            Paid: {formatCurrency(detail.paidSoFarMinor, currencySymbol)} ·
            Remaining: {formatCurrency(remaining, currencySymbol)}
            {detail.refundedSoFarMinor > 0
              ? ` · Refunded: ${formatCurrency(detail.refundedSoFarMinor, currencySymbol)}`
              : ''}
          </div>
        )}

        {detail.payments.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
              Recorded payments
            </div>
            {detail.payments.map((p) => (
              <div
                key={p.id}
                className="tile-row"
                style={{
                  padding: '4px 0',
                  borderBottom: '1px solid var(--divider)',
                }}
              >
                <span className="tabular" style={{ fontSize: 13 }}>
                  {p.method.toUpperCase()} —{' '}
                  {formatCurrency(p.amountMinor, currencySymbol)}
                  {p.note ? ` (${p.note})` : ''}
                </span>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={() => removePayment(p)}
                >
                  <DeleteIcon />
                </button>
              </div>
            ))}
          </div>
        )}

        {detail.refunds.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4, color: 'var(--status-void)' }}>
              Refunds
            </div>
            {detail.refunds.map((r) => (
              <div
                key={r.id}
                className="tile-row"
                style={{
                  padding: '4px 0',
                  borderBottom: '1px solid var(--divider)',
                  fontSize: 12.5,
                }}
              >
                <span>
                  {r.method.toUpperCase()} — {r.reason}
                </span>
                <strong className="tabular" style={{ color: 'var(--status-void)' }}>
                  -{formatCurrency(r.amountMinor, currencySymbol)}
                </strong>
              </div>
            ))}
          </div>
        )}

        {tab === 'refund' ? (
          <div style={{ borderTop: '1px solid var(--divider)', paddingTop: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
              {METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`chip ${refundMethod === m ? 'chip-active' : ''}`}
                  onClick={() => setRefundMethod(m)}
                >
                  {m.charAt(0).toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <input
                className="input tabular"
                style={{ width: 120 }}
                placeholder="Refund amt"
                value={refundAmt}
                onChange={(e) => setRefundAmt(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Refund reason (required)"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
              />
            </div>
            {error && (
              <div style={{ color: 'var(--status-void)', fontSize: 12, marginBottom: 8 }}>
                {error}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" type="button" onClick={onClose}>
                Close
              </button>
              <button
                className="btn btn-danger"
                type="button"
                disabled={busy || detail.netPaidMinor <= 0}
                onClick={submitRefund}
              >
                Record Refund
              </button>
            </div>
          </div>
        ) : (
          <>
            {drafts.map((row, idx) => (
              <div
                key={idx}
                style={{
                  borderTop: '1px solid var(--divider)',
                  paddingTop: 10,
                  marginTop: 8,
                }}
              >
                <div className="tile-row" style={{ marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700 }}>
                    Method {idx + 1}
                  </span>
                  {drafts.length > 1 && (
                    <button
                      className="btn btn-xs"
                      type="button"
                      onClick={() =>
                        setDrafts(drafts.filter((_, i) => i !== idx))
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                  {METHODS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`chip ${row.method === m ? 'chip-active' : ''}`}
                      onClick={() => {
                        const copy = [...drafts];
                        copy[idx] = { ...copy[idx], method: m };
                        setDrafts(copy);
                      }}
                    >
                      {m === 'online'
                        ? 'UPI / Card'
                        : m.charAt(0).toUpperCase() + m.slice(1)}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input tabular"
                    style={{ width: 120 }}
                    placeholder="Amount"
                    value={row.amount}
                    onChange={(e) => {
                      const copy = [...drafts];
                      copy[idx] = { ...copy[idx], amount: e.target.value };
                      setDrafts(copy);
                      setError(null);
                    }}
                  />
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder={
                      row.method === 'other'
                        ? 'Note (required)'
                        : 'Note (optional)'
                    }
                    value={row.note}
                    onChange={(e) => {
                      const copy = [...drafts];
                      copy[idx] = { ...copy[idx], note: e.target.value };
                      setDrafts(copy);
                      setError(null);
                    }}
                  />
                </div>
              </div>
            ))}

            {cashDueInDraft > 0 && (
              <div
                style={{
                  marginTop: 10,
                  padding: 10,
                  background: 'var(--bg)',
                  border: '1px solid var(--divider)',
                  borderRadius: 6,
                }}
              >
                <div className="tile-row" style={{ marginBottom: 6 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                    Cash Tendered &amp; Change
                  </span>
                  <strong
                    className="tabular"
                    style={{
                      fontSize: 14,
                      color:
                        changeDueMinor > 0
                          ? 'var(--status-paid)'
                          : 'var(--ink-muted)',
                    }}
                  >
                    Change: {formatCurrency(changeDueMinor, currencySymbol)}
                  </strong>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                  <input
                    className="input tabular"
                    style={{ width: 105 }}
                    value={cashTendered}
                    onChange={(e) => setCashTendered(e.target.value)}
                    placeholder="Tendered"
                  />
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setCashTendered(formatPlainMinor(cashDueInDraft))}
                  >
                    Exact
                  </button>
                  {[10000, 20000, 50000, 200000].map((noteMinor) => (
                    <button
                      key={noteMinor}
                      type="button"
                      className="btn btn-xs tabular"
                      onClick={() => setCashTendered(formatPlainMinor(noteMinor))}
                    >
                      {currencySymbol}
                      {noteMinor / 100}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {upiUri && (
              <div
                style={{
                  marginTop: 10,
                  padding: 10,
                  background: 'var(--bg)',
                  border: '1px solid var(--divider)',
                  borderRadius: 6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div
                  style={{ width: 84, height: 84, flexShrink: 0, background: '#fff', padding: 4, borderRadius: 4 }}
                  dangerouslySetInnerHTML={{
                    __html: renderQrSvgString(upiUri, 3),
                  }}
                />
                <div style={{ fontSize: 12.5 }}>
                  <div style={{ fontWeight: 700 }}>Scan UPI QR</div>
                  <div className="tabular" style={{ color: 'var(--ink-muted)' }}>
                    {upiVpa} · {formatCurrency(onlineDueInDraft, currencySymbol)}
                  </div>
                </div>
              </div>
            )}

            <div style={{ marginTop: 8 }}>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => {
                  const left = Math.max(0, detail.bill.totalMinor - combined);
                  setDrafts([
                    ...drafts,
                    {
                      method: 'online',
                      amount: left > 0 ? formatPlainMinor(left) : '',
                      note: '',
                    },
                  ]);
                }}
              >
                + Split Payment Method
              </button>
            </div>

            {error && (
              <div style={{ color: 'var(--status-void)', fontSize: 12, marginTop: 8 }}>
                {error}
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                flexWrap: 'wrap',
                gap: 8,
                marginTop: 14,
              }}
            >
              <button className="btn" type="button" onClick={onClose}>
                Cancel
              </button>
              {needsConfirmNoChange && (
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={() => {
                    onClearReconfirm(detail.bill.id);
                    onClose();
                  }}
                >
                  Confirm no change
                </button>
              )}
              {canPartial && (
                <button className="btn" type="button" onClick={() => void submit(false)}>
                  Add Partial
                </button>
              )}
              {onPayAndNew && (
                <button
                  className="btn btn-success"
                  type="button"
                  disabled={!canConfirm}
                  onClick={() => void submit(true)}
                >
                  Pay &amp; Next Order
                </button>
              )}
              <button
                className="btn btn-primary"
                type="button"
                disabled={!canConfirm}
                onClick={() => void submit(false)}
              >
                Confirm Paid
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export const DayCloseModal: React.FC<{
  repo: BistroRepository;
  onUpdated: () => void;
  onClose: () => void;
}> = ({ repo, onUpdated, onClose }) => {
  const today = formatLocalDate(new Date());
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [format, setFormat] = useState<'xlsx' | 'pdf'>('xlsx');
  const [error, setError] = useState<string | null>(null);
  const [savedFile, setSavedFile] = useState<{
    displayName: string;
    folderPath: string | null;
    savedToDisk: boolean;
  } | null>(null);
  const [running, setRunning] = useState(false);

  const runClose = async () => {
    if (fromDate > toDate) {
      setError('From must be before To.');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const [startUtc, endUtc] = localRangeToUtcBounds(fromDate, toDate);
      const bills = repo.fetchDetailsInScope({
        startUtcIso: startUtc,
        endUtcExclusiveIso: endUtc,
        includeVoid: true,
      });
      const bytes =
        format === 'pdf'
          ? generateExportPdfBytes(
              bills,
              repo.loadSettings(),
              fromDate === toDate
                ? formatDisplayDate(fromDate)
                : `${formatDisplayDate(fromDate)} to ${formatDisplayDate(toDate)}`,
              true
            )
          : await generateXlsxBytes(bills, true);
      const spec = buildReportPathSpec({
        kind: 'day_close',
        format,
        startDate: fromDate,
        endDate: toDate,
      });
      const res = await saveExportArtifact({
        spec,
        bytes,
        mimeType:
          format === 'pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      await repo.markBillsDayClosed(startUtc, endUtc);
      onUpdated();
      setSavedFile({
        displayName: res.displayName,
        folderPath: res.folderPath,
        savedToDisk: res.savedToDisk,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>
          Day Close
        </div>
        <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 12 }}>
          Exports orders in range and clears settled (Paid/Void) orders from the active floor. Open and Sent orders stay active.
        </div>
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 12, marginBottom: 4 }}>Export Format</div>
          <div className="seg-group">
            <button
              type="button"
              className={`seg-btn ${format === 'xlsx' ? 'seg-btn-active' : ''}`}
              onClick={() => setFormat('xlsx')}
            >
              Excel (.xlsx)
            </button>
            <button
              type="button"
              className={`seg-btn ${format === 'pdf' ? 'seg-btn-active' : ''}`}
              onClick={() => setFormat('pdf')}
            >
              PDF Report (.pdf)
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <label style={{ flex: 1, fontSize: 12 }}>
            From
            <input
              type="date"
              className="input"
              style={{ width: '100%', marginTop: 4 }}
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setError(null);
              }}
            />
          </label>
          <label style={{ flex: 1, fontSize: 12 }}>
            To
            <input
              type="date"
              className="input"
              style={{ width: '100%', marginTop: 4 }}
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setError(null);
              }}
            />
          </label>
        </div>
        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12, marginBottom: 8 }}>
            {error}
          </div>
        )}
        {savedFile && (
          <div
            style={{
              fontSize: 12,
              marginBottom: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ wordBreak: 'break-all' }}>
              {savedFile.savedToDisk ? 'Saved: ' : 'Downloaded: '}
              {savedFile.displayName}
            </span>
            {savedFile.folderPath && getDesktopApi() && (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() =>
                  void getDesktopApi()?.openFolder(savedFile.folderPath!)
                }
              >
                Open Folder
              </button>
            )}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" type="button" onClick={onClose}>
            Close
          </button>
          <button
            className="btn btn-primary"
            type="button"
            disabled={running}
            onClick={runClose}
          >
            {running ? 'Writing...' : 'Run Day Close'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const TextPromptModal: React.FC<{
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  danger?: boolean;
  required?: boolean;
  onConfirm: (value: string) => void;
  onClose: () => void;
}> = ({
  title,
  label,
  initialValue = '',
  placeholder = '',
  confirmLabel = 'Confirm',
  danger = false,
  required = true,
  onConfirm,
  onClose,
}) => {
  const [value, setValue] = useState(initialValue);
  const canSubmit = !required || value.trim().length > 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 10 }}>
          {title}
        </div>
        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 12 }}>
          {label}
          <input
            className="input"
            style={{ width: '100%', marginTop: 6 }}
            placeholder={placeholder}
            value={value}
            autoFocus
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canSubmit) onConfirm(value.trim());
              else if (e.key === 'Escape') onClose();
            }}
          />
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            type="button"
            disabled={!canSubmit}
            onClick={() => onConfirm(value.trim())}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export const ConfirmModal: React.FC<{
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}> = ({
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  onClose,
}) => (
  <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-card" onClick={(e) => e.stopPropagation()}>
      <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>
        {title}
      </div>
      <div style={{ fontSize: 14, color: 'var(--ink-muted)', marginBottom: 16 }}>
        {message}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
          type="button"
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>
);

export const OrdersSummaryModal: React.FC<{
  repo: BistroRepository;
  summaries: BillSummary[];
  currencySymbol: string;
  onOpenOrder: (billId: number) => void;
  onClose: () => void;
}> = ({ repo, summaries, currencySymbol, onOpenOrder, onClose }) => {
  const [scope, setScope] = useState<'all' | 'active' | 'closed'>('all');

  const scopedSummaries = summaries.filter((s) => {
    const b = s.bill;
    if (scope === 'all') return true;
    if (scope === 'closed') return b.dayClosedAt !== null;
    return !b.dayClosedAt || b.status === 'open' || b.status === 'sent';
  });

  const scopedDetails: BillDetail[] = [];
  for (const s of scopedSummaries) {
    const d = repo.fetchDetail(s.bill.id);
    if (d) scopedDetails.push(d);
  }

  let revenueMinor = 0;
  let paidTotalMinor = 0;
  let dishesSold = 0;
  let nonVoidCount = 0;
  const distinctTables = new Set<string>();
  const byType: Record<'table' | 'takeaway', { count: number; minor: number }> = {
    table: { count: 0, minor: 0 },
    takeaway: { count: 0, minor: 0 },
  };
  const byTable = new Map<string, { count: number; minor: number }>();

  for (const d of scopedDetails) {
    const b = d.bill;
    byType[b.tableOrTakeaway].count++;
    if (b.status !== 'void') {
      nonVoidCount++;
      revenueMinor += b.totalMinor;
      byType[b.tableOrTakeaway].minor += b.totalMinor;
      for (const l of d.flatLines) dishesSold += l.qty;
    }
    paidTotalMinor += d.paidSoFarMinor;
    if (b.tableOrTakeaway === 'table' && b.tableNumber && b.tableNumber.trim()) {
      distinctTables.add(b.tableNumber.trim().toLowerCase());
    }

    const tblKey =
      b.tableOrTakeaway === 'takeaway'
        ? 'Parcel'
        : b.tableNumber && b.tableNumber.trim()
          ? `Table ${b.tableNumber.trim()}`
          : 'Dine-In (No Table #)';
    const curTbl = byTable.get(tblKey) ?? { count: 0, minor: 0 };
    byTable.set(tblKey, {
      count: curTbl.count + 1,
      minor: curTbl.minor + (b.status === 'void' ? 0 : b.totalMinor),
    });
  }
  const avgOrderMinor =
    nonVoidCount > 0 ? Math.round(revenueMinor / nonVoidCount) : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 880 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 10 }}>
          <strong style={{ fontSize: 18 }}>Order Summary</strong>
          <button className="btn btn-sm" type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          {(
            [
              ['all', 'All Orders'],
              ['active', 'Active Shift'],
              ['closed', 'Closed'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`chip ${scope === id ? 'chip-active' : ''}`}
              onClick={() => setScope(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: 8,
            marginBottom: 14,
          }}
        >
          <div style={{ border: '1px solid var(--border)', padding: 8, borderRadius: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Orders &amp; Tables</div>
            <strong className="tabular" style={{ fontSize: 18 }}>
              {scopedDetails.length} orders · {distinctTables.size} tables
            </strong>
          </div>
          <div style={{ border: '1px solid var(--border)', padding: 8, borderRadius: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Dishes Sold</div>
            <strong className="tabular" style={{ fontSize: 18 }}>{dishesSold}</strong>
          </div>
          <div style={{ border: '1px solid var(--border)', padding: 8, borderRadius: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Sales Revenue</div>
            <strong className="tabular" style={{ fontSize: 18 }}>
              {formatCurrency(revenueMinor, currencySymbol)}
            </strong>
          </div>
          <div style={{ border: '1px solid var(--border)', padding: 8, borderRadius: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Avg Order / Collected</div>
            <strong className="tabular" style={{ fontSize: 16 }}>
              {formatCurrency(avgOrderMinor, currencySymbol)} /{' '}
              {formatCurrency(paidTotalMinor, currencySymbol)}
            </strong>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
            marginBottom: 14,
          }}
        >
          <div style={{ border: '1px solid var(--border)', padding: 10, borderRadius: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
              Service Type
            </div>
            {(['table', 'takeaway'] as const).map((ct) => (
              <div key={ct} className="tile-row" style={{ fontSize: 13, padding: '3px 0' }}>
                <span>
                  {ct === 'table' ? 'Dine-In (Tables)' : 'Parcel'} ({byType[ct].count})
                </span>
                <strong className="tabular">
                  {formatCurrency(byType[ct].minor, currencySymbol)}
                </strong>
              </div>
            ))}
          </div>

          <div style={{ border: '1px solid var(--border)', padding: 10, borderRadius: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
              Table Breakdown
            </div>
            {byTable.size === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>None</div>
            ) : (
              [...byTable.entries()]
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([tbl, val]) => (
                  <div key={tbl} className="tile-row" style={{ fontSize: 13, padding: '3px 0' }}>
                    <span>
                      {tbl} ({val.count})
                    </span>
                    <strong className="tabular">
                      {formatCurrency(val.minor, currencySymbol)}
                    </strong>
                  </div>
                ))
            )}
          </div>
        </div>

        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>
          Every Slip &amp; Dishes Ordered ({scopedDetails.length})
        </div>
        {scopedDetails.length === 0 ? (
          <div className="empty-state">No slips in this scope.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {scopedDetails.map((d) => {
              const b = d.bill;
              const loc =
                b.tableOrTakeaway === 'table'
                  ? b.tableNumber
                    ? `Table ${b.tableNumber}`
                    : 'Table'
                  : 'Parcel';
              const payText =
                d.payments.length === 0
                  ? 'Unpaid'
                  : d.payments
                      .map(
                        (p) =>
                          `${p.method} ${formatCurrency(p.amountMinor, currencySymbol)}`
                      )
                      .join(', ');

              return (
                <div
                  key={b.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 4,
                    background: 'var(--surface)',
                    padding: 10,
                  }}
                >
                  <div
                    className="tile-row"
                    style={{
                      borderBottom: '1px solid var(--divider)',
                      paddingBottom: 6,
                      marginBottom: 6,
                    }}
                  >
                    <div>
                      <strong className="tabular" style={{ fontSize: 15 }}>
                        Slip #{b.orderNumber}
                      </strong>{' '}
                      <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                        · {loc} · {b.status.toUpperCase()} · {formatLocalDateTime(b.createdAt)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => {
                        onClose();
                        onOpenOrder(b.id);
                      }}
                    >
                      Open
                    </button>
                  </div>

                  {d.flatLines.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      (No items ordered)
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {d.flatNodes.map((node) =>
                        node.lines.map((line) => (
                          <div key={line.id}>
                            <div className="tile-row" style={{ fontSize: 13 }}>
                              <span>
                                {!d.isSingleNode ? `[${node.nodePath}] ` : ''}
                                {line.qty} x {line.itemName} @{' '}
                                {formatCurrency(line.unitPriceMinor, currencySymbol)}
                              </span>
                              <strong className="tabular">
                                {formatCurrency(line.lineTotalMinor, currencySymbol)}
                              </strong>
                            </div>
                            {line.extras.map((ex) => (
                              <div
                                key={ex.id}
                                className="tabular"
                                style={{
                                  fontSize: 12,
                                  color: 'var(--ink-muted)',
                                  paddingLeft: 14,
                                }}
                              >
                                + {ex.extraName}
                                {ex.qty > 1 ? ` x${ex.qty}` : ''} (
                                {formatCurrency(ex.priceMinor, currencySymbol)})
                              </div>
                            ))}
                            {line.notes && (
                              <div
                                style={{
                                  fontSize: 12,
                                  fontStyle: 'italic',
                                  color: 'var(--ink-muted)',
                                  paddingLeft: 14,
                                }}
                              >
                                Note: {line.notes}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {(b.discountMinor > 0 || b.extraChargeMinor > 0) && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '4px 12px',
                        paddingTop: 4,
                        fontSize: 12,
                        color: 'var(--ink-muted)',
                      }}
                    >
                      {b.discountMinor > 0 && (
                        <span>
                          Discount{b.discountReason ? ` (${b.discountReason})` : ''}: -
                          {formatCurrency(b.discountMinor, currencySymbol)}
                        </span>
                      )}
                      {b.extraChargeMinor > 0 && (
                        <span>
                          {b.extraChargeLabel || 'Extra Charge'}: +
                          {formatCurrency(b.extraChargeMinor, currencySymbol)}
                        </span>
                      )}
                    </div>
                  )}

                  <div
                    className="tile-row"
                    style={{
                      borderTop: '1px solid var(--divider)',
                      paddingTop: 6,
                      marginTop: 6,
                      fontSize: 13,
                    }}
                  >
                    <span style={{ color: 'var(--ink-muted)' }}>
                      Payment: {payText}
                    </span>
                    <strong className="tabular" style={{ fontSize: 15 }}>
                      Slip Total: {formatCurrency(b.totalMinor, currencySymbol)}
                    </strong>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export const SlipPreviewModal: React.FC<{
  detail: BillDetail;
  settings: AppSettings;
  onClose: () => void;
}> = ({ detail, settings, onClose }) => {
  const b = detail.bill;
  const slipCode = encodeSlipOrderCode(b.orderNumber);
  const sym = settings.currencySymbol;
  const orderTypeBanner =
    b.tableOrTakeaway === 'table' || b.channel === 'dine_in'
      ? b.tableNumber?.trim()
        ? `DINE-IN · TABLE ${b.tableNumber.trim()}`
        : 'DINE-IN'
      : b.channel === 'zomato'
        ? 'DELIVERY · ZOMATO'
        : b.channel === 'swiggy'
          ? 'DELIVERY · SWIGGY'
          : b.channel === 'delivery'
            ? 'DELIVERY'
            : 'PARCEL';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: settings.slipPaperWidthMm === 58 ? 300 : 380 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 10 }}>
          <strong>
            Slip Preview ({settings.slipPaperWidthMm}mm) · Order #{b.orderNumber}
          </strong>
          <button className="btn btn-sm" type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          style={{
            border: '1px solid var(--border)',
            background: '#ffffff',
            padding: 12,
            fontFamily: "'Courier New', Courier, monospace",
            fontSize: 13,
            lineHeight: 1.4,
            color: '#000',
          }}
        >
          {settings.restaurantName.trim() && (
            <div style={{ textAlign: 'center', fontWeight: 700, fontSize: 14 }}>
              {settings.restaurantName.trim()}
            </div>
          )}
          {settings.restaurantAddress.trim() && (
            <div style={{ textAlign: 'center', fontSize: 10.5 }}>
              {settings.restaurantAddress.trim()}
            </div>
          )}
          {settings.restaurantPhone.trim() && (
            <div style={{ textAlign: 'center', fontSize: 10.5 }}>
              Tel: {settings.restaurantPhone.trim()}
            </div>
          )}
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: 20 }}>
            ORDER #{slipCode}
          </div>
          <div
            style={{
              background: '#000',
              color: '#fff',
              fontWeight: 700,
              fontSize: 14,
              letterSpacing: '0.07em',
              textAlign: 'center',
              padding: '4px 6px',
              margin: '4px 0 6px 0',
            }}
          >
            {orderTypeBanner}
          </div>
          <div style={{ fontSize: 11, textAlign: 'center', marginBottom: 4 }}>
            {formatLocalDateTime(b.createdAt)}
          </div>
          {(b.customerName || b.customerPhone) && (
            <div style={{ fontSize: 11, marginBottom: 4 }}>
              Guest: {[b.customerName, b.customerPhone].filter(Boolean).join(' · ')}
            </div>
          )}
          {b.notes && (
            <div style={{ fontSize: 11, marginBottom: 4 }}>Note: {b.notes}</div>
          )}
          <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />

          {detail.flatNodes.map((node) => (
            <div key={node.node.id}>
              {!detail.isSingleNode && (
                <div
                  className="tile-row"
                  style={{
                    fontWeight: 700,
                    fontSize: 12,
                    paddingLeft: (node.depth - 1) * 8,
                    marginTop: 4,
                  }}
                >
                  <span>{node.nodePath}</span>
                  <span>
                    {formatCurrency(node.subtreeSubtotalMinor, sym)}
                  </span>
                </div>
              )}
              {node.lines.map((line) => (
                <div
                  key={line.id}
                  style={{
                    paddingLeft: detail.isSingleNode ? 0 : node.depth * 8,
                    marginTop: 3,
                  }}
                >
                  <div className="tile-row" style={{ fontSize: 13 }}>
                    <span>
                      {line.qty} x {line.itemName}
                    </span>
                    <span>{formatCurrency(line.lineTotalMinor, sym)}</span>
                  </div>
                  {line.extras.map((ex) => (
                    <div key={ex.id} style={{ fontSize: 11, paddingLeft: 10 }}>
                      + {ex.extraName}
                      {ex.qty > 1 ? ` x${ex.qty}` : ''} (
                      {formatCurrency(ex.priceMinor, sym)})
                    </div>
                  ))}
                  {line.notes && (
                    <div
                      style={{
                        fontSize: 11,
                        fontStyle: 'italic',
                        paddingLeft: 10,
                      }}
                    >
                      {line.notes}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}

          <div style={{ borderTop: '1.5px solid #000', margin: '8px 0' }} />
          {(b.discountMinor > 0 || b.extraChargeMinor > 0) && (
            <>
              <div className="tile-row" style={{ fontSize: 12 }}>
                <span>Subtotal</span>
                <span>{formatCurrency(b.subtotalMinor, sym)}</span>
              </div>
              {b.discountMinor > 0 && (
                <div className="tile-row" style={{ fontSize: 12 }}>
                  <span>Discount</span>
                  <span>-{formatCurrency(b.discountMinor, sym)}</span>
                </div>
              )}
              {b.extraChargeMinor > 0 && (
                <div className="tile-row" style={{ fontSize: 12 }}>
                  <span>{b.extraChargeLabel || 'Charge'}</span>
                  <span>{formatCurrency(b.extraChargeMinor, sym)}</span>
                </div>
              )}
            </>
          )}
          <div className="tile-row" style={{ fontWeight: 700, fontSize: 16 }}>
            <span>TOTAL</span>
            <span>{formatCurrency(b.totalMinor, sym)}</span>
          </div>
          <div style={{ borderTop: '1px dashed #000', margin: '8px 0' }} />

          {detail.payments.length === 0 ? (
            <div className="tile-row" style={{ fontSize: 12 }}>
              <span>Payment</span>
              <span>Unpaid</span>
            </div>
          ) : (
            detail.payments.map((p) => (
              <div key={p.id} className="tile-row" style={{ fontSize: 12 }}>
                <span>{p.note ? `${p.method} (${p.note})` : p.method}</span>
                <span>{formatCurrency(p.amountMinor, sym)}</span>
              </div>
            ))
          )}
          {detail.remainingMinor > 0 &&
            settings.upiVpa.trim() &&
            (() => {
              const uri = buildUpiPaymentUri({
                vpa: settings.upiVpa,
                payeeName: settings.restaurantName || 'Bistro',
                amountMinor: detail.remainingMinor,
                note: `Order #${slipCode}`,
              });
              if (!uri) return null;
              return (
                <div style={{ textAlign: 'center', marginTop: 8 }}>
                  <div style={{ fontSize: 10, fontWeight: 700 }}>
                    Scan UPI ({formatCurrency(detail.remainingMinor, sym)})
                  </div>
                  <div
                    style={{ width: 96, height: 96, margin: '4px auto 0 auto' }}
                    dangerouslySetInnerHTML={{ __html: renderQrSvgString(uri, 3) }}
                  />
                </div>
              );
            })()}
          {settings.slipFooter.trim() && (
            <div style={{ textAlign: 'center', fontSize: 11, marginTop: 8 }}>
              {settings.slipFooter.trim()}
            </div>
          )}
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
            className="btn"
            type="button"
            onClick={async () => {
              const bytes = generateSlipPdfBytes(detail, settings);
              const spec = buildSlipPathSpec({
                orderNumber: b.orderNumber,
                tableOrTakeaway: b.tableOrTakeaway,
                tableNumber: b.tableNumber,
                createdAtIso: b.createdAt,
              });
              const res = await saveExportArtifact({
                spec,
                bytes,
                mimeType: 'application/pdf',
              });
              if (res.savedToDisk && res.folderPath && getDesktopApi()) {
                await getDesktopApi()?.openFolder(res.folderPath);
              }
            }}
          >
            Save PDF
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={async () => {
              const api = getDesktopApi();
              if (api) {
                await api.printSlipHtml({
                  html: buildSlipHtml(detail, settings),
                  paperWidthMm: settings.slipPaperWidthMm,
                });
              } else {
                printSlipViaIframe(detail, settings);
              }
            }}
          >
            Print
          </button>
        </div>
      </div>
    </div>
  );
};

export const KotPreviewModal: React.FC<{
  batch: KotBatch;
  settings: AppSettings;
  onClose: () => void;
}> = ({ batch, settings, onClose }) => {
  const loc =
    batch.tableOrTakeaway === 'table'
      ? batch.tableNumber
        ? `TABLE ${batch.tableNumber}`
        : 'TABLE'
      : batch.channel.toUpperCase();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 340 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tile-row" style={{ marginBottom: 10 }}>
          <strong>Ticket #{batch.kotNumber} Preview</strong>
          <button className="btn btn-sm" type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <div
          style={{
            border: '1px solid var(--border)',
            background: '#fff',
            padding: 12,
            fontFamily: "'Courier New', Courier, monospace",
            color: '#000',
          }}
        >
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: 18 }}>
            TICKET #{batch.kotNumber}
          </div>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: 14 }}>
            {loc} · ORDER #{batch.orderNumber}
          </div>
          <div style={{ textAlign: 'center', fontSize: 11, marginBottom: 6 }}>
            {formatLocalDateTime(batch.createdAt)}
          </div>
          <div style={{ borderTop: '1.5px dashed #000', margin: '6px 0' }} />
          {batch.items.map((it) => (
            <div key={it.id} style={{ marginTop: 6 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                {it.qtyDelta}× {it.itemName}
              </div>
              {it.extrasSummary && (
                <div style={{ fontSize: 11.5, paddingLeft: 18 }}>
                  + {it.extrasSummary}
                </div>
              )}
              {it.notes && (
                <div style={{ fontSize: 11.5, fontWeight: 700, paddingLeft: 18 }}>
                  NOTE: {it.notes}
                </div>
              )}
            </div>
          ))}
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
            className="btn btn-primary"
            type="button"
            onClick={async () => {
              const html = buildKotHtml(batch, settings);
              const api = getDesktopApi();
              if (api) {
                await api.printSlipHtml({
                  html,
                  paperWidthMm: settings.slipPaperWidthMm,
                });
              } else {
                printHtmlViaIframe(html);
              }
            }}
          >
            Print Ticket
          </button>
        </div>
      </div>
    </div>
  );
};
