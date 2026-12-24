import electronUpdaterPkg from 'electron-updater';

const { autoUpdater } = electronUpdaterPkg;

export function createUpdaterController({
  app,
  getWindow,
  getConfig,
  beforeQuitInstall,
}) {
  let currentStatus = { state: 'idle' };

  const emitStatus = (next) => {
    currentStatus = next;
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('bistro:update-status', next);
    }
  };

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    emitStatus({ state: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    emitStatus({
      state: 'available',
      version: info?.version ?? '',
      releaseName: info?.releaseName ?? '',
    });
  });

  autoUpdater.on('update-not-available', () => {
    emitStatus({ state: 'not-available', version: app.getVersion() });
  });

  autoUpdater.on('download-progress', (prog) => {
    emitStatus({
      state: 'downloading',
      percent: Math.round(Number(prog?.percent ?? 0)),
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    emitStatus({
      state: 'downloaded',
      version: info?.version ?? '',
    });
  });

  autoUpdater.on('error', (err) => {
    emitStatus({
      state: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  });

  const applyFeedFromConfig = () => {
    const cfg = getConfig();
    const url = (cfg.updateFeedUrl || '').trim();
    if (!url) return false;
    autoUpdater.setFeedURL({ provider: 'generic', url });
    return true;
  };

  return {
    getStatus: () => currentStatus,

    checkForUpdates: async () => {
      if (!app.isPackaged) {
        const msg =
          'Running in development mode. Packaged Windows Setup (.exe) builds support both manual .exe upgrades and update URLs.';
        emitStatus({ state: 'no-feed', message: msg });
        return currentStatus;
      }
      const hasFeed = applyFeedFromConfig();
      if (!hasFeed) {
        const msg =
          'No automatic update server URL set. To update, run a newer Bistro-Setup.exe installer or configure an Update Feed URL below.';
        emitStatus({ state: 'no-feed', message: msg });
        return currentStatus;
      }
      await autoUpdater.checkForUpdates();
      return currentStatus;
    },

    downloadUpdate: async () => {
      if (!app.isPackaged) return currentStatus;
      await autoUpdater.downloadUpdate();
      return currentStatus;
    },

    installUpdate: async () => {
      if (!app.isPackaged) return;
      if (beforeQuitInstall) await beforeQuitInstall();
      autoUpdater.quitAndInstall(false, true);
    },
  };
}
