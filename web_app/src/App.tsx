import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDesktopApi, saveExportArtifact } from './core/desktopBridge';
import { buildReportPathSpec } from './core/filenames';
import { BistroSqliteEngine, type PersistStatus } from './db/database';
import { BistroRepository } from './db/repository';
import { generateXlsxBytes } from './services/exports';
import type { UndoAction } from './types';
import type { DesktopUpdateStatus } from './vite-env.d';
import { AppShell, type NavSection } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DayCloseModal } from './components/Modals';
import { ShiftDrawerModal } from './components/ShiftDrawerModal';
import { ExportScreen } from './screens/ExportScreen';
import { HomeScreen } from './screens/HomeScreen';
import { MenuManagerScreen } from './screens/MenuManagerScreen';
import { OrderDetailScreen } from './screens/OrderDetailScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StatusBoardScreen } from './screens/StatusBoardScreen';

type Route =
  | { name: 'home' }
  | { name: 'board' }
  | { name: 'reports' }
  | { name: 'order_detail'; billId: number | null }
  | { name: 'menu_manager' }
  | { name: 'settings' }
  | { name: 'export'; billId?: number };

export const App: React.FC = () => {
  const [engine, setEngine] = useState<BistroSqliteEngine | null>(null);
  const [repo, setRepo] = useState<BistroRepository | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [integrityFailed, setIntegrityFailed] = useState(false);
  const [showNudge, setShowNudge] = useState(false);
  const [showDayClose, setShowDayClose] = useState(false);
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [tick, setTick] = useState(0);
  const [reconfirmIds, setReconfirmIds] = useState<Set<number>>(new Set());
  const [undoAction, setUndoAction] = useState<UndoAction | null>(null);
  const [persistStatus, setPersistStatus] = useState<PersistStatus>({
    dirty: false,
    saving: false,
  });
  const [snack, setSnack] = useState<{ msg: string; withUndo: boolean } | null>(
    null
  );
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus>({
    state: 'idle',
  });
  const snackTimer = useRef<number | null>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    setTick((t) => t + 1);
  }, []);

  const showSnack = useCallback((msg: string, withUndo = false) => {
    if (snackTimer.current !== null) window.clearTimeout(snackTimer.current);
    setSnack({ msg, withUndo });
    snackTimer.current = window.setTimeout(
      () => setSnack(null),
      withUndo ? 4000 : 2800
    );
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const eng = new BistroSqliteEngine({ persistToIdb: true });
        await eng.init();
        const rep = new BistroRepository(eng);
        const ok = eng.runQuickCheck();
        await rep.purgeEmptyOpenBills();
        await rep.runAutoBackupIfDue();
        const nudge = rep.shouldShowAutoCloseNudge();
        if (!mounted) return;
        setEngine(eng);
        setRepo(rep);
        if (eng.recoveredFromBackup) {
          showSnack('Recovered database from previous safety copy (.bak).');
        }
        if (!ok) setIntegrityFailed(true);
        else if (nudge) setShowNudge(true);
      } catch (e) {
        if (mounted) {
          setBootError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [showSnack]);

  useEffect(() => {
    if (!engine) return;
    const unsub = engine.onPersistStatus(setPersistStatus);
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      void engine.flush();
      if (repo && repo.fetchDetailsInScope({ includeVoid: false }).some((s) => !s.bill.dayClosedAt)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onBeforeUnload);
    return () => {
      unsub();
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onBeforeUnload);
    };
  }, [engine]);

  const performUndo = useCallback(async () => {
    if (!repo || !undoAction) return;
    const act = undoAction;
    setUndoAction(null);
    await repo.restoreUndo(act);
    refresh();
    showSnack('Restored.');
  }, [repo, undoAction, refresh, showSnack]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'z' && undoAction) {
        e.preventDefault();
        void performUndo();
      } else if (e.key === 'F2' && route.name !== 'order_detail') {
        e.preventDefault();
        setRoute({ name: 'order_detail', billId: null });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undoAction, performUndo, route.name]);

  useEffect(() => {
    const api = getDesktopApi();
    if (!api || !engine) return;
    const unsubFlush = api.onFlushRequest(() => engine.flush());
    const unsubUpdate = api.onUpdateStatus(setUpdateStatus);
    api.getUpdateStatus().then(setUpdateStatus).catch(() => {});
    return () => {
      unsubFlush();
      unsubUpdate();
    };
  }, [engine]);

  // Cached summaries only computed when needed and invalidated only on mutation
  const summaries = useMemo(() => {
    void tick;
    if (!repo) return [];
    if (route.name === 'order_detail') return [];
    return repo.listSummaries();
  }, [repo, tick, route.name]);

  const inProgressCount = useMemo(() => {
    let cnt = 0;
    for (const s of summaries) {
      if (!s.bill.dayClosedAt && s.bill.status !== 'void' && !s.isCompleted) {
        cnt++;
      }
    }
    return cnt;
  }, [summaries]);

  if (bootError) {
    return (
      <div className="empty-state">
        Failed to start database: {bootError}
      </div>
    );
  }

  if (!engine || !repo) {
    return <div className="empty-state">Loading Bistro...</div>;
  }

  void tick;
  const settings = repo.loadSettings();
  const shiftOpen = Boolean(repo.getOpenShiftSummary());

  const handleMarkReconfirm = (billId: number) => {
    setReconfirmIds((prev) => new Set(prev).add(billId));
  };
  const handleClearReconfirm = (billId: number) => {
    setReconfirmIds((prev) => {
      const next = new Set(prev);
      next.delete(billId);
      return next;
    });
  };

  const activeNavSection: NavSection =
    route.name === 'order_detail' ? 'home' : route.name;

  const navigateSection = (section: NavSection) => {
    switch (section) {
      case 'home':
        setRoute({ name: 'home' });
        break;
      case 'board':
        setRoute({ name: 'board' });
        break;
      case 'reports':
        setRoute({ name: 'reports' });
        break;
      case 'menu_manager':
        setRoute({ name: 'menu_manager' });
        break;
      case 'export':
        setRoute({ name: 'export' });
        break;
      case 'settings':
        setRoute({ name: 'settings' });
        break;
    }
  };

  return (
    <ErrorBoundary>
      <>
        {updateStatus.state === 'downloaded' && (
          <div className="update-banner">
            <span>
              <strong>Bistro v{updateStatus.version}</strong> is downloaded and
              ready to install.
            </span>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => void getDesktopApi()?.installUpdate()}
            >
              Restart &amp; Install Update
            </button>
          </div>
        )}

        <AppShell
          activeSection={activeNavSection}
          compact={route.name === 'order_detail'}
          restaurantName={settings.restaurantName}
          inProgressCount={inProgressCount}
          shiftOpen={shiftOpen}
          persistStatus={persistStatus}
          onSelectSection={navigateSection}
          onNewOrder={() => setRoute({ name: 'order_detail', billId: null })}
          onOpenShiftModal={() => setShowShiftModal(true)}
        >
          {route.name === 'home' && (
            <HomeScreen
              repo={repo}
              settings={settings}
              summaries={summaries}
              reconfirmIds={reconfirmIds}
              onClearReconfirm={handleClearReconfirm}
              onRefresh={refresh}
              onOpenOrder={(billId) =>
                setRoute({ name: 'order_detail', billId })
              }
              onNavigate={(screen, billId) => {
                if (screen === 'export') setRoute({ name: 'export', billId });
                else navigateSection(screen);
              }}
              onRecordUndo={setUndoAction}
              onShowSnack={showSnack}
            />
          )}

          {route.name === 'board' && (
            <StatusBoardScreen
              repo={repo}
              settings={settings}
              summaries={summaries}
              reconfirmIds={reconfirmIds}
              onClearReconfirm={handleClearReconfirm}
              onOpenOrder={(billId) =>
                setRoute({ name: 'order_detail', billId })
              }
              onRefresh={refresh}
              onShowSnack={(m) => showSnack(m)}
            />
          )}

          {route.name === 'reports' && (
            <ReportsScreen
              repo={repo}
              settings={settings}
              onOpenOrder={(billId) =>
                setRoute({ name: 'order_detail', billId })
              }
              onOpenExport={() => setRoute({ name: 'export' })}
            />
          )}

          {route.name === 'order_detail' && (
            <OrderDetailScreen
              repo={repo}
              billId={route.billId}
              settings={settings}
              reconfirmIds={reconfirmIds}
              onMarkReconfirm={handleMarkReconfirm}
              onClearReconfirm={handleClearReconfirm}
              onRefresh={refresh}
              onBillCreated={(newId) =>
                setRoute({ name: 'order_detail', billId: newId })
              }
              onOpenOrder={(billId) =>
                setRoute({ name: 'order_detail', billId })
              }
              onBack={() => setRoute({ name: 'home' })}
              onOpenMenuManager={() => setRoute({ name: 'menu_manager' })}
              onOpenExport={(billId) => setRoute({ name: 'export', billId })}
              onRecordUndo={setUndoAction}
              onShowSnack={showSnack}
            />
          )}

          {route.name === 'menu_manager' && (
            <MenuManagerScreen
              repo={repo}
              settings={settings}
              onRefresh={refresh}
              onBack={() => setRoute({ name: 'home' })}
              onShowSnack={(m) => showSnack(m)}
            />
          )}

          {route.name === 'settings' && (
            <SettingsScreen
              engine={engine}
              repo={repo}
              settings={settings}
              onRefresh={refresh}
              onBack={() => setRoute({ name: 'home' })}
              onShowSnack={(m) => showSnack(m)}
            />
          )}

          {route.name === 'export' && (
            <ExportScreen
              repo={repo}
              settings={settings}
              initialBillId={route.billId}
              onBack={() =>
                setRoute(
                  route.billId !== undefined
                    ? { name: 'order_detail', billId: route.billId }
                    : { name: 'home' }
                )
              }
            />
          )}
        </AppShell>

        {integrityFailed && (
          <div className="modal-backdrop">
            <div className="modal-card">
              <div style={{ fontWeight: 700, marginBottom: 8 }}>
                Database check failed
              </div>
              <div style={{ fontSize: 13, marginBottom: 12 }}>
                SQLite quick_check reported an error. Choose a recovery action.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  className="btn"
                  onClick={async () => {
                    const ok = await engine.attemptRepair();
                    setIntegrityFailed(false);
                    showSnack(
                      ok
                        ? 'Database repair completed.'
                        : 'Repair could not resolve the error.'
                    );
                  }}
                >
                  Attempt repair
                </button>
                <button
                  className="btn"
                  onClick={() => restoreInputRef.current?.click()}
                >
                  Restore from backup
                </button>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    const bills = repo.fetchDetailsInScope({ includeVoid: true });
                    const bytes = await generateXlsxBytes(bills, true);
                    const spec = buildReportPathSpec({
                      kind: 'full_ledger',
                      format: 'xlsx',
                    });
                    await saveExportArtifact({
                      spec,
                      bytes,
                      mimeType:
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    });
                    setIntegrityFailed(false);
                  }}
                >
                  Export current data
                </button>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept=".db,.sqlite,.sqlite3"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    try {
                      const bytes = new Uint8Array(await file.arrayBuffer());
                      await engine.restoreFromBytes(bytes);
                      window.alert('Backup restored. Page will reload.');
                      window.location.reload();
                    } catch (err) {
                      showSnack(
                        err instanceof Error ? err.message : String(err)
                      );
                    }
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {showNudge && (
          <div className="modal-backdrop" onClick={() => setShowNudge(false)}>
            <div className="modal-card" onClick={(e) => e.stopPropagation()}>
              <div style={{ fontWeight: 700, marginBottom: 8 }}>
                End-of-day close
              </div>
              <div style={{ fontSize: 13, marginBottom: 14 }}>
                Today has orders without a Day Close snapshot.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn" onClick={() => setShowNudge(false)}>
                  Dismiss
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setShowNudge(false);
                    setShowDayClose(true);
                  }}
                >
                  Day Close
                </button>
              </div>
            </div>
          </div>
        )}

        {showDayClose && (
          <DayCloseModal
            repo={repo}
            onUpdated={refresh}
            onClose={() => setShowDayClose(false)}
          />
        )}

        {showShiftModal && (
          <ShiftDrawerModal
            repo={repo}
            settings={settings}
            onUpdated={refresh}
            onClose={() => setShowShiftModal(false)}
          />
        )}

        {snack && (
          <div className="snackbar">
            <span>{snack.msg}</span>
            {snack.withUndo && undoAction && (
              <button
                className="btn btn-sm"
                style={{
                  background: 'transparent',
                  color: '#93c5fd',
                  borderColor: '#93c5fd',
                }}
                onClick={() => void performUndo()}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </>
    </ErrorBoundary>
  );
};
