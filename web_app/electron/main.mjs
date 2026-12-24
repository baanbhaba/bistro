import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  BACKUPS_SUBDIR,
  copyOrSwitchDbFolder,
  DB_BACKUP_FILENAME,
  DB_FILENAME,
  ensureDir,
  isValidSqliteBytes,
  listDiskBackups,
  loadConfig,
  resolveUniqueFilePath,
  saveConfig,
  saveDiskBackup,
  writeFileAtomic,
} from './storageHelpers.mjs';
import {
  buildEscPosSlipBytes,
  buildEscPosTestBytes,
  sendEscPosTcp,
} from './escpos.mjs';
import { createUpdaterController } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let readyToClose = false;

const getConfigPath = () => path.join(app.getPath('userData'), 'config.json');
const getDefaultDbDir = () => path.join(app.getPath('documents'), 'Bistro', 'Database');
const getDefaultExportsDir = () =>
  path.join(app.getPath('documents'), 'Bistro', 'Exports');

const readAppConfig = () =>
  loadConfig(getConfigPath(), getDefaultDbDir(), getDefaultExportsDir());

const buildStorageInfo = () => {
  const cfg = readAppConfig();
  ensureDir(cfg.dbDir);
  ensureDir(cfg.exportsDir);
  const dbFilePath = path.join(cfg.dbDir, DB_FILENAME);
  const dbExists = fs.existsSync(dbFilePath);
  const backups = listDiskBackups(cfg.dbDir);
  return {
    isDesktop: true,
    appVersion: app.getVersion(),
    dbDir: cfg.dbDir,
    exportsDir: cfg.exportsDir,
    dbFilePath,
    configPath: getConfigPath(),
    dbExists,
    backupCount: backups.length,
    autoCheckUpdates: cfg.autoCheckUpdates,
    updateFeedUrl: cfg.updateFeedUrl,
  };
};

const flushRendererBeforeClose = () =>
  new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = setTimeout(finish, 1500);
    ipcMain.once('bistro:flush-done', () => {
      clearTimeout(timer);
      finish();
    });
    mainWindow.webContents.send('bistro:flush-request');
  });

const updater = createUpdaterController({
  app,
  getWindow: () => mainWindow,
  getConfig: readAppConfig,
  beforeQuitInstall: async () => {
    readyToClose = true;
    await flushRendererBeforeClose();
  },
});

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Bistro POS',
    icon: path.join(__dirname, '../build/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.on('close', (e) => {
    if (readyToClose) return;
    e.preventDefault();
    void flushRendererBeforeClose().then(() => {
      readyToClose = true;
      win.close();
    });
  });

  const devUrl = process.env.ELECTRON_START_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow = win;
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  buildStorageInfo();

  ipcMain.handle('bistro:getStorageConfig', () => buildStorageInfo());

  ipcMain.handle('bistro:pickDbFolder', async () => {
    const cfg = readAppConfig();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Database Folder',
      defaultPath: cfg.dbDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, selectedDir: null, hasExistingDb: false };
    }
    const selectedDir = res.filePaths[0];
    const hasExistingDb = fs.existsSync(path.join(selectedDir, DB_FILENAME));
    return { canceled: false, selectedDir, hasExistingDb };
  });

  ipcMain.handle('bistro:applyDbFolder', (_ev, { nextDir, mode }) => {
    const cfg = readAppConfig();
    copyOrSwitchDbFolder(cfg.dbDir, nextDir, mode);
    saveConfig(getConfigPath(), { ...cfg, dbDir: nextDir });
    return buildStorageInfo();
  });

  ipcMain.handle('bistro:pickExportsFolder', async () => {
    const cfg = readAppConfig();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Exports Folder (PDF, Excel, Slips)',
      defaultPath: cfg.exportsDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, config: buildStorageInfo() };
    }
    const nextDir = res.filePaths[0];
    ensureDir(nextDir);
    saveConfig(getConfigPath(), { ...cfg, exportsDir: nextDir });
    return { canceled: false, config: buildStorageInfo() };
  });

  ipcMain.handle('bistro:openFolder', async (_ev, targetPath) => {
    const cfg = readAppConfig();
    const dir = targetPath || cfg.exportsDir;
    ensureDir(dir);
    await shell.openPath(dir);
    return true;
  });

  ipcMain.handle('bistro:readDb', () => {
    const cfg = readAppConfig();
    const mainPath = path.join(cfg.dbDir, DB_FILENAME);
    if (fs.existsSync(mainPath)) {
      const bytes = fs.readFileSync(mainPath);
      if (isValidSqliteBytes(bytes)) {
        return { bytes: new Uint8Array(bytes), recoveredFromBak: false };
      }
      const bakPath = path.join(cfg.dbDir, DB_BACKUP_FILENAME);
      if (fs.existsSync(bakPath)) {
        const bakBytes = fs.readFileSync(bakPath);
        if (isValidSqliteBytes(bakBytes)) {
          writeFileAtomic(mainPath, bakBytes, { requireSqlite: true });
          return { bytes: new Uint8Array(bakBytes), recoveredFromBak: true };
        }
      }
    }
    return { bytes: null, recoveredFromBak: false };
  });

  ipcMain.handle('bistro:writeDb', (_ev, bytes) => {
    const cfg = readAppConfig();
    const mainPath = path.join(cfg.dbDir, DB_FILENAME);
    const bakPath = path.join(cfg.dbDir, DB_BACKUP_FILENAME);
    writeFileAtomic(mainPath, Buffer.from(bytes), {
      bakPath,
      requireSqlite: true,
    });
    return true;
  });

  ipcMain.handle(
    'bistro:saveBackupSnapshot',
    (_ev, { fileName, bytes, keepAutoCount }) => {
      const cfg = readAppConfig();
      const savedPath = saveDiskBackup(
        cfg.dbDir,
        fileName,
        Buffer.from(bytes),
        keepAutoCount ?? 30
      );
      return { savedPath };
    }
  );

  ipcMain.handle('bistro:listDiskBackups', () => {
    const cfg = readAppConfig();
    return listDiskBackups(cfg.dbDir);
  });

  ipcMain.handle('bistro:readDiskBackup', (_ev, filePath) => {
    const cfg = readAppConfig();
    const backupsDir = path.resolve(path.join(cfg.dbDir, BACKUPS_SUBDIR));
    const resolved = path.resolve(String(filePath));
    if (!resolved.startsWith(backupsDir + path.sep)) {
      throw new Error('Access outside backups folder is denied.');
    }
    const bytes = fs.readFileSync(resolved);
    if (!isValidSqliteBytes(bytes)) {
      throw new Error('Backup file failed SQLite validation.');
    }
    return new Uint8Array(bytes);
  });

  ipcMain.handle(
    'bistro:saveExportFile',
    async (_ev, { subParts, fileName, bytes, promptSaveAs }) => {
      const cfg = readAppConfig();
      ensureDir(cfg.exportsDir);
      let targetPath = resolveUniqueFilePath(
        cfg.exportsDir,
        subParts ?? [],
        fileName
      );
      if (promptSaveAs) {
        const res = await dialog.showSaveDialog(mainWindow, {
          title: 'Save Export File',
          defaultPath: targetPath,
        });
        if (res.canceled || !res.filePath) {
          return { canceled: true, filePath: null, folderPath: null };
        }
        targetPath = res.filePath;
      }
      writeFileAtomic(targetPath, Buffer.from(bytes));
      return {
        canceled: false,
        filePath: targetPath,
        folderPath: path.dirname(targetPath),
      };
    }
  );

  const printHtmlJob = async ({ html, deviceName = '', silent = false }) => {
    const printWin = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
      },
    });
    try {
      await printWin.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(String(html))}`
      );
      await new Promise((resolve, reject) => {
        const opts = {
          silent: Boolean(silent && deviceName),
          printBackground: true,
          margins: { marginType: 'none' },
        };
        if (deviceName && String(deviceName).trim()) {
          opts.deviceName = String(deviceName).trim();
        }
        printWin.webContents.print(opts, (success, failureReason) => {
          if (!success && failureReason && failureReason !== 'cancelled') {
            reject(new Error(failureReason));
            return;
          }
          resolve(success);
        });
      });
      return true;
    } finally {
      if (!printWin.isDestroyed()) printWin.close();
    }
  };

  ipcMain.handle('bistro:listPrinters', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const list = await mainWindow.webContents.getPrintersAsync();
    return list.map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: Boolean(p.isDefault),
      status: Number(p.status ?? 0),
    }));
  });

  ipcMain.handle('bistro:printSlipHtml', async (_ev, args) => {
    return printHtmlJob(args ?? {});
  });

  ipcMain.handle(
    'bistro:printEscPos',
    async (_ev, { host, port, slipPayload }) => {
      const bytes = buildEscPosSlipBytes(slipPayload);
      return sendEscPosTcp({ host, port, bytes });
    }
  );

  ipcMain.handle('bistro:testPrinter', async (_ev, args) => {
    const {
      mode = 'os_dialog',
      deviceName = '',
      host = '',
      port = 9100,
      paperWidthMm = 80,
      autoCut = true,
      restaurantName = 'Bistro POS',
      testHtml = '',
    } = args ?? {};

    if (mode === 'network_escpos') {
      const bytes = buildEscPosTestBytes({
        paperWidthMm,
        restaurantName,
        autoCut,
      });
      return sendEscPosTcp({ host, port, bytes });
    }

    return printHtmlJob({
      html: testHtml,
      deviceName: mode === 'os_device' ? deviceName : '',
      silent: mode === 'os_device' && Boolean(deviceName),
    });
  });

  ipcMain.handle('bistro:getUpdateStatus', () => updater.getStatus());
  ipcMain.handle(
    'bistro:setUpdateSettings',
    (_ev, { autoCheckUpdates, updateFeedUrl }) => {
      const cfg = readAppConfig();
      const next = {
        ...cfg,
        autoCheckUpdates:
          autoCheckUpdates !== undefined
            ? Boolean(autoCheckUpdates)
            : cfg.autoCheckUpdates,
        updateFeedUrl:
          updateFeedUrl !== undefined
            ? String(updateFeedUrl).trim()
            : cfg.updateFeedUrl,
      };
      saveConfig(getConfigPath(), next);
      return buildStorageInfo();
    }
  );
  ipcMain.handle('bistro:checkForUpdates', () => updater.checkForUpdates());
  ipcMain.handle('bistro:downloadUpdate', () => updater.downloadUpdate());
  ipcMain.handle('bistro:installUpdate', () => updater.installUpdate());
  ipcMain.handle('bistro:runInstallerFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Newer Bistro Setup Installer (.exe)',
      filters: [{ name: 'Windows Installer', extensions: ['exe'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const exePath = res.filePaths[0];
    await flushRendererBeforeClose();
    const errMsg = await shell.openPath(exePath);
    if (errMsg) throw new Error(errMsg);
    readyToClose = true;
    app.quit();
    return { canceled: false, exePath };
  });

  createMainWindow();

  const cfg = readAppConfig();
  if (cfg.autoCheckUpdates && cfg.updateFeedUrl) {
    setTimeout(() => {
      void updater.checkForUpdates();
    }, 3000);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
