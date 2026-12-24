import fs from 'node:fs';
import path from 'node:path';

export const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');
export const DB_FILENAME = 'bistro.db';
export const DB_BACKUP_FILENAME = 'bistro.db.bak';
export const BACKUPS_SUBDIR = 'Backups';

export function isValidSqliteBytes(bytes) {
  if (!bytes) return false;
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.byteLength < 100) return false;
  return buf.subarray(0, SQLITE_HEADER.byteLength).equals(SQLITE_HEADER);
}

export function sanitizeSegment(raw, fallback = 'File') {
  const cleaned = String(raw ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned || fallback;
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function loadConfig(configPath, defaultDbDir, defaultExportsDir) {
  const fallback = {
    dbDir: defaultDbDir,
    exportsDir: defaultExportsDir,
    autoCheckUpdates: false,
    updateFeedUrl: '',
  };
  try {
    if (!fs.existsSync(configPath)) {
      saveConfig(configPath, fallback);
      return fallback;
    }
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const next = {
      dbDir:
        typeof raw?.dbDir === 'string' && raw.dbDir.trim()
          ? raw.dbDir
          : defaultDbDir,
      exportsDir:
        typeof raw?.exportsDir === 'string' && raw.exportsDir.trim()
          ? raw.exportsDir
          : defaultExportsDir,
      autoCheckUpdates: Boolean(raw?.autoCheckUpdates),
      updateFeedUrl:
        typeof raw?.updateFeedUrl === 'string' ? raw.updateFeedUrl.trim() : '',
    };
    return next;
  } catch {
    saveConfig(configPath, fallback);
    return fallback;
  }
}

export function saveConfig(configPath, config) {
  ensureDir(path.dirname(configPath));
  const tmpPath = `${configPath}.tmp`;
  const payload = Buffer.from(JSON.stringify(config, null, 2), 'utf8');
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, payload);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, configPath);
}

export function writeFileAtomic(targetPath, bytes, options = {}) {
  const { bakPath = null, requireSqlite = false } = options;
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (requireSqlite && !isValidSqliteBytes(buf)) {
    throw new Error('Refusing to save invalid or corrupt SQLite payload.');
  }
  ensureDir(path.dirname(targetPath));

  if (bakPath && fs.existsSync(targetPath)) {
    const stat = fs.statSync(targetPath);
    if (stat.size > 0) {
      const bakTmp = `${bakPath}.tmp`;
      fs.copyFileSync(targetPath, bakTmp);
      fs.renameSync(bakTmp, bakPath);
    }
  }

  const tmpPath = `${targetPath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

export function resolveUniqueFilePath(baseDir, subParts, fileName) {
  const cleanSubs = (subParts ?? [])
    .map((p) => sanitizeSegment(p, ''))
    .filter(Boolean);
  const targetDir = cleanSubs.length > 0 ? path.join(baseDir, ...cleanSubs) : baseDir;
  ensureDir(targetDir);

  const rawName = sanitizeSegment(fileName, 'Export');
  const ext = path.extname(rawName);
  const stem = ext ? rawName.slice(0, -ext.length) : rawName;

  let candidate = path.join(targetDir, `${stem}${ext}`);
  let idx = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(targetDir, `${stem}_${idx}${ext}`);
    idx++;
  }
  return candidate;
}

export function saveDiskBackup(dbDir, fileName, bytes, keepAutoCount = 30) {
  if (!isValidSqliteBytes(bytes)) {
    throw new Error('Backup rejected: invalid SQLite payload.');
  }
  const backupsDir = path.join(dbDir, BACKUPS_SUBDIR);
  const targetPath = resolveUniqueFilePath(backupsDir, [], fileName);
  writeFileAtomic(targetPath, bytes, { requireSqlite: true });

  // Rotate only rolling Auto-Backup_* snapshots; keep Pre-Update / Day-Close / Manual backups intact.
  const limit = Math.max(5, Number(keepAutoCount) || 30);
  const autoFiles = fs
    .readdirSync(backupsDir)
    .filter((f) => f.startsWith('Auto-Backup_') && f.endsWith('.db'))
    .map((f) => {
      const fp = path.join(backupsDir, f);
      return { name: f, path: fp, mtimeMs: fs.statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const old of autoFiles.slice(limit)) {
    try {
      fs.unlinkSync(old.path);
    } catch {
      // ignore unlink error
    }
  }
  return targetPath;
}

export function listDiskBackups(dbDir) {
  const backupsDir = path.join(dbDir, BACKUPS_SUBDIR);
  if (!fs.existsSync(backupsDir)) return [];
  const entries = fs.readdirSync(backupsDir);
  const out = [];
  for (const name of entries) {
    if (!name.endsWith('.db')) continue;
    const fp = path.join(backupsDir, name);
    try {
      const st = fs.statSync(fp);
      if (!st.isFile()) continue;
      out.push({
        name,
        filePath: fp,
        createdAt: st.mtime.toISOString(),
        sizeBytes: st.size,
      });
    } catch {
      // skip unreadable entry
    }
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

export function copyOrSwitchDbFolder(currentDbDir, nextDbDir, mode) {
  ensureDir(nextDbDir);
  const currentMain = path.join(currentDbDir, DB_FILENAME);
  const nextMain = path.join(nextDbDir, DB_FILENAME);
  const nextBak = path.join(nextDbDir, DB_BACKUP_FILENAME);

  if (mode === 'use_existing') {
    if (!fs.existsSync(nextMain)) {
      throw new Error('Selected folder does not contain bistro.db.');
    }
    const existingBytes = fs.readFileSync(nextMain);
    if (!isValidSqliteBytes(existingBytes)) {
      throw new Error('bistro.db in the selected folder failed SQLite validation.');
    }
    return { dbPath: nextMain, switched: true };
  }

  if (path.resolve(currentDbDir) === path.resolve(nextDbDir)) {
    return { dbPath: nextMain, switched: false };
  }

  if (fs.existsSync(nextMain)) {
    const existingBytes = fs.readFileSync(nextMain);
    if (isValidSqliteBytes(existingBytes)) {
      const stamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      saveDiskBackup(nextDbDir, `Replaced-Before-Move_${stamp}.db`, existingBytes, 30);
    }
  }

  if (fs.existsSync(currentMain)) {
    const bytes = fs.readFileSync(currentMain);
    writeFileAtomic(nextMain, bytes, { bakPath: nextBak, requireSqlite: true });
  }

  const currentBackupsDir = path.join(currentDbDir, BACKUPS_SUBDIR);
  const nextBackupsDir = path.join(nextDbDir, BACKUPS_SUBDIR);
  if (fs.existsSync(currentBackupsDir)) {
    ensureDir(nextBackupsDir);
    for (const file of fs.readdirSync(currentBackupsDir)) {
      if (!file.endsWith('.db')) continue;
      const src = path.join(currentBackupsDir, file);
      const dst = path.join(nextBackupsDir, file);
      if (!fs.existsSync(dst)) {
        try {
          fs.copyFileSync(src, dst);
        } catch {
          // best effort copy for historical backups
        }
      }
    }
  }

  return { dbPath: nextMain, switched: true };
}
