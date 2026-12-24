import React, { useState } from 'react';
import {
  formatDisplayDate,
  formatLocalDate,
  localRangeToUtcBounds,
} from '../core/currency';
import { getDesktopApi, saveExportArtifact } from '../core/desktopBridge';
import { buildReportPathSpec } from '../core/filenames';
import { BistroRepository } from '../db/repository';
import {
  generateCsv,
  generateExportPdfBytes,
  generateXlsxBytes,
} from '../services/exports';
import type { AppSettings, ExportFormat } from '../types';
import { BackIcon } from '../components/Icons';

type Scope = 'all' | 'date_range' | 'single';

export const ExportScreen: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  initialBillId?: number;
  onBack: () => void;
}> = ({ repo, settings, initialBillId, onBack }) => {
  const today = formatLocalDate(new Date());
  const [scope, setScope] = useState<Scope>(
    initialBillId !== undefined ? 'single' : 'date_range'
  );
  const [format, setFormat] = useState<ExportFormat>(
    settings.defaultExportFormat
  );
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const includeVoided = false;
  const [includeSubtotals, setIncludeSubtotals] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState<{
    displayName: string;
    folderPath: string | null;
    savedToDisk: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const runExport = async (promptSaveAs = false) => {
    if (scope === 'date_range' && fromDate > toDate) {
      setError('From must be before To.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let startUtc: string | undefined;
      let endUtc: string | undefined;
      let rangeLabel = 'All orders';
      if (scope === 'date_range') {
        [startUtc, endUtc] = localRangeToUtcBounds(fromDate, toDate);
        rangeLabel =
          fromDate === toDate
            ? formatDisplayDate(fromDate)
            : `${formatDisplayDate(fromDate)} to ${formatDisplayDate(toDate)}`;
      } else if (scope === 'single') {
        rangeLabel = 'Single order';
      }

      const bills = repo.fetchDetailsInScope({
        billId: scope === 'single' ? initialBillId : undefined,
        startUtcIso: startUtc,
        endUtcExclusiveIso: endUtc,
        includeVoid: includeVoided || scope === 'single',
      });

      const firstBill = bills[0]?.bill;
      const spec = buildReportPathSpec({
        kind:
          scope === 'single'
            ? 'order'
            : scope === 'all'
              ? 'full_ledger'
              : 'sales',
        format,
        startDate: scope === 'date_range' ? fromDate : undefined,
        endDate: scope === 'date_range' ? toDate : undefined,
        orderNumber: firstBill?.orderNumber,
        tableOrTakeaway: firstBill?.tableOrTakeaway,
        tableNumber: firstBill?.tableNumber,
      });

      let bytes: Uint8Array;
      let mimeType: string;
      if (format === 'csv') {
        bytes = new TextEncoder().encode(generateCsv(bills, includeSubtotals));
        mimeType = 'text/csv';
      } else if (format === 'xlsx') {
        bytes = await generateXlsxBytes(bills, includeSubtotals);
        mimeType =
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      } else {
        bytes = generateExportPdfBytes(
          bills,
          settings,
          rangeLabel,
          includeSubtotals
        );
        mimeType = 'application/pdf';
      }

      const res = await saveExportArtifact({
        spec,
        bytes,
        mimeType,
        promptSaveAs,
      });
      if (!res.canceled) {
        setDownloaded({
          displayName: res.displayName,
          folderPath: res.folderPath,
          savedToDisk: res.savedToDisk,
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="icon-btn" type="button" onClick={onBack}>
          <BackIcon />
        </button>
        <div className="topbar-title">Export</div>
      </div>

      <div style={{ padding: 16, maxWidth: 560, overflowY: 'auto' }}>
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
          Scope
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label>
            <input
              type="radio"
              checked={scope === 'all'}
              onChange={() => setScope('all')}
            />{' '}
            All orders
          </label>
          <label>
            <input
              type="radio"
              checked={scope === 'date_range'}
              onChange={() => setScope('date_range')}
            />{' '}
            Date range
          </label>
          {initialBillId !== undefined && (
            <label>
              <input
                type="radio"
                checked={scope === 'single'}
                onChange={() => setScope('single')}
              />{' '}
              This order only
            </label>
          )}
        </div>

        {scope === 'date_range' && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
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
        )}

        <div
          style={{
            fontWeight: 700,
            fontSize: 13,
            marginTop: 16,
            marginBottom: 6,
          }}
        >
          Format
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {(['pdf', 'xlsx', 'csv'] as ExportFormat[]).map((fmt) => (
            <button
              key={fmt}
              type="button"
              className={`chip ${format === fmt ? 'chip-active' : ''}`}
              onClick={() => setFormat(fmt)}
            >
              {fmt.toUpperCase()}
            </button>
          ))}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            marginTop: 16,
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={includeSubtotals}
              onChange={(e) => setIncludeSubtotals(e.target.checked)}
            />{' '}
            Per-node subtotals
          </label>
        </div>

        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12, marginTop: 10 }}>
            {error}
          </div>
        )}

        <div style={{ marginTop: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy}
            onClick={() => void runExport(false)}
          >
            {busy ? 'Exporting...' : 'Export'}
          </button>
          {getDesktopApi() && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => void runExport(true)}
            >
              Save As...
            </button>
          )}
        </div>

        {downloaded && (
          <div
            style={{
              marginTop: 14,
              padding: 10,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 4,
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ wordBreak: 'break-all' }}>
              {downloaded.savedToDisk ? 'Saved to: ' : 'Downloaded: '}
              {downloaded.displayName}
            </span>
            {downloaded.folderPath && getDesktopApi() && (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() =>
                  void getDesktopApi()?.openFolder(downloaded.folderPath!)
                }
              >
                Open Folder
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
