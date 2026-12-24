/// <reference types="vite/client" />

export interface DesktopStorageConfig {
  isDesktop: boolean;
  appVersion: string;
  dbDir: string;
  exportsDir: string;
  dbFilePath: string;
  configPath: string;
  dbExists: boolean;
  backupCount: number;
  autoCheckUpdates: boolean;
  updateFeedUrl: string;
}

export interface DiskBackupEntry {
  name: string;
  filePath: string;
  createdAt: string;
  sizeBytes: number;
}

export interface DesktopPrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  status: number;
}

export interface EscPosSlipPayload {
  paperWidthMm: 58 | 80;
  hidePrices?: boolean;
  autoCut?: boolean;
  restaurantName?: string;
  restaurantAddress?: string;
  restaurantPhone?: string;
  slipCode: string;
  orderTypeBanner: string;
  timestampText?: string;
  guestText?: string;
  billNotes?: string;
  items: Array<{
    qty: number;
    name: string;
    amountText?: string;
    extras?: string[];
    notes?: string;
  }>;
  subtotalText?: string;
  discountLabel?: string;
  discountText?: string;
  extraChargeLabel?: string;
  extraChargeText?: string;
  totalText?: string;
  payments?: Array<{ label: string; amountText: string }>;
  statusLabel?: string;
  upiUri?: string;
  remainingText?: string;
  footerText?: string;
}

export type DesktopUpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string; releaseName?: string }
  | { state: 'not-available'; version?: string }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'no-feed'; message: string }
  | { state: 'error'; message: string };

export interface BistroDesktopApi {
  isDesktop: boolean;
  getStorageConfig: () => Promise<DesktopStorageConfig>;
  pickDbFolder: () => Promise<{
    canceled: boolean;
    selectedDir: string | null;
    hasExistingDb: boolean;
  }>;
  applyDbFolder: (args: {
    nextDir: string;
    mode: 'move_current' | 'use_existing';
  }) => Promise<DesktopStorageConfig>;
  pickExportsFolder: () => Promise<{
    canceled: boolean;
    config: DesktopStorageConfig;
  }>;
  openFolder: (targetPath?: string) => Promise<boolean>;
  readDb: () => Promise<{
    bytes: Uint8Array | null;
    recoveredFromBak: boolean;
  }>;
  writeDb: (bytes: Uint8Array) => Promise<boolean>;
  saveBackupSnapshot: (args: {
    fileName: string;
    bytes: Uint8Array;
    keepAutoCount?: number;
  }) => Promise<{ savedPath: string }>;
  listDiskBackups: () => Promise<DiskBackupEntry[]>;
  readDiskBackup: (filePath: string) => Promise<Uint8Array>;
  saveExportFile: (args: {
    subParts: string[];
    fileName: string;
    bytes: Uint8Array;
    promptSaveAs?: boolean;
  }) => Promise<{
    canceled: boolean;
    filePath: string | null;
    folderPath: string | null;
  }>;
  listPrinters: () => Promise<DesktopPrinterInfo[]>;
  printSlipHtml: (args: {
    html: string;
    paperWidthMm?: number;
    deviceName?: string;
    silent?: boolean;
  }) => Promise<boolean>;
  printEscPos: (args: {
    host: string;
    port: number;
    slipPayload: EscPosSlipPayload;
  }) => Promise<boolean>;
  testPrinter: (args: {
    mode: 'os_dialog' | 'os_device' | 'network_escpos';
    deviceName?: string;
    host?: string;
    port?: number;
    paperWidthMm?: 58 | 80;
    autoCut?: boolean;
    restaurantName?: string;
    testHtml?: string;
  }) => Promise<boolean>;
  getUpdateStatus: () => Promise<DesktopUpdateStatus>;
  setUpdateSettings: (args: {
    autoCheckUpdates?: boolean;
    updateFeedUrl?: string;
  }) => Promise<DesktopStorageConfig>;
  checkForUpdates: () => Promise<DesktopUpdateStatus>;
  downloadUpdate: () => Promise<DesktopUpdateStatus>;
  installUpdate: () => Promise<void>;
  runInstallerFile: () => Promise<{ canceled: boolean; exePath?: string }>;
  onUpdateStatus: (cb: (status: DesktopUpdateStatus) => void) => () => void;
  onFlushRequest: (cb: () => Promise<void> | void) => () => void;
}

declare global {
  const __APP_VERSION__: string;

  interface Window {
    bistroDesktop?: BistroDesktopApi;
  }
}
