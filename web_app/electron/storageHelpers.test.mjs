import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BACKUPS_SUBDIR,
  copyOrSwitchDbFolder,
  DB_BACKUP_FILENAME,
  DB_FILENAME,
  isValidSqliteBytes,
  listDiskBackups,
  resolveUniqueFilePath,
  saveDiskBackup,
  SQLITE_HEADER,
  writeFileAtomic,
} from './storageHelpers.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bistro-store-'));
  tempDirs.push(dir);
  return dir;
}

function makeFakeSqlite(label) {
  const buf = Buffer.alloc(256);
  SQLITE_HEADER.copy(buf, 0);
  Buffer.from(label, 'utf8').copy(buf, 20);
  return buf;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Electron Desktop Storage Helpers', () => {
  it('writes SQLite files atomically with .bak safety copy and rejects corrupt payloads', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, DB_FILENAME);
    const bakPath = path.join(dir, DB_BACKUP_FILENAME);

    const v1 = makeFakeSqlite('v1-orders');
    const v2 = makeFakeSqlite('v2-orders');

    writeFileAtomic(dbPath, v1, { bakPath, requireSqlite: true });
    expect(isValidSqliteBytes(fs.readFileSync(dbPath))).toBe(true);
    expect(fs.existsSync(bakPath)).toBe(false);

    writeFileAtomic(dbPath, v2, { bakPath, requireSqlite: true });
    expect(fs.readFileSync(dbPath).toString('utf8')).toContain('v2-orders');
    expect(fs.readFileSync(bakPath).toString('utf8')).toContain('v1-orders');

    expect(() =>
      writeFileAtomic(dbPath, Buffer.from('corrupt-bytes'), {
        bakPath,
        requireSqlite: true,
      })
    ).toThrow(/invalid or corrupt SQLite/);
    expect(fs.readFileSync(dbPath).toString('utf8')).toContain('v2-orders');
  });

  it('resolves non-overwriting export paths and sanitizes Windows characters', () => {
    const dir = makeTempDir();
    const p1 = resolveUniqueFilePath(
      dir,
      ['Reports', '2026-12'],
      'Sales:Report*?.pdf'
    );
    expect(p1.endsWith(path.join('Reports', '2026-12', 'Sales-Report--.pdf'))).toBe(true);
    fs.writeFileSync(p1, 'first');

    const p2 = resolveUniqueFilePath(
      dir,
      ['Reports', '2026-12'],
      'Sales:Report*?.pdf'
    );
    expect(
      p2.endsWith(path.join('Reports', '2026-12', 'Sales-Report--_2.pdf'))
    ).toBe(true);
  });

  it('keeps Day-Close and Pre-Update backups permanently while rotating Auto-Backup files', () => {
    const dir = makeTempDir();
    const valid = makeFakeSqlite('backup');
    saveDiskBackup(dir, 'Day-Close-Backup_2026-12-01.db', valid, 5);
    saveDiskBackup(dir, 'Pre-Update_v1_to_v2.db', valid, 5);
    for (let i = 1; i <= 7; i++) {
      saveDiskBackup(dir, `Auto-Backup_0${i}.db`, valid, 5);
    }
    const list = listDiskBackups(dir).map((b) => b.name);
    expect(list).toContain('Day-Close-Backup_2026-12-01.db');
    expect(list).toContain('Pre-Update_v1_to_v2.db');
    const autoCount = list.filter((n) => n.startsWith('Auto-Backup_')).length;
    expect(autoCount).toBe(5);
  });

  it('copies or switches database folders safely without losing existing target data', () => {
    const dirA = makeTempDir();
    const dirB = makeTempDir();
    writeFileAtomic(path.join(dirA, DB_FILENAME), makeFakeSqlite('from-A'), {
      requireSqlite: true,
    });
    writeFileAtomic(path.join(dirB, DB_FILENAME), makeFakeSqlite('from-B'), {
      requireSqlite: true,
    });

    // Mode: move_current backs up B's old bistro.db before placing A's DB in B
    copyOrSwitchDbFolder(dirA, dirB, 'move_current');
    expect(
      fs.readFileSync(path.join(dirB, DB_FILENAME)).toString('utf8')
    ).toContain('from-A');
    const bBackups = fs.readdirSync(path.join(dirB, BACKUPS_SUBDIR));
    expect(bBackups.some((f) => f.startsWith('Replaced-Before-Move_'))).toBe(true);

    // Mode: use_existing validates target DB cleanly
    const res = copyOrSwitchDbFolder(dirA, dirB, 'use_existing');
    expect(res.switched).toBe(true);
  });
});
