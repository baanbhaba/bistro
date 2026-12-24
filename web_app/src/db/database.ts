import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import { getDesktopApi, getRuntimeAppVersion } from '../core/desktopBridge';
import { buildBackupFilename } from '../core/filenames';
import {
  LATEST_SCHEMA_VERSION,
  readUserVersion,
  runForwardMigrations,
  seedDefaultFloorTables,
  setUserVersion,
} from './migrations';
import { DEFAULT_SETTINGS, SCHEMA_STATEMENTS_V2 } from './schema';
import { applyRestaurantMenuSeed } from './seedMenu';

const IDB_NAME = 'bistro_local_db';
const IDB_VERSION = 2;
const STORE_MAIN = 'main_db';
const STORE_BACKUPS = 'auto_backups';
const MAIN_KEY = 'bistro.db';
const MENU_SEED_KEY = 'menu_seed_version';
const MENU_SEED_VERSION = 'photo_menu_v1';

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MAIN)) {
        db.createObjectStore(STORE_MAIN);
      } else if (ev.oldVersion < 2 && req.transaction) {
        req.transaction.objectStore(STORE_MAIN).clear();
      }
      if (!db.objectStoreNames.contains(STORE_BACKUPS)) {
        db.createObjectStore(STORE_BACKUPS, { keyPath: 'name' });
      } else if (ev.oldVersion < 2 && req.transaction) {
        req.transaction.objectStore(STORE_BACKUPS).clear();
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetMain(): Promise<Uint8Array | null> {
  if (typeof indexedDB === 'undefined') return null;
  const idb = await openIndexedDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_MAIN, 'readonly');
    const req = tx.objectStore(STORE_MAIN).get(MAIN_KEY);
    req.onsuccess = () => {
      const val = req.result;
      if (val instanceof Uint8Array) resolve(val);
      else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else resolve(null);
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => idb.close();
  });
}

async function idbPutMain(bytes: Uint8Array): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const idb = await openIndexedDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_MAIN, 'readwrite');
    tx.objectStore(STORE_MAIN).put(bytes, MAIN_KEY);
    tx.oncomplete = () => {
      idb.close();
      resolve();
    };
    tx.onerror = () => {
      idb.close();
      reject(tx.error);
    };
  });
}

export interface StoredAutoBackup {
  name: string;
  createdAt: string;
  bytes: Uint8Array;
}

export async function idbSaveAutoBackup(
  name: string,
  createdAt: string,
  bytes: Uint8Array,
  keepCount: number
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const idb = await openIndexedDb();
  await new Promise<void>((resolve, reject) => {
    const tx = idb.transaction(STORE_BACKUPS, 'readwrite');
    const store = tx.objectStore(STORE_BACKUPS);
    store.put({ name, createdAt, bytes });
    const allReq = store.getAllKeys();
    allReq.onsuccess = () => {
      const keys = (allReq.result as string[]).sort().reverse();
      const limit = keepCount < 1 ? 7 : keepCount;
      for (const oldKey of keys.slice(limit)) {
        store.delete(oldKey);
      }
    };
    tx.oncomplete = () => {
      idb.close();
      resolve();
    };
    tx.onerror = () => {
      idb.close();
      reject(tx.error);
    };
  });
}

export async function idbListAutoBackups(): Promise<StoredAutoBackup[]> {
  if (typeof indexedDB === 'undefined') return [];
  const idb = await openIndexedDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_BACKUPS, 'readonly');
    const req = tx.objectStore(STORE_BACKUPS).getAll();
    req.onsuccess = () => {
      const list = (req.result as StoredAutoBackup[]).sort((a, b) =>
        b.name.localeCompare(a.name)
      );
      resolve(list);
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => idb.close();
  });
}

export interface PersistStatus {
  dirty: boolean;
  saving: boolean;
}

export class BistroSqliteEngine {
  private SQL!: SqlJsStatic;
  private db!: Database;
  private readonly persistToIdb: boolean;
  private readonly seedDefaultMenu: boolean;
  private persistQueue: Promise<void> = Promise.resolve();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private saving = false;
  private mutationVersion = 0;
  private statusListeners = new Set<(status: PersistStatus) => void>();
  public recoveredFromBackup = false;

  constructor(options?: { persistToIdb?: boolean; seedDefaultMenu?: boolean }) {
    this.persistToIdb = options?.persistToIdb ?? true;
    this.seedDefaultMenu = options?.seedDefaultMenu ?? true;
  }

  get dataVersion(): number {
    return this.mutationVersion;
  }

  getPersistStatus(): PersistStatus {
    return { dirty: this.dirty, saving: this.saving };
  }

  onPersistStatus(cb: (status: PersistStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.getPersistStatus());
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  private emitPersistStatus(): void {
    const status = this.getPersistStatus();
    for (const cb of this.statusListeners) {
      cb(status);
    }
  }

  async init(wasmLocateFile?: (file: string) => string): Promise<void> {
    this.SQL = await initSqlJs({
      locateFile: wasmLocateFile ?? (() => './sql-wasm.wasm'),
    });

    if (
      this.persistToIdb &&
      typeof navigator !== 'undefined' &&
      navigator.storage?.persist
    ) {
      navigator.storage.persist().catch(() => {});
    }

    await this.loadOrInitializeDb();
  }

  private async loadOrInitializeDb(): Promise<void> {
    const api = getDesktopApi();
    let existing: Uint8Array | null = null;

    if (api) {
      const res = await api.readDb();
      if (res.bytes && res.bytes.length > 0) {
        existing = new Uint8Array(res.bytes);
        this.recoveredFromBackup = res.recoveredFromBak;
      }
    } else if (this.persistToIdb) {
      try {
        const res = await fetch('/api/local-db');
        if (res.ok) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) {
            existing = new Uint8Array(buf);
          }
        }
      } catch {
        // Ignore when running without dev server middleware (e.g. tests)
      }
      if (!existing) {
        existing = await idbGetMain();
      }
    }

    if (existing && existing.length > 0) {
      await this.mountExistingBytes(existing);
    } else {
      this.createFreshDbSync();
      await this.persist();
    }
    this.mutationVersion++;
  }

  private async mountExistingBytes(bytes: Uint8Array): Promise<void> {
    this.db = new this.SQL.Database(bytes);
    this.applyPragmas();
    this.ensureDefaultSettings();

    const runtimeVer = getRuntimeAppVersion();
    const storedAppVerRow = this.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'app_version'"
    );
    const storedAppVer = storedAppVerRow?.value ?? '1.0.0';
    let savedPreUpdateSnapshot = false;

    const savePreUpdateSnapshot = async (fromVer: string, toVer: string) => {
      if (savedPreUpdateSnapshot) return;
      savedPreUpdateSnapshot = true;
      const snapName = buildBackupFilename({
        kind: 'pre_update',
        fromVersion: fromVer,
        toVersion: toVer,
      });
      await this.saveBackupSnapshot(snapName, this.db.export());
    };

    const migRes = await runForwardMigrations(this.db, {
      onBeforeUpgrade: async (fromSchema, toSchema) => {
        await savePreUpdateSnapshot(
          `${storedAppVer}-db${fromSchema}`,
          `${runtimeVer}-db${toSchema}`
        );
      },
    });

    const billCount = Number(
      this.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM bills')
        ?.cnt ?? 0
    );

    if (
      storedAppVer !== runtimeVer &&
      billCount > 0 &&
      !savedPreUpdateSnapshot
    ) {
      await savePreUpdateSnapshot(storedAppVer, runtimeVer);
    }

    if (this.seedDefaultMenu && !this.hasCurrentMenuSeed() && billCount === 0) {
      const catCount = Number(
        this.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM categories')
          ?.cnt ?? 0
      );
      if (catCount === 0) {
        applyRestaurantMenuSeed(this.db);
      }
      this.db.run(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
        [MENU_SEED_KEY, MENU_SEED_VERSION]
      );
    }

    if (storedAppVer !== runtimeVer) {
      this.db.run(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('app_version', ?)",
        [runtimeVer]
      );
    }

    if (migRes.migrated || storedAppVer !== runtimeVer) {
      await this.persist();
    }
  }

  async reloadFromDisk(): Promise<void> {
    await this.flush();
    this.db?.close();
    await this.loadOrInitializeDb();
  }

  private hasCurrentMenuSeed(): boolean {
    const row = this.queryOne<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      [MENU_SEED_KEY]
    );
    return row?.value === MENU_SEED_VERSION;
  }

  private createFreshDbSync(): void {
    this.db = new this.SQL.Database();
    this.applyPragmas();
    for (const stmt of SCHEMA_STATEMENTS_V2) {
      this.db.run(stmt);
    }
    seedDefaultFloorTables(this.db);
    setUserVersion(this.db, LATEST_SCHEMA_VERSION);
    this.ensureDefaultSettings();
    this.db.run(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('app_version', ?)",
      [getRuntimeAppVersion()]
    );
    if (this.seedDefaultMenu) {
      applyRestaurantMenuSeed(this.db);
      this.db.run(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
        [MENU_SEED_KEY, MENU_SEED_VERSION]
      );
    }
  }

  private applyPragmas(): void {
    this.db.run('PRAGMA foreign_keys = ON');
  }

  private ensureDefaultSettings(): void {
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    );
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      stmt.run([k, v]);
    }
    stmt.free();
  }

  get raw(): Database {
    return this.db;
  }

  get schemaVersion(): number {
    return readUserVersion(this.db);
  }

  queryAll<T extends Record<string, unknown>>(
    sql: string,
    params: Array<string | number | null> = []
  ): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  }

  queryOne<T extends Record<string, unknown>>(
    sql: string,
    params: Array<string | number | null> = []
  ): T | null {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    try {
      return stmt.step() ? (stmt.getAsObject() as T) : null;
    } finally {
      stmt.free();
    }
  }

  run(sql: string, params: Array<string | number | null> = []): void {
    this.db.run(sql, params);
  }

  lastInsertRowId(): number {
    const row = this.queryOne<{ id: number }>(
      'SELECT last_insert_rowid() AS id'
    );
    return Number(row?.id ?? 0);
  }

  /**
   * Executes a synchronous in-memory SQLite transaction (<0.5ms) and schedules
   * coalesced background disk/IDB persistence so rapid taps never block the UI.
   */
  transactionSync<T>(fn: () => T): T {
    this.db.run('BEGIN');
    try {
      const result = fn();
      this.db.run('COMMIT');
      this.mutationVersion++;
      this.schedulePersist();
      return result;
    } catch (err) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  async transaction<T>(
    fn: () => T,
    opts?: { immediatePersist?: boolean }
  ): Promise<T> {
    const result = this.transactionSync(fn);
    if (opts?.immediatePersist) {
      await this.flush();
    }
    return result;
  }

  schedulePersist(delayMs = 150): void {
    const api = getDesktopApi();
    if (!api && !this.persistToIdb) return;
    this.dirty = true;
    this.emitPersistStatus();
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persist();
    }, delayMs);
  }

  persist(): Promise<void> {
    const api = getDesktopApi();
    if (!api && !this.persistToIdb) {
      this.dirty = false;
      return Promise.resolve();
    }
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const bytes = this.db.export();
    this.dirty = false;
    this.saving = true;
    this.emitPersistStatus();

    const runTask = async () => {
      try {
        if (api) {
          await api.writeDb(bytes);
        } else if (this.persistToIdb) {
          await idbPutMain(bytes);
          try {
            await fetch('/api/local-db', {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: bytes as unknown as BodyInit,
            });
          } catch {
            // Ignore when running without dev server middleware
          }
        }
      } finally {
        this.saving = false;
        this.emitPersistStatus();
      }
    };
    const chained = this.persistQueue.then(runTask, runTask);
    this.persistQueue = chained.catch(() => {});
    return chained;
  }

  async flush(): Promise<void> {
    if (this.persistTimer !== null || this.dirty) {
      await this.persist();
    }
    await this.persistQueue;
  }

  async saveBackupSnapshot(
    fileName: string,
    bytes: Uint8Array = this.db.export(),
    keepAutoCount = 30
  ): Promise<void> {
    const api = getDesktopApi();
    if (api) {
      await api.saveBackupSnapshot({ fileName, bytes, keepAutoCount });
    } else if (this.persistToIdb) {
      await idbSaveAutoBackup(
        fileName,
        new Date().toISOString(),
        bytes,
        keepAutoCount
      );
    }
  }

  exportBytes(): Uint8Array {
    return this.db.export();
  }

  runQuickCheck(): boolean {
    try {
      const rows = this.queryAll<Record<string, unknown>>('PRAGMA quick_check');
      if (rows.length !== 1) return false;
      const firstVal = Object.values(rows[0])[0];
      return String(firstVal).toLowerCase() === 'ok';
    } catch {
      return false;
    }
  }

  async attemptRepair(): Promise<boolean> {
    try {
      this.db.run('PRAGMA integrity_check');
      this.db.run('VACUUM');
      this.db.run('REINDEX');
      await this.persist();
      return this.runQuickCheck();
    } catch {
      return false;
    }
  }

  validateExternalDb(bytes: Uint8Array): boolean {
    let ext: Database | null = null;
    try {
      ext = new this.SQL.Database(bytes);
      const stmt = ext.prepare('PRAGMA integrity_check');
      const vals: string[] = [];
      while (stmt.step()) {
        const obj = stmt.getAsObject();
        vals.push(String(Object.values(obj)[0]).toLowerCase());
      }
      stmt.free();
      return vals.length === 1 && vals[0] === 'ok';
    } catch {
      return false;
    } finally {
      ext?.close();
    }
  }

  async restoreFromBytes(bytes: Uint8Array): Promise<void> {
    if (!this.validateExternalDb(bytes)) {
      throw new Error('Selected file failed SQLite integrity check.');
    }
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.db.close();
    await this.mountExistingBytes(bytes);
    await this.persist();
    this.mutationVersion++;
  }
}
