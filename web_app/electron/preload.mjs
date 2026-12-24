import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('bistroDesktop', {
  isDesktop: true,
  getStorageConfig: () => ipcRenderer.invoke('bistro:getStorageConfig'),
  pickDbFolder: () => ipcRenderer.invoke('bistro:pickDbFolder'),
  applyDbFolder: (args) => ipcRenderer.invoke('bistro:applyDbFolder', args),
  pickExportsFolder: () => ipcRenderer.invoke('bistro:pickExportsFolder'),
  openFolder: (targetPath) => ipcRenderer.invoke('bistro:openFolder', targetPath),
  readDb: () => ipcRenderer.invoke('bistro:readDb'),
  writeDb: (bytes) => ipcRenderer.invoke('bistro:writeDb', bytes),
  saveBackupSnapshot: (args) => ipcRenderer.invoke('bistro:saveBackupSnapshot', args),
  listDiskBackups: () => ipcRenderer.invoke('bistro:listDiskBackups'),
  readDiskBackup: (filePath) => ipcRenderer.invoke('bistro:readDiskBackup', filePath),
  saveExportFile: (args) => ipcRenderer.invoke('bistro:saveExportFile', args),
  listPrinters: () => ipcRenderer.invoke('bistro:listPrinters'),
  printSlipHtml: (args) => ipcRenderer.invoke('bistro:printSlipHtml', args),
  printEscPos: (args) => ipcRenderer.invoke('bistro:printEscPos', args),
  testPrinter: (args) => ipcRenderer.invoke('bistro:testPrinter', args),
  getUpdateStatus: () => ipcRenderer.invoke('bistro:getUpdateStatus'),
  setUpdateSettings: (args) => ipcRenderer.invoke('bistro:setUpdateSettings', args),
  checkForUpdates: () => ipcRenderer.invoke('bistro:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('bistro:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('bistro:installUpdate'),
  runInstallerFile: () => ipcRenderer.invoke('bistro:runInstallerFile'),
  onUpdateStatus: (cb) => {
    const handler = (_ev, status) => cb(status);
    ipcRenderer.on('bistro:update-status', handler);
    return () => ipcRenderer.removeListener('bistro:update-status', handler);
  },
  onFlushRequest: (cb) => {
    const handler = async () => {
      try {
        await cb();
      } finally {
        ipcRenderer.send('bistro:flush-done');
      }
    };
    ipcRenderer.on('bistro:flush-request', handler);
    return () => ipcRenderer.removeListener('bistro:flush-request', handler);
  },
});
