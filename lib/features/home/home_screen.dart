import 'dart:async';
import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:open_filex/open_filex.dart';
import 'package:share_plus/share_plus.dart';
import '../../core/constants.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/search.dart';
import '../../core/theme.dart';
import '../../models/app_settings.dart';
import '../../models/bill.dart';
import '../../models/bill_payment.dart';
import '../../widgets/dense_tile.dart';
import '../day_close/day_close_sheet.dart';
import '../export/export_screen.dart';
import '../menu_manager/menu_manager_screen.dart';
import '../order_detail/order_detail_screen.dart';
import '../order_detail/payment_sheet.dart';
import '../settings/settings_screen.dart';

enum HomeFilter {
  all('All'),
  open('Open'),
  sent('Sent'),
  paid('Paid'),
  voided('Void'),
  cash('Cash'),
  online('Online'),
  zomato('Zomato'),
  swiggy('Swiggy'),
  other('Other');

  const HomeFilter(this.label);
  final String label;
}

enum HomeSort {
  newest('Newest'),
  oldest('Oldest'),
  status('Status');

  const HomeSort(this.label);
  final String label;
}

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen> {
  final _scrollController = ScrollController();
  final _searchController = TextEditingController();
  final _searchFocus = FocusNode();
  Timer? _debounce;

  bool _searchOpen = false;
  String _query = '';
  HomeFilter _filter = HomeFilter.all;
  HomeSort _sort = HomeSort.newest;
  bool _startupRan = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _runStartupChecks());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _scrollController.dispose();
    _searchController.dispose();
    _searchFocus.dispose();
    super.dispose();
  }

  Future<void> _runStartupChecks() async {
    if (_startupRan) return;
    _startupRan = true;

    await ref.read(documentsPathsProvider).ensureInitialized();
    final ok = await ref.read(integrityServiceProvider).runQuickCheck();
    if (!ok && mounted) {
      await _showIntegrityRecoveryDialog();
    }

    await ref.read(backupServiceProvider).runAutoBackupIfDue();
    await ref.read(settingsProvider.notifier).refresh();

    final showNudge =
        await ref.read(settingsRepositoryProvider).shouldShowAutoCloseNudge();
    if (showNudge && mounted) {
      await _showAutoCloseNudgeDialog();
    }
  }

  Future<void> _showIntegrityRecoveryDialog() async {
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('Database check failed'),
        content: const Text(
          'SQLite quick_check reported an error. Choose a recovery action.',
        ),
        actions: [
          TextButton(
            onPressed: () async {
              final repaired =
                  await ref.read(integrityServiceProvider).attemptRepair();
              if (!ctx.mounted) return;
              Navigator.of(ctx).pop();
              if (mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      repaired
                          ? 'Database repair completed.'
                          : 'Repair could not resolve the error.',
                    ),
                  ),
                );
              }
            },
            child: const Text('Attempt repair'),
          ),
          TextButton(
            onPressed: () async {
              final picked =
                  await FilePicker.platform.pickFiles(type: FileType.any);
              final path = picked?.files.single.path;
              if (path == null) return;
              try {
                await ref.read(backupServiceProvider).restoreFromFile(path);
                if (!ctx.mounted) return;
                Navigator.of(ctx).pop();
                await showDialog<void>(
                  context: context,
                  barrierDismissible: false,
                  builder: (rCtx) => AlertDialog(
                    title: const Text('Restart to apply'),
                    content: const Text('Backup restored. Exit and reopen Bistro.'),
                    actions: [
                      FilledButton(
                        onPressed: () => exit(0),
                        child: const Text('Exit'),
                      ),
                    ],
                  ),
                );
              } catch (e) {
                if (mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text(e.toString())),
                  );
                }
              }
            },
            child: const Text('Restore from backup'),
          ),
          FilledButton(
            onPressed: () async {
              Navigator.of(ctx).pop();
              await runExportNow(context, ref);
            },
            child: const Text('Export current data'),
          ),
        ],
      ),
    );
  }

  Future<void> _showAutoCloseNudgeDialog() async {
    final run = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('End-of-day close'),
        content: const Text('Today has orders without a Day Close snapshot.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Dismiss'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Day Close'),
          ),
        ],
      ),
    );
    if (run == true && mounted) {
      await showDayCloseSheet(context, ref);
    }
  }

  Future<void> _createAndOpenOrder() async {
    final billId = await ref.read(billsRepositoryProvider).createBill();
    await ref.read(billSummariesProvider.notifier).refresh();
    await ref.read(settingsProvider.notifier).refresh();
    if (!mounted) return;
    await _openOrder(billId);
  }

  Future<void> _openOrder(int billId) async {
    await Navigator.of(context).push(
      MaterialPageRoute(builder: (_) => OrderDetailScreen(billId: billId)),
    );
    await ref.read(billSummariesProvider.notifier).refresh();
    await ref.read(settingsProvider.notifier).refresh();
  }

  Future<void> _duplicateLastOrder(List<BillSummary> all) async {
    if (all.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('No orders to duplicate.')),
      );
      return;
    }
    final latest = all.first;
    final newId =
        await ref.read(billsRepositoryProvider).duplicateBill(latest.bill.id);
    await ref.read(billSummariesProvider.notifier).refresh();
    await ref.read(settingsProvider.notifier).refresh();
    if (!mounted) return;
    await _openOrder(newId);
  }

  Future<void> _handleUndo() async {
    final undone = await ref.read(undoProvider.notifier).performUndo();
    if (undone != null && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Restored.')),
      );
    }
  }

  List<BillSummary> _applyFilterSortSearch(List<BillSummary> all) {
    final filtered = all.where((s) {
      final b = s.bill;
      return switch (_filter) {
        HomeFilter.all => true,
        HomeFilter.open => b.status == BillStatus.open,
        HomeFilter.sent => b.status == BillStatus.sent,
        HomeFilter.paid => b.status == BillStatus.paid,
        HomeFilter.voided => b.status == BillStatus.voided,
        HomeFilter.cash =>
          b.status == BillStatus.paid &&
              s.paymentMethods.contains(PaymentMethod.cash),
        HomeFilter.online =>
          b.status == BillStatus.paid &&
              s.paymentMethods.contains(PaymentMethod.online),
        HomeFilter.zomato =>
          b.status == BillStatus.paid &&
              s.paymentMethods.contains(PaymentMethod.zomato),
        HomeFilter.swiggy =>
          b.status == BillStatus.paid &&
              s.paymentMethods.contains(PaymentMethod.swiggy),
        HomeFilter.other =>
          b.status == BillStatus.paid &&
              s.paymentMethods.contains(PaymentMethod.other),
      };
    }).toList();

    final trimmed = _query.trim();
    if (trimmed.isNotEmpty) {
      final scored = <(BillSummary summary, int score)>[];
      for (final s in filtered) {
        final score = FzfSearch.scoreHomeOrder(
          query: trimmed,
          orderNumber: s.bill.orderNumber.toString(),
          tableNumber: s.bill.tableNumber,
          itemNames: s.itemNames,
          notes: s.bill.notes,
        );
        if (score != null) scored.add((s, score));
      }
      scored.sort((a, b) {
        final sc = b.$2.compareTo(a.$2);
        if (sc != 0) return sc;
        return _compareBySort(a.$1, b.$1);
      });
      return [for (final item in scored) item.$1];
    }

    filtered.sort(_compareBySort);
    return filtered;
  }

  int _compareBySort(BillSummary a, BillSummary b) {
    switch (_sort) {
      case HomeSort.newest:
        final c = b.bill.createdAt.compareTo(a.bill.createdAt);
        return c != 0 ? c : b.bill.id.compareTo(a.bill.id);
      case HomeSort.oldest:
        final c = a.bill.createdAt.compareTo(b.bill.createdAt);
        return c != 0 ? c : a.bill.id.compareTo(b.bill.id);
      case HomeSort.status:
        final s = a.bill.status.index.compareTo(b.bill.status.index);
        if (s != 0) return s;
        return b.bill.createdAt.compareTo(a.bill.createdAt);
    }
  }

  Future<void> _showTileContextMenu(
    BillSummary summary,
    AppSettings settings,
  ) async {
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: const Text('Open'),
              onTap: () {
                Navigator.of(ctx).pop();
                _openOrder(summary.bill.id);
              },
            ),
            ListTile(
              title: const Text('Mark Paid'),
              enabled: summary.itemCount > 0 &&
                  summary.bill.status != BillStatus.voided,
              subtitle: summary.itemCount == 0
                  ? const Text('No items.')
                  : null,
              onTap: () async {
                Navigator.of(ctx).pop();
                final detail = await ref
                    .read(billsRepositoryProvider)
                    .fetchDetail(summary.bill.id);
                if (detail == null || !mounted) return;
                await showPaymentSheet(
                  context,
                  ref,
                  initialDetail: detail,
                  currencySymbol: settings.currencySymbol,
                );
              },
            ),
            ListTile(
              title: const Text('Void'),
              enabled: summary.bill.status != BillStatus.voided,
              onTap: () {
                Navigator.of(ctx).pop();
                _promptVoidFromHome(summary.bill.id);
              },
            ),
            ListTile(
              title: const Text('Print slip'),
              onTap: () async {
                Navigator.of(ctx).pop();
                await _printSlipForBill(summary.bill.id, settings);
              },
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _promptVoidFromHome(int billId) async {
    final reasonCtrl = TextEditingController();
    String? error;
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: const Text('Void order'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: reasonCtrl,
                autofocus: true,
                decoration: const InputDecoration(labelText: 'Void reason'),
              ),
              if (error != null) ...[
                const SizedBox(height: 6),
                Text(
                  error!,
                  style: const TextStyle(
                    color: BistroTheme.statusVoid,
                    fontSize: 12,
                  ),
                ),
              ],
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () async {
                final reason = reasonCtrl.text.trim();
                if (reason.isEmpty) {
                  setState(() => error = 'Void reason is required.');
                  return;
                }
                final undo = await ref.read(billsRepositoryProvider).voidBill(
                      billId: billId,
                      reason: reason,
                    );
                ref.read(undoProvider.notifier).record(undo);
                await ref.read(billSummariesProvider.notifier).refresh();
                if (ctx.mounted) Navigator.of(ctx).pop();
                if (mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(
                      duration: const Duration(
                        seconds: BistroConstants.undoSnackbarSeconds,
                      ),
                      content: const Text('Order voided.'),
                      action: SnackBarAction(
                        label: 'Undo',
                        onPressed: _handleUndo,
                      ),
                    ),
                  );
                }
              },
              child: const Text('Void'),
            ),
          ],
        ),
      ),
    );
    reasonCtrl.dispose();
  }

  Future<void> _printSlipForBill(int billId, AppSettings settings) async {
    final detail = await ref.read(billsRepositoryProvider).fetchDetail(billId);
    if (detail == null) return;
    final res = await ref
        .read(slipPdfServiceProvider)
        .printOrSaveSlip(detail: detail, settings: settings);
    if (!mounted) return;
    if (!res.printed && res.fallbackSavedPath != null) {
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Slip saved as PDF'),
          content: Text('Print unavailable. Saved to:\n${res.fallbackSavedPath}'),
          actions: [
            TextButton(
              onPressed: () => OpenFilex.open(res.fallbackSavedPath!),
              child: const Text('Open'),
            ),
            TextButton(
              onPressed: () =>
                  Share.shareXFiles([XFile(res.fallbackSavedPath!)]),
              child: const Text('Share'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('Done'),
            ),
          ],
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final settingsAsync = ref.watch(settingsProvider);
    final summariesAsync = ref.watch(billSummariesProvider);

    final settings = settingsAsync.valueOrNull ??
        AppSettings.fromMap(BistroConstants.defaultSettings);
    final allSummaries = summariesAsync.valueOrNull ?? const <BillSummary>[];
    final displayed = _applyFilterSortSearch(allSummaries);

    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.f2): _createAndOpenOrder,
        const SingleActivator(LogicalKeyboardKey.f3): () {
          setState(() => _searchOpen = true);
          WidgetsBinding.instance.addPostFrameCallback((_) {
            _searchFocus.requestFocus();
          });
        },
        const SingleActivator(LogicalKeyboardKey.escape): () {
          if (_searchOpen) {
            _searchController.clear();
            setState(() {
              _query = '';
              _searchOpen = false;
            });
          }
        },
        const SingleActivator(LogicalKeyboardKey.keyZ, control: true):
            _handleUndo,
        const SingleActivator(LogicalKeyboardKey.keyE, control: true): () {
          Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => const ExportScreen()),
          );
        },
        const SingleActivator(LogicalKeyboardKey.keyP, control: true): () {
          final firstOpen = allSummaries
              .where((s) =>
                  s.bill.status == BillStatus.open ||
                  s.bill.status == BillStatus.sent)
              .firstOrNull;
          if (firstOpen != null) {
            _printSlipForBill(firstOpen.bill.id, settings);
          }
        },
      },
      child: Focus(
        autofocus: true,
        child: Scaffold(
          appBar: AppBar(
            title: _searchOpen
                ? TextField(
                    controller: _searchController,
                    focusNode: _searchFocus,
                    autofocus: true,
                    decoration: const InputDecoration(
                      hintText: 'Search order #, table, item, note...',
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      isDense: true,
                    ),
                    onChanged: (val) {
                      _debounce?.cancel();
                      _debounce = Timer(
                        const Duration(
                          milliseconds: BistroConstants.searchDebounceMs,
                        ),
                        () {
                          if (mounted) setState(() => _query = val);
                        },
                      );
                    },
                    onSubmitted: (_) {
                      final matches = _applyFilterSortSearch(allSummaries);
                      if (matches.isNotEmpty) {
                        _openOrder(matches.first.bill.id);
                      }
                    },
                  )
                : Text(settings.displayTitle),
            actions: [
              IconButton(
                icon: Icon(_searchOpen ? Icons.close : Icons.search),
                onPressed: () {
                  setState(() {
                    if (_searchOpen) {
                      _searchController.clear();
                      _query = '';
                      _searchOpen = false;
                    } else {
                      _searchOpen = true;
                    }
                  });
                  if (_searchOpen) {
                    WidgetsBinding.instance.addPostFrameCallback((_) {
                      _searchFocus.requestFocus();
                    });
                  }
                },
              ),
              PopupMenuButton<String>(
                icon: const Icon(Icons.more_vert),
                onSelected: (value) async {
                  switch (value) {
                    case 'menu':
                      await Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => const MenuManagerScreen(),
                        ),
                      );
                      ref.invalidate(categoriesProvider);
                      ref.invalidate(menuItemsProvider);
                      ref.invalidate(extrasProvider);
                    case 'settings':
                      await Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => const SettingsScreen(),
                        ),
                      );
                      await ref.read(settingsProvider.notifier).refresh();
                    case 'export':
                      await Navigator.of(context).push(
                        MaterialPageRoute(builder: (_) => const ExportScreen()),
                      );
                    case 'day_close':
                      await showDayCloseSheet(context, ref);
                    case 'export_now':
                      await runExportNow(context, ref);
                    case 'duplicate_last':
                      await _duplicateLastOrder(allSummaries);
                  }
                },
                itemBuilder: (_) => const [
                  PopupMenuItem(value: 'menu', child: Text('Menu Manager')),
                  PopupMenuItem(value: 'settings', child: Text('Settings')),
                  PopupMenuItem(value: 'export', child: Text('Export')),
                  PopupMenuItem(value: 'day_close', child: Text('Day Close')),
                  PopupMenuItem(value: 'export_now', child: Text('Export Now')),
                  PopupMenuItem(
                    value: 'duplicate_last',
                    child: Text('Duplicate last order'),
                  ),
                ],
              ),
            ],
          ),
          floatingActionButton: FloatingActionButton.extended(
            onPressed: _createAndOpenOrder,
            backgroundColor: BistroTheme.primary,
            foregroundColor: Colors.white,
            elevation: 0,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(4),
            ),
            icon: const Icon(Icons.add),
            label: const Text('New Order'),
          ),
          body: Column(
            children: [
              Container(
                color: BistroTheme.surface,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                child: Row(
                  children: [
                    Expanded(
                      child: SizedBox(
                        height: 34,
                        child: ListView.separated(
                          scrollDirection: Axis.horizontal,
                          itemCount: HomeFilter.values.length,
                          separatorBuilder: (_, __) => const SizedBox(width: 6),
                          itemBuilder: (_, idx) {
                            final f = HomeFilter.values[idx];
                            return ChoiceChip(
                              label: Text(f.label),
                              selected: _filter == f,
                              onSelected: (_) => setState(() => _filter = f),
                            );
                          },
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    DropdownButton<HomeSort>(
                      value: _sort,
                      underline: const SizedBox.shrink(),
                      isDense: true,
                      items: [
                        for (final s in HomeSort.values)
                          DropdownMenuItem(
                            value: s,
                            child: Text(
                              s.label,
                              style: const TextStyle(fontSize: 13),
                            ),
                          ),
                      ],
                      onChanged: (v) {
                        if (v != null) setState(() => _sort = v);
                      },
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),
              Expanded(
                child: summariesAsync.when(
                  loading: () =>
                      const Center(child: CircularProgressIndicator()),
                  error: (e, _) => Center(child: Text(e.toString())),
                  data: (_) {
                    if (allSummaries.isEmpty) {
                      return const Center(
                        child: Text('No orders. Tap New Order.'),
                      );
                    }
                    if (displayed.isEmpty) {
                      return const Center(child: Text('No matches.'));
                    }

                    return LayoutBuilder(
                      builder: (context, constraints) {
                        final w = constraints.maxWidth;
                        final cols = w >= 1000 ? 4 : (w >= 600 ? 3 : 2);
                        final tileHeight = w >= 600 ? 100.0 : 120.0;

                        return GridView.builder(
                          controller: _scrollController,
                          padding: const EdgeInsets.fromLTRB(8, 8, 8, 76),
                          gridDelegate:
                              SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: cols,
                            mainAxisSpacing: 8,
                            crossAxisSpacing: 8,
                            mainAxisExtent: tileHeight,
                          ),
                          itemCount: displayed.length,
                          itemBuilder: (context, idx) {
                            final summary = displayed[idx];
                            return DenseOrderTile(
                              summary: summary,
                              currencySymbol: settings.currencySymbol,
                              height: tileHeight,
                              onTap: () => _openOrder(summary.bill.id),
                              onLongPress: () =>
                                  _showTileContextMenu(summary, settings),
                            );
                          },
                        );
                      },
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
