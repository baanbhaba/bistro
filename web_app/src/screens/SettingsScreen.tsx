import React, { useEffect, useRef, useState } from 'react';
import { formatLocalDateTime } from '../core/currency';
import {
  getDesktopApi,
  getDesktopStorageConfig,
  getRuntimeAppVersion,
} from '../core/desktopBridge';
import { buildBackupFilename } from '../core/filenames';
import {
  BistroSqliteEngine,
  idbListAutoBackups,
  type StoredAutoBackup,
} from '../db/database';
import { BistroRepository } from '../db/repository';
import { downloadBlob } from '../services/exports';
import type { AppSettings, ExportFormat } from '../types';
import type {
  DesktopStorageConfig,
  DesktopUpdateStatus,
  DiskBackupEntry,
} from '../vite-env.d';
import { BackIcon } from '../components/Icons';
import { ConfirmModal, DayCloseModal } from '../components/Modals';

const CURRENCY_PRESETS = ['₹', '$', '€', '£'];

const ToggleSwitch: React.FC<{
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}> = ({ checked, label, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    className={`toggle-btn ${checked ? 'toggle-btn-on' : ''}`}
    onClick={() => onChange(!checked)}
  >
    <span className="toggle-thumb" />
  </button>
);

export const SettingsScreen: React.FC<{
  engine: BistroSqliteEngine;
  repo: BistroRepository;
  settings: AppSettings;
  onRefresh: () => void;
  onBack: () => void;
  onShowSnack: (msg: string) => void;
}> = ({ engine, repo, settings, onRefresh, onBack, onShowSnack }) => {
  const desktopApi = getDesktopApi();
  const [restaurantName, setRestaurantName] = useState(settings.restaurantName);
  const [restaurantAddress, setRestaurantAddress] = useState(
    settings.restaurantAddress
  );
  const [restaurantPhone, setRestaurantPhone] = useState(
    settings.restaurantPhone
  );
  const [upiVpa, setUpiVpa] = useState(settings.upiVpa);
  const [slipFooter, setSlipFooter] = useState(settings.slipFooter);
  const [currencySymbol, setCurrencySymbol] = useState(settings.currencySymbol);
  const [showDayClose, setShowDayClose] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingRestoreBytes, setPendingRestoreBytes] = useState<Uint8Array | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  const [autoBackups, setAutoBackups] = useState<StoredAutoBackup[]>([]);
  const [diskBackups, setDiskBackups] = useState<DiskBackupEntry[]>([]);
  const [desktopCfg, setDesktopCfg] = useState<DesktopStorageConfig | null>(null);
  const [pendingDbMove, setPendingDbMove] = useState<{
    nextDir: string;
    hasExistingDb: boolean;
  } | null>(null);
  const [feedUrlInput, setFeedUrlInput] = useState('');
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus>({
    state: 'idle',
  });
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuFileInputRef = useRef<HTMLInputElement>(null);

  const loadStorageAndBackups = async () => {
    idbListAutoBackups().then(setAutoBackups).catch(() => {});
    if (desktopApi) {
      try {
        const cfg = await getDesktopStorageConfig();
        setDesktopCfg(cfg);
        if (cfg) setFeedUrlInput(cfg.updateFeedUrl);
        const list = await desktopApi.listDiskBackups();
        setDiskBackups(list);
      } catch {
        // ignore if desktop bridge unavailable
      }
    }
  };

  useEffect(() => {
    setRestaurantName(settings.restaurantName);
  }, [settings.restaurantName]);

  useEffect(() => {
    setRestaurantAddress(settings.restaurantAddress);
  }, [settings.restaurantAddress]);

  useEffect(() => {
    setRestaurantPhone(settings.restaurantPhone);
  }, [settings.restaurantPhone]);

  useEffect(() => {
    setUpiVpa(settings.upiVpa);
  }, [settings.upiVpa]);

  useEffect(() => {
    setSlipFooter(settings.slipFooter);
  }, [settings.slipFooter]);

  useEffect(() => {
    setCurrencySymbol(settings.currencySymbol);
  }, [settings.currencySymbol]);

  useEffect(() => {
    void loadStorageAndBackups();
    if (!desktopApi) return;
    desktopApi.getUpdateStatus().then(setUpdateStatus).catch(() => {});
    return desktopApi.onUpdateStatus(setUpdateStatus);
  }, []);

  const flashSaved = () => {
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1600);
  };

  const saveTextSetting = async (
    key: string,
    val: string,
    currentVal: string
  ) => {
    const trimmed = val.trim();
    if (trimmed === currentVal) return;
    await repo.setSetting(key, trimmed);
    onRefresh();
    flashSaved();
  };

  const saveRestaurant = async () => {
    await saveTextSetting(
      'restaurant_name',
      restaurantName,
      settings.restaurantName
    );
  };

  const applyCurrency = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setCurrencySymbol(settings.currencySymbol);
      onShowSnack('Currency symbol cannot be empty.');
      return;
    }
    if (trimmed === settings.currencySymbol) return;
    try {
      await repo.setSetting('currency_symbol', trimmed);
      setCurrencySymbol(trimmed);
      onRefresh();
      flashSaved();
    } catch (e) {
      onShowSnack(e instanceof Error ? e.message : String(e));
      setCurrencySymbol(settings.currencySymbol);
    }
  };

  const backupDb = () => {
    const bytes = engine.exportBytes();
    const fileName = buildBackupFilename({ kind: 'manual' });
    downloadBlob(bytes, fileName, 'application/octet-stream');
    onShowSnack(`Saved ${fileName}`);
  };

  const saveSnapshotNow = async () => {
    const fileName = buildBackupFilename({ kind: 'manual' });
    await engine.saveBackupSnapshot(fileName, engine.exportBytes(), 30);
    await loadStorageAndBackups();
    onShowSnack(`Snapshot saved: ${fileName}`);
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (!engine.validateExternalDb(bytes)) {
      onShowSnack('Selected file failed SQLite integrity check.');
      return;
    }
    setPendingRestoreBytes(bytes);
  };

  const handleExportMenu = () => {
    const json = repo.exportMenuJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `bistro-menu-${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onShowSnack('Menu exported.');
  };

  const handleImportMenuFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await repo.importMenuJson(text);
      onRefresh();
      onShowSnack(`Imported ${res.categories} categories and ${res.items} items.`);
    } catch (err) {
      onShowSnack(
        err instanceof Error ? err.message : 'Failed to import menu JSON.'
      );
    }
  };

  const handlePickDbFolder = async () => {
    if (!desktopApi) return;
    const res = await desktopApi.pickDbFolder();
    if (res.canceled || !res.selectedDir) return;
    if (desktopCfg && res.selectedDir === desktopCfg.dbDir) {
      onShowSnack('Database is already using that folder.');
      return;
    }
    if (res.hasExistingDb) {
      setPendingDbMove({ nextDir: res.selectedDir, hasExistingDb: true });
      return;
    }
    try {
      const nextCfg = await desktopApi.applyDbFolder({
        nextDir: res.selectedDir,
        mode: 'move_current',
      });
      setDesktopCfg(nextCfg);
      await loadStorageAndBackups();
      onShowSnack(`Database moved to ${nextCfg.dbDir}`);
    } catch (e) {
      onShowSnack(e instanceof Error ? e.message : String(e));
    }
  };

  const handleConfirmDbFolderChoice = async (
    mode: 'move_current' | 'use_existing'
  ) => {
    if (!desktopApi || !pendingDbMove) return;
    const nextDir = pendingDbMove.nextDir;
    setPendingDbMove(null);
    try {
      const nextCfg = await desktopApi.applyDbFolder({ nextDir, mode });
      setDesktopCfg(nextCfg);
      if (mode === 'use_existing') {
        await engine.reloadFromDisk();
        onRefresh();
      }
      await loadStorageAndBackups();
      onShowSnack(
        mode === 'use_existing'
          ? `Loaded existing database from ${nextCfg.dbDir}`
          : `Moved database to ${nextCfg.dbDir}`
      );
    } catch (e) {
      onShowSnack(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePickExportsFolder = async () => {
    if (!desktopApi) return;
    const res = await desktopApi.pickExportsFolder();
    if (res.canceled) return;
    setDesktopCfg(res.config);
    onShowSnack(`Exports folder set to ${res.config.exportsDir}`);
  };

  const snapshotCount = desktopApi ? diskBackups.length : autoBackups.length;

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="btn btn-sm" type="button" onClick={onBack}>
          <BackIcon size={16} /> Back
        </button>
        <div className="topbar-title">Settings</div>
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: savedNotice ? 'var(--status-paid)' : 'var(--ink-muted)',
          }}
        >
          {savedNotice ? 'Saved ✓' : 'Changes save automatically'}
        </span>
      </div>

      <div className="settings-scroll">
        <div className="settings-container">
          {/* Desktop Storage Folders */}
          {desktopApi && desktopCfg && (
            <div className="settings-card">
              <div className="settings-card-header">Storage Folders (Desktop App)</div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-label">Database Folder</div>
                  <div className="settings-desc" style={{ wordBreak: 'break-all' }}>
                    {desktopCfg.dbFilePath}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void desktopApi.openFolder(desktopCfg.dbDir)}
                  >
                    Open Folder
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handlePickDbFolder()}
                  >
                    Change Folder...
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-label">
                    Exports Folder (PDF, Excel Sheets, Slips)
                  </div>
                  <div className="settings-desc" style={{ wordBreak: 'break-all' }}>
                    {desktopCfg.exportsDir}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void desktopApi.openFolder(desktopCfg.exportsDir)
                    }
                  >
                    Open Folder
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handlePickExportsFolder()}
                  >
                    Change Folder...
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Store & Ordering */}
          <div className="settings-card">
            <div className="settings-card-header">Store & Ordering</div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Restaurant Name</div>
                <div className="settings-desc">
                  Printed at the top of slips, PDF reports, and the home screen.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="e.g. Bistro Cafe"
                  value={restaurantName}
                  onChange={(e) => setRestaurantName(e.target.value)}
                  onBlur={saveRestaurant}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveRestaurant();
                  }}
                />
                {restaurantName.trim() !== settings.restaurantName && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={saveRestaurant}
                  >
                    Save
                  </button>
                )}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Address &amp; Phone</div>
                <div className="settings-desc">
                  Optional store header details printed on thermal bills.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ width: 210 }}
                  placeholder="Address line"
                  value={restaurantAddress}
                  onChange={(e) => setRestaurantAddress(e.target.value)}
                  onBlur={() =>
                    void saveTextSetting(
                      'restaurant_address',
                      restaurantAddress,
                      settings.restaurantAddress
                    )
                  }
                />
                <input
                  className="input tabular"
                  style={{ width: 150 }}
                  placeholder="Phone #"
                  value={restaurantPhone}
                  onChange={(e) => setRestaurantPhone(e.target.value)}
                  onBlur={() =>
                    void saveTextSetting(
                      'restaurant_phone',
                      restaurantPhone,
                      settings.restaurantPhone
                    )
                  }
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">UPI ID (VPA) for Dynamic QR</div>
                <div className="settings-desc">
                  Shows a scannable amount-locked UPI QR on Payment modal &amp; unpaid customer slips.
                </div>
              </div>
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="e.g. bistro@okicici"
                value={upiVpa}
                onChange={(e) => setUpiVpa(e.target.value)}
                onBlur={() =>
                  void saveTextSetting('upi_vpa', upiVpa, settings.upiVpa)
                }
              />
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Receipt Footer Message</div>
                <div className="settings-desc">
                  Printed at the bottom of customer slips.
                </div>
              </div>
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="Thank you for dining with us!"
                value={slipFooter}
                onChange={(e) => setSlipFooter(e.target.value)}
                onBlur={() =>
                  void saveTextSetting(
                    'slip_footer',
                    slipFooter,
                    settings.slipFooter
                  )
                }
              />
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Currency Symbol</div>
                <div className="settings-desc">
                  Shown before dish prices, totals, and reports (1–3 characters).
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                {CURRENCY_PRESETS.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    className={`chip ${settings.currencySymbol === sym ? 'chip-active' : ''}`}
                    style={{ minHeight: 36, padding: '4px 12px' }}
                    onClick={() => void applyCurrency(sym)}
                  >
                    {sym}
                  </button>
                ))}
                <input
                  className="input tabular"
                  style={{ width: 68, textAlign: 'center' }}
                  maxLength={3}
                  aria-label="Custom currency symbol"
                  value={currencySymbol}
                  onChange={(e) => setCurrencySymbol(e.target.value)}
                  onBlur={() => void applyCurrency(currencySymbol)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void applyCurrency(currencySymbol);
                  }}
                />
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Ask for Table Numbers</div>
                <div className="settings-desc">
                  Show the table number field on dine-in orders (takeaway stays optional).
                </div>
              </div>
              <ToggleSwitch
                checked={settings.tableNumberEnabled}
                label="Ask for table numbers"
                onChange={async (checked) => {
                  await repo.setSetting(
                    'table_number_enabled',
                    checked ? '1' : '0'
                  );
                  onRefresh();
                  flashSaved();
                }}
              />
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Order Ticket Numbering</div>
                <div className="settings-desc">
                  Next new order will be <strong className="tabular">#{settings.nextOrderNumber}</strong>.
                  Reset back to #1 at the start of a new shift or day if desired.
                </div>
              </div>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setConfirmReset(true)}
              >
                Reset to #1
              </button>
            </div>
          </div>

          {/* Slips & Exports */}
          <div className="settings-card">
            <div className="settings-card-header">Receipts &amp; Exports</div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Menu Export / Import</div>
                <div className="settings-desc">
                  Save your categories, dishes, prices, and extras as JSON, or import a saved menu.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={handleExportMenu}
                >
                  Export Menu
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => menuFileInputRef.current?.click()}
                >
                  Import Menu
                </button>
              </div>
              <input
                ref={menuFileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportMenuFile(e)}
              />
            </div>

            <div className="settings-row-col">
              <div>
                <div className="settings-label">Thermal Receipt Paper Width</div>
                <div className="settings-desc">
                  Match the roll size installed in your thermal printer.
                </div>
              </div>
              <div className="choice-grid">
                {(
                  [
                    {
                      width: 58,
                      title: '58mm Roll',
                      sub: 'Compact thermal paper (~32 chars/line)',
                    },
                    {
                      width: 80,
                      title: '80mm Roll',
                      sub: 'Standard POS receipt (~48 chars/line)',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.width}
                    type="button"
                    className={`choice-card ${settings.slipPaperWidthMm === opt.width ? 'choice-card-active' : ''}`}
                    onClick={async () => {
                      await repo.setSetting(
                        'slip_paper_width_mm',
                        String(opt.width)
                      );
                      onRefresh();
                      flashSaved();
                    }}
                  >
                    <strong style={{ fontSize: 15, color: 'var(--ink)' }}>
                      {opt.title}
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      {opt.sub}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Menu Export / Import</div>
                <div className="settings-desc">
                  Save your categories, dishes, prices, and extras as JSON, or import a saved menu.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={handleExportMenu}
                >
                  Export Menu
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => menuFileInputRef.current?.click()}
                >
                  Import Menu
                </button>
              </div>
              <input
                ref={menuFileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportMenuFile(e)}
              />
            </div>

            <div className="settings-row-col">
              <div>
                <div className="settings-label">Default Export Format</div>
                <div className="settings-desc">
                  Pre-selected format when opening the Export screen.
                </div>
              </div>
              <div className="choice-grid">
                {(
                  [
                    {
                      fmt: 'pdf',
                      title: 'PDF Report',
                      sub: 'Clean printable summary with tables & slips',
                    },
                    {
                      fmt: 'xlsx',
                      title: 'Excel (.xlsx)',
                      sub: 'Multi-sheet workbook for accounting',
                    },
                    {
                      fmt: 'csv',
                      title: 'CSV Table',
                      sub: 'Raw comma-separated order rows',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.fmt}
                    type="button"
                    className={`choice-card ${settings.defaultExportFormat === opt.fmt ? 'choice-card-active' : ''}`}
                    onClick={async () => {
                      await repo.setSetting(
                        'default_export_format',
                        opt.fmt as ExportFormat
                      );
                      onRefresh();
                      flashSaved();
                    }}
                  >
                    <strong style={{ fontSize: 15, color: 'var(--ink)' }}>
                      {opt.title}
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      {opt.sub}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Day Close & Reminders */}
          <div className="settings-card">
            <div className="settings-card-header">Day Close & Reminders</div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Evening Day-Close Reminder</div>
                <div className="settings-desc">
                  Show a gentle reminder banner when today has unclosed settled orders.
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoCloseNudgeEnabled}
                label="Evening day-close reminder"
                onChange={async (checked) => {
                  await repo.setSetting(
                    'auto_close_nudge_enabled',
                    checked ? '1' : '0'
                  );
                  onRefresh();
                  flashSaved();
                }}
              />
            </div>

            <div
              className="settings-row"
              style={{ opacity: settings.autoCloseNudgeEnabled ? 1 : 0.55 }}
            >
              <div className="settings-row-info">
                <div className="settings-label">Reminder Time</div>
                <div className="settings-desc">
                  Time of day to remind you to export and close finished orders.
                </div>
              </div>
              <input
                type="time"
                className="input tabular"
                disabled={!settings.autoCloseNudgeEnabled}
                value={settings.autoCloseNudgeTime}
                onChange={async (e) => {
                  if (!e.target.value) return;
                  await repo.setSetting('auto_close_nudge_time', e.target.value);
                  onRefresh();
                  flashSaved();
                }}
              />
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Close Current Day</div>
                <div className="settings-desc">
                  Save the day&apos;s Excel report + backup checkpoint and archive settled orders.
                </div>
              </div>
              <button
                className="btn btn-primary btn-sm"
                type="button"
                onClick={() => setShowDayClose(true)}
              >
                Open Day Close
              </button>
            </div>
          </div>

          {/* Backups & Data Safety */}
          <div className="settings-card">
            <div className="settings-card-header">Backups & Data Safety</div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Save Backup Copy</div>
                <div className="settings-desc">
                  Save a full snapshot of orders, payments, and menu items (.db file).
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => void saveSnapshotNow()}
                >
                  Save Snapshot
                </button>
                <button className="btn btn-sm" type="button" onClick={backupDb}>
                  Download .db
                </button>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Import / Restore from .db File</div>
                <div className="settings-desc">
                  Load a backup file from Chrome or another PC. Validates integrity first.
                </div>
              </div>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose .db File
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".db,.sqlite,.sqlite3"
                style={{ display: 'none' }}
                onChange={handleRestoreFile}
              />
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">Menu Export / Import</div>
                <div className="settings-desc">
                  Save your categories, dishes, prices, and extras as JSON, or import a saved menu.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={handleExportMenu}
                >
                  Export Menu
                </button>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => menuFileInputRef.current?.click()}
                >
                  Import Menu
                </button>
              </div>
              <input
                ref={menuFileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportMenuFile(e)}
              />
            </div>

            <div className="settings-row-col">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div className="settings-row-info">
                  <div className="settings-label">
                    {desktopApi ? 'Disk Backups' : 'Automatic Browser Snapshots'} ({snapshotCount})
                  </div>
                  <div className="settings-desc">
                    Last auto-backup:{' '}
                    {settings.lastAutoBackupAt
                      ? formatLocalDateTime(settings.lastAutoBackupAt)
                      : 'Never'}
                  </div>
                </div>
                {snapshotCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setShowSnapshots((v) => !v)}
                  >
                    {showSnapshots ? 'Hide backups' : 'View backups'}
                  </button>
                )}
              </div>

              {showSnapshots && desktopApi && diskBackups.length > 0 && (
                <div
                  style={{
                    border: '1px solid var(--divider)',
                    borderRadius: 4,
                    background: 'var(--bg)',
                  }}
                >
                  {diskBackups.map((db) => (
                    <div
                      key={db.filePath}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--divider)',
                        fontSize: 13,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600 }}>{db.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {formatLocalDateTime(db.createdAt)} ·{' '}
                          {Math.round(db.sizeBytes / 1024)} KB
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={async () => {
                          const bytes = await desktopApi.readDiskBackup(
                            db.filePath
                          );
                          if (!engine.validateExternalDb(bytes)) {
                            onShowSnack('Backup failed integrity check.');
                            return;
                          }
                          setPendingRestoreBytes(new Uint8Array(bytes));
                        }}
                      >
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {showSnapshots && !desktopApi && autoBackups.length > 0 && (
                <div
                  style={{
                    border: '1px solid var(--divider)',
                    borderRadius: 4,
                    background: 'var(--bg)',
                  }}
                >
                  {autoBackups.map((ab) => (
                    <div
                      key={ab.name}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--divider)',
                        fontSize: 13,
                      }}
                    >
                      <span className="tabular">
                        {formatLocalDateTime(ab.createdAt)} ·{' '}
                        {Math.round(ab.bytes.byteLength / 1024)} KB
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => {
                            downloadBlob(
                              ab.bytes,
                              ab.name.endsWith('.db') ? ab.name : `${ab.name}.db`,
                              'application/octet-stream'
                            );
                            onShowSnack(`Downloaded ${ab.name}`);
                          }}
                        >
                          Download
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => {
                            if (!engine.validateExternalDb(ab.bytes)) {
                              onShowSnack('Snapshot failed integrity check.');
                              return;
                            }
                            setPendingRestoreBytes(ab.bytes);
                          }}
                        >
                          Restore
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* App Updates & Version */}
          <div className="settings-card">
            <div className="settings-card-header">App Updates & Version</div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-label">
                  Bistro v{desktopCfg?.appVersion ?? getRuntimeAppVersion()}
                </div>
                <div className="settings-desc">
                  Database schema v{engine.schemaVersion} · Future updates take an automatic Pre-Update backup before migrating.
                </div>
              </div>
              {desktopApi && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void desktopApi.runInstallerFile()}
                >
                  Install Update (.exe)...
                </button>
              )}
            </div>

            {desktopApi && desktopCfg && (
              <>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-label">Update Server URL (Optional)</div>
                    <div className="settings-desc">
                      Optional URL hosting <code>latest.yml</code> + Setup <code>.exe</code> for 1-click online checks.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ width: 220 }}
                      placeholder="https://example.com/bistro-updates"
                      value={feedUrlInput}
                      onChange={(e) => setFeedUrlInput(e.target.value)}
                      onBlur={async () => {
                        const cfg = await desktopApi.setUpdateSettings({
                          updateFeedUrl: feedUrlInput,
                        });
                        setDesktopCfg(cfg);
                        flashSaved();
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={
                        updateStatus.state === 'checking' ||
                        updateStatus.state === 'downloading'
                      }
                      onClick={() => void desktopApi.checkForUpdates()}
                    >
                      {updateStatus.state === 'checking'
                        ? 'Checking...'
                        : 'Check Online'}
                    </button>
                  </div>
                </div>

                {updateStatus.state !== 'idle' && (
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-label">Update Status</div>
                      <div className="settings-desc">
                        {updateStatus.state === 'checking' && 'Checking for updates...'}
                        {updateStatus.state === 'not-available' &&
                          `Up to date (v${updateStatus.version ?? desktopCfg.appVersion}).`}
                        {updateStatus.state === 'available' &&
                          `New version v${updateStatus.version} is available!`}
                        {updateStatus.state === 'downloading' &&
                          `Downloading update: ${updateStatus.percent}%`}
                        {updateStatus.state === 'downloaded' &&
                          `v${updateStatus.version} is ready to install.`}
                        {updateStatus.state === 'no-feed' && updateStatus.message}
                        {updateStatus.state === 'error' && updateStatus.message}
                      </div>
                    </div>
                    {updateStatus.state === 'available' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void desktopApi.downloadUpdate()}
                      >
                        Download Update
                      </button>
                    )}
                    {updateStatus.state === 'downloaded' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void desktopApi.installUpdate()}
                      >
                        Restart & Install
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 12,
              color: 'var(--ink-muted)',
              padding: '0 4px',
            }}
          >
            <span>
              {desktopApi
                ? 'All bills and exports are stored directly in your chosen folders.'
                : 'All data stays stored locally in this browser.'}
            </span>
            <span className="tabular">
              Version {desktopCfg?.appVersion ?? getRuntimeAppVersion()}
            </span>
          </div>
        </div>
      </div>

      {pendingDbMove && (
        <div className="modal-backdrop" onClick={() => setPendingDbMove(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>
              Folder already contains bistro.db
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 14 }}>
              <code>{pendingDbMove.nextDir}</code> already has an existing{' '}
              <code>bistro.db</code> file. What would you like to do?
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleConfirmDbFolderChoice('use_existing')}
              >
                Load Existing Database From This Folder
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void handleConfirmDbFolderChoice('move_current')}
              >
                Copy My Current Database Here (Safely backs up old copy first)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setPendingDbMove(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showDayClose && (
        <DayCloseModal
          repo={repo}
          onUpdated={onRefresh}
          onClose={() => setShowDayClose(false)}
        />
      )}

      {confirmReset && (
        <ConfirmModal
          title="Reset order counter"
          message="Sets next order number back to #1. Existing orders keep their numbers, which may repeat across days."
          confirmLabel="Reset to #1"
          danger
          onConfirm={async () => {
            setConfirmReset(false);
            await repo.resetOrderCounter();
            onRefresh();
            onShowSnack('Order counter reset to #1.');
          }}
          onClose={() => setConfirmReset(false)}
        />
      )}

      {pendingRestoreBytes && (
        <ConfirmModal
          title="Restore database"
          message="Replace current database with selected backup. This overwrites current data."
          confirmLabel="Restore"
          danger
          onConfirm={async () => {
            const bytes = pendingRestoreBytes;
            setPendingRestoreBytes(null);
            await engine.restoreFromBytes(bytes);
            setRestartRequired(true);
          }}
          onClose={() => setPendingRestoreBytes(null)}
        />
      )}

      {restartRequired && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>
              Restart to apply
            </div>
            <div style={{ fontSize: 14, color: 'var(--ink-muted)', marginBottom: 14 }}>
              Database restored. Reload now to apply.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-primary"
                onClick={() => window.location.reload()}
              >
                Reload now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
