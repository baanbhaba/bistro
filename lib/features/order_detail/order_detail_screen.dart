import 'dart:async';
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
import '../../models/bill_tree.dart';
import '../../models/extra.dart';
import '../../models/menu_item.dart';
import '../../models/order_line.dart';
import '../../repositories/bills_repository.dart';
import '../../widgets/node_tree.dart';
import '../../widgets/status_pill.dart';
import '../../widgets/stepper.dart';
import '../export/export_screen.dart';
import '../menu_manager/menu_manager_screen.dart';
import 'payment_sheet.dart';

class OrderDetailScreen extends ConsumerStatefulWidget {
  const OrderDetailScreen({super.key, required this.billId});

  final int billId;

  @override
  ConsumerState<OrderDetailScreen> createState() => _OrderDetailScreenState();
}

class _OrderDetailScreenState extends ConsumerState<OrderDetailScreen> {
  final _menuSearchCtrl = TextEditingController();
  final _menuSearchFocus = FocusNode();
  final _tableNumberCtrl = TextEditingController();
  final _tableNumberFocus = FocusNode();
  Timer? _debounce;
  Timer? _tableSaveDebounce;

  String _menuQuery = '';
  int? _selectedCategoryId; // null == All
  int? _selectedNodeId;
  final Set<int> _collapsedNodeIds = {};
  bool _tableCtrlInitialized = false;
  String? _lastWarnedDuplicateTable;
  bool _warnedDepthOver3 = false;

  @override
  void initState() {
    super.initState();
    _tableNumberFocus.addListener(() {
      if (!_tableNumberFocus.hasFocus) {
        _saveTableNumber();
      }
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _tableSaveDebounce?.cancel();
    _menuSearchCtrl.dispose();
    _menuSearchFocus.dispose();
    _tableNumberCtrl.dispose();
    _tableNumberFocus.dispose();
    super.dispose();
  }

  Future<void> _refreshOrder() async {
    ref.invalidate(billDetailProvider(widget.billId));
    ref.invalidate(menuItemsProvider);
    await ref.read(billSummariesProvider.notifier).refresh();
  }

  void _showSnack(String msg, {UndoAction? undoAction}) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(
        duration: undoAction != null
            ? const Duration(seconds: BistroConstants.undoSnackbarSeconds)
            : const Duration(seconds: 3),
        content: Text(msg),
        action: undoAction != null
            ? SnackBarAction(
                label: 'Undo',
                onPressed: _handleUndo,
              )
            : null,
      ),
    );
  }

  Future<void> _handleUndo() async {
    final restored = await ref.read(undoProvider.notifier).performUndo();
    if (restored != null) {
      await _refreshOrder();
      _showSnack('Restored.');
    }
  }

  Future<void> _saveTableNumber() async {
    final text = _tableNumberCtrl.text.trim();
    final repo = ref.read(billsRepositoryProvider);
    await repo.updateMeta(
      billId: widget.billId,
      tableNumber: text,
      updateTableNumber: true,
    );
    await _refreshOrder();
    if (text.isNotEmpty && _lastWarnedDuplicateTable != text.toLowerCase()) {
      final duplicate = await repo.hasOtherOpenTableOrder(
        billId: widget.billId,
        tableNumber: text,
      );
      if (duplicate && mounted) {
        _lastWarnedDuplicateTable = text.toLowerCase();
        _showSnack('Table $text already has an open order.');
      }
    }
  }

  Future<void> _handleReopenCheck(BillDetail detail) async {
    if (detail.bill.status == BillStatus.paid) {
      ref.read(reconfirmBillsProvider.notifier).markPending(detail.bill.id);
    }
  }

  Future<void> _quickAddItem(BillDetail detail, MenuItem item) async {
    final extras = ref.read(extrasProvider).valueOrNull ?? const [];
    final allowed =
        extras.where((e) => item.allowedExtraIds.contains(e.id) && e.isActive).toList();
    if (allowed.isNotEmpty) {
      await _showLineSheet(detail: detail, item: item);
      return;
    }

    final targetNodeId = _effectiveSelectedNodeId(detail);
    try {
      await _handleReopenCheck(detail);
      await ref.read(billsRepositoryProvider).addLine(
            billId: detail.bill.id,
            nodeId: targetNodeId,
            itemId: item.id,
            qty: 1,
          );
      await _refreshOrder();
    } catch (e) {
      _showSnack(e.toString());
    }
  }

  int _effectiveSelectedNodeId(BillDetail detail) {
    if (_selectedNodeId != null && detail.nodesById.containsKey(_selectedNodeId)) {
      return _selectedNodeId!;
    }
    return detail.rootNode.node.id;
  }

  Future<void> _showLineSheet({
    required BillDetail detail,
    MenuItem? item,
    OrderLine? existingLine,
  }) async {
    final allItems = ref.read(menuItemsProvider).valueOrNull ?? const [];
    final allExtras = ref.read(extrasProvider).valueOrNull ?? const [];
    final sym = ref.read(settingsProvider).valueOrNull?.currencySymbol ?? '₹';

    final resolvedItem = item ??
        allItems.where((i) => i.id == existingLine!.itemId).firstOrNull;
    final allowedIds = resolvedItem?.allowedExtraIds.toSet() ??
        existingLine?.extras.map((e) => e.extraId).toSet() ??
        <int>{};
    final allowedExtras =
        allExtras.where((e) => allowedIds.contains(e.id)).toList();

    var qty = existingLine?.qty ?? 1;
    final extraQtys = <int, int>{
      if (existingLine != null)
        for (final ex in existingLine.extras) ex.extraId: ex.qty,
    };
    final notesCtrl = TextEditingController(text: existingLine?.notes ?? '');
    final unitPrice = existingLine?.unitPriceMinor ?? resolvedItem!.priceMinor;
    final title = existingLine?.itemName ?? resolvedItem!.name;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.only(
            left: 16,
            right: 16,
            top: 16,
            bottom: 16 + MediaQuery.of(ctx).viewInsets.bottom,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(
                        title,
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    Text(
                      CurrencyFormatter.format(unitPrice, sym),
                      style: BistroTheme.tabular.copyWith(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Quantity', style: TextStyle(fontSize: 14)),
                    QtyStepper(
                      value: qty,
                      onChanged: (v) => setSheetState(() => qty = v),
                    ),
                  ],
                ),
                if (allowedExtras.isNotEmpty) ...[
                  const Divider(height: 20),
                  const Text(
                    'Extras',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                  for (final ex in allowedExtras)
                    if (ex.isActive || extraQtys.containsKey(ex.id))
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 4),
                        child: Row(
                          children: [
                            Checkbox(
                              value: (extraQtys[ex.id] ?? 0) > 0,
                              onChanged: (checked) {
                                setSheetState(() {
                                  if (checked == true) {
                                    extraQtys[ex.id] = 1;
                                  } else {
                                    extraQtys.remove(ex.id);
                                  }
                                });
                              },
                            ),
                            Expanded(
                              child: Text(
                                '${ex.name} (${CurrencyFormatter.format(ex.priceMinor, sym)})',
                                style: const TextStyle(fontSize: 13),
                              ),
                            ),
                            if ((extraQtys[ex.id] ?? 0) > 0)
                              QtyStepper(
                                value: extraQtys[ex.id]!,
                                min: 1,
                                max: 20,
                                onChanged: (v) =>
                                    setSheetState(() => extraQtys[ex.id] = v),
                              ),
                          ],
                        ),
                      ),
                ],
                const SizedBox(height: 10),
                TextField(
                  controller: notesCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Line notes (e.g. no onions)',
                  ),
                ),
                const SizedBox(height: 14),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      onPressed: () => Navigator.of(ctx).pop(),
                      child: const Text('Cancel'),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: () async {
                        final selectedExtras = extraQtys.entries
                            .where((e) => e.value > 0)
                            .map((e) => ExtraSelectionInput(
                                  extraId: e.key,
                                  qty: e.value,
                                ))
                            .toList();
                        try {
                          await _handleReopenCheck(detail);
                          final repo = ref.read(billsRepositoryProvider);
                          if (existingLine != null) {
                            await repo.updateLine(
                              billId: detail.bill.id,
                              lineId: existingLine.id,
                              qty: qty,
                              extras: selectedExtras,
                              notes: notesCtrl.text,
                            );
                          } else {
                            await repo.addLine(
                              billId: detail.bill.id,
                              nodeId: _effectiveSelectedNodeId(detail),
                              itemId: resolvedItem!.id,
                              qty: qty,
                              extras: selectedExtras,
                              notes: notesCtrl.text,
                            );
                          }
                          await _refreshOrder();
                          if (ctx.mounted) Navigator.of(ctx).pop();
                        } catch (e) {
                          _showSnack(e.toString());
                        }
                      },
                      child: Text(existingLine == null ? 'Add' : 'Apply'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
    notesCtrl.dispose();
  }

  Future<void> _showOrderNotesDialog(BillDetail detail) async {
    final ctrl = TextEditingController(text: detail.bill.notes ?? '');
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Order notes'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(hintText: 'Whole-bill note'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              await ref.read(billsRepositoryProvider).updateMeta(
                    billId: detail.bill.id,
                    notes: ctrl.text,
                    updateNotes: true,
                  );
              await _refreshOrder();
              if (ctx.mounted) Navigator.of(ctx).pop();
            },
            child: const Text('Apply'),
          ),
        ],
      ),
    );
    ctrl.dispose();
  }

  Future<void> _showVoidDialog(BillDetail detail) async {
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
                      billId: detail.bill.id,
                      reason: reason,
                    );
                ref.read(undoProvider.notifier).record(undo);
                await _refreshOrder();
                if (ctx.mounted) Navigator.of(ctx).pop();
                if (mounted) {
                  Navigator.of(context).pop();
                  _showSnack('Order voided.', undoAction: undo);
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

  Future<void> _promptAddNode({
    required BillDetail detail,
    required int parentNodeId,
  }) async {
    final parent = detail.nodesById[parentNodeId];
    if (parent == null) return;
    if (parent.depth >= BistroConstants.maxTreeDepth) {
      _showSnack('Maximum node depth of 5 reached.');
      return;
    }
    if (parent.depth >= BistroConstants.recommendedMaxTreeDepth &&
        !_warnedDepthOver3) {
      _warnedDepthOver3 = true;
      _showSnack('Nesting beyond 3 levels reduces readability.');
    }

    final defaultLabel = 'Round ${parent.children.length + 1}';
    final ctrl = TextEditingController(text: defaultLabel);
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Add node'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(labelText: 'Label'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              try {
                final newId = await ref.read(billsRepositoryProvider).addChildNode(
                      billId: detail.bill.id,
                      parentNodeId: parentNodeId,
                      label: ctrl.text,
                    );
                setState(() => _selectedNodeId = newId);
                await _refreshOrder();
                if (ctx.mounted) Navigator.of(ctx).pop();
              } catch (e) {
                _showSnack(e.toString());
              }
            },
            child: const Text('Add'),
          ),
        ],
      ),
    );
    ctrl.dispose();
  }

  Future<void> _showLineActionsSheet(BillDetail detail, OrderLine line) async {
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: const Text('Edit'),
              onTap: () {
                Navigator.of(ctx).pop();
                _showLineSheet(detail: detail, existingLine: line);
              },
            ),
            if (detail.flatNodes.length > 1)
              ListTile(
                title: const Text('Move to another node...'),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _showMoveLineDialog(detail, line);
                },
              ),
            ListTile(
              title: const Text('Duplicate'),
              onTap: () async {
                Navigator.of(ctx).pop();
                await _handleReopenCheck(detail);
                await ref.read(billsRepositoryProvider).duplicateLine(
                      billId: detail.bill.id,
                      lineId: line.id,
                    );
                await _refreshOrder();
              },
            ),
            ListTile(
              title: const Text(
                'Delete',
                style: TextStyle(color: BistroTheme.statusVoid),
              ),
              onTap: () {
                Navigator.of(ctx).pop();
                _confirmDeleteLine(detail, line);
              },
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _confirmDeleteLine(BillDetail detail, OrderLine line) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete line'),
        content: Text('Delete ${line.qty} x ${line.itemName}?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirm != true) return;
    await _handleReopenCheck(detail);
    final undo = await ref.read(billsRepositoryProvider).deleteLine(
          billId: detail.bill.id,
          lineId: line.id,
        );
    ref.read(undoProvider.notifier).record(undo);
    await _refreshOrder();
    _showSnack('Line deleted.', undoAction: undo);
  }

  Future<void> _showMoveLineDialog(BillDetail detail, OrderLine line) async {
    final candidates =
        detail.flatNodes.where((n) => n.node.id != line.nodeId).toList();
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Move line to node'),
        content: SizedBox(
          width: 300,
          child: ListView(
            shrinkWrap: true,
            children: [
              for (final c in candidates)
                ListTile(
                  dense: true,
                  title: Text(c.nodePath),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    await _handleReopenCheck(detail);
                    await ref.read(billsRepositoryProvider).moveLine(
                          billId: detail.bill.id,
                          lineId: line.id,
                          targetNodeId: c.node.id,
                        );
                    await _refreshOrder();
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showNodeActionsSheet(
    BillDetail detail,
    ComputedNode node,
  ) async {
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (!node.node.isRoot)
                ListTile(
                  title: const Text('Rename'),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    _promptRenameNode(detail, node);
                  },
                ),
              ListTile(
                title: const Text('Add child'),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _promptAddNode(detail: detail, parentNodeId: node.node.id);
                },
              ),
              if (!node.node.isRoot) ...[
                ListTile(
                  title: const Text('Add sibling'),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    _promptAddNode(
                      detail: detail,
                      parentNodeId: node.node.parentNodeId!,
                    );
                  },
                ),
                ListTile(
                  title: const Text('Move under...'),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    _showMoveNodeDialog(detail, node);
                  },
                ),
                ListTile(
                  title: const Text('Move up'),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    await ref.read(billsRepositoryProvider).reorderNode(
                          billId: detail.bill.id,
                          nodeId: node.node.id,
                          direction: -1,
                        );
                    await _refreshOrder();
                  },
                ),
                ListTile(
                  title: const Text('Move down'),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    await ref.read(billsRepositoryProvider).reorderNode(
                          billId: detail.bill.id,
                          nodeId: node.node.id,
                          direction: 1,
                        );
                    await _refreshOrder();
                  },
                ),
                ListTile(
                  title: const Text('Merge into parent'),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    try {
                      await ref
                          .read(billsRepositoryProvider)
                          .mergeNodeIntoParent(
                            billId: detail.bill.id,
                            nodeId: node.node.id,
                          );
                      setState(() => _selectedNodeId = node.node.parentNodeId);
                      await _refreshOrder();
                    } catch (e) {
                      _showSnack(e.toString());
                    }
                  },
                ),
                ListTile(
                  title: const Text(
                    'Delete',
                    style: TextStyle(color: BistroTheme.statusVoid),
                  ),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    _confirmDeleteNode(detail, node);
                  },
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _promptRenameNode(BillDetail detail, ComputedNode node) async {
    final ctrl = TextEditingController(text: node.node.label);
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Rename node'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(labelText: 'Label'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              try {
                await ref.read(billsRepositoryProvider).renameNode(
                      billId: detail.bill.id,
                      nodeId: node.node.id,
                      label: ctrl.text,
                    );
                await _refreshOrder();
                if (ctx.mounted) Navigator.of(ctx).pop();
              } catch (e) {
                _showSnack(e.toString());
              }
            },
            child: const Text('Apply'),
          ),
        ],
      ),
    );
    ctrl.dispose();
  }

  Future<void> _showMoveNodeDialog(BillDetail detail, ComputedNode node) async {
    final candidates =
        detail.flatNodes.where((n) => n.node.id != node.node.id).toList();
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Move node under'),
        content: SizedBox(
          width: 300,
          child: ListView(
            shrinkWrap: true,
            children: [
              for (final c in candidates)
                ListTile(
                  dense: true,
                  title: Text(c.nodePath),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    try {
                      await ref.read(billsRepositoryProvider).moveNode(
                            billId: detail.bill.id,
                            nodeId: node.node.id,
                            newParentId: c.node.id,
                          );
                      await _refreshOrder();
                    } catch (e) {
                      _showSnack(e.toString());
                    }
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _confirmDeleteNode(BillDetail detail, ComputedNode node) async {
    final isEmpty = node.children.isEmpty && node.lines.isEmpty;
    if (isEmpty) {
      final confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Delete node'),
          content: Text('Delete empty node "${node.node.label}"?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: const Text('Delete'),
            ),
          ],
        ),
      );
      if (confirm != true) return;
      final undo = await ref.read(billsRepositoryProvider).deleteNode(
            billId: detail.bill.id,
            nodeId: node.node.id,
            moveLinesToParent: true,
          );
      ref.read(undoProvider.notifier).record(undo);
      setState(() => _selectedNodeId = detail.rootNode.node.id);
      await _refreshOrder();
      _showSnack('Node deleted.', undoAction: undo);
      return;
    }

    var moveToParent = true;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: Text('Delete "${node.node.label}"'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              RadioListTile<bool>(
                dense: true,
                title: const Text('Move lines to parent'),
                value: true,
                groupValue: moveToParent,
                onChanged: (v) => setState(() => moveToParent = v!),
              ),
              RadioListTile<bool>(
                dense: true,
                title: const Text('Delete subtree'),
                value: false,
                groupValue: moveToParent,
                onChanged: (v) => setState(() => moveToParent = v!),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: const Text('Confirm'),
            ),
          ],
        ),
      ),
    );
    if (confirmed != true) return;

    await _handleReopenCheck(detail);
    final undo = await ref.read(billsRepositoryProvider).deleteNode(
          billId: detail.bill.id,
          nodeId: node.node.id,
          moveLinesToParent: moveToParent,
        );
    ref.read(undoProvider.notifier).record(undo);
    setState(() => _selectedNodeId = detail.rootNode.node.id);
    await _refreshOrder();
    _showSnack('Node deleted.', undoAction: undo);
  }

  Future<void> _printSlip(BillDetail detail, AppSettings settings) async {
    final result = await ref
        .read(slipPdfServiceProvider)
        .printOrSaveSlip(detail: detail, settings: settings);
    if (!mounted) return;
    if (!result.printed && result.fallbackSavedPath != null) {
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Slip saved as PDF'),
          content: Text('Print unavailable. Saved to:\n${result.fallbackSavedPath}'),
          actions: [
            TextButton(
              onPressed: () => OpenFilex.open(result.fallbackSavedPath!),
              child: const Text('Open'),
            ),
            TextButton(
              onPressed: () =>
                  Share.shareXFiles([XFile(result.fallbackSavedPath!)]),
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
    final detailAsync = ref.watch(billDetailProvider(widget.billId));
    final settingsAsync = ref.watch(settingsProvider);
    final categoriesAsync = ref.watch(categoriesProvider);
    final itemsAsync = ref.watch(menuItemsProvider);
    ref.watch(extrasProvider);
    final reconfirmIds = ref.watch(reconfirmBillsProvider);

    final settings = settingsAsync.valueOrNull ??
        AppSettings.fromMap(BistroConstants.defaultSettings);
    final sym = settings.currencySymbol;

    return detailAsync.when(
      loading: () => const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      ),
      error: (e, _) => Scaffold(
        appBar: AppBar(title: const Text('Order')),
        body: Center(child: Text(e.toString())),
      ),
      data: (detail) {
        if (detail == null) {
          return Scaffold(
            appBar: AppBar(title: const Text('Order')),
            body: const Center(child: Text('Order not found.')),
          );
        }

        if (!_tableCtrlInitialized) {
          _tableNumberCtrl.text = detail.bill.tableNumber ?? '';
          _tableCtrlInitialized = true;
        }
        final selectedNodeId = _effectiveSelectedNodeId(detail);

        return CallbackShortcuts(
          bindings: {
            const SingleActivator(LogicalKeyboardKey.f3): () {
              _menuSearchFocus.requestFocus();
            },
            const SingleActivator(LogicalKeyboardKey.escape): () {
              if (_menuQuery.isNotEmpty) {
                _menuSearchCtrl.clear();
                setState(() => _menuQuery = '');
              } else {
                Navigator.of(context).maybePop();
              }
            },
            const SingleActivator(LogicalKeyboardKey.keyZ, control: true): () {
              _handleUndo();
            },
            const SingleActivator(LogicalKeyboardKey.keyE, control: true): () {
              Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => ExportScreen(initialBillId: detail.bill.id),
                ),
              );
            },
            const SingleActivator(LogicalKeyboardKey.keyP, control: true): () {
              _printSlip(detail, settings);
            },
          },
          child: Focus(
            autofocus: true,
            child: Scaffold(
              appBar: AppBar(
                title: Text('Order #${detail.bill.orderNumber}'),
                centerTitle: true,
                actions: [
                  PopupMenuButton<BillStatus>(
                    tooltip: '',
                    onSelected: (next) async {
                      if (next == detail.bill.status) return;
                      if (next == BillStatus.sent &&
                          detail.bill.status == BillStatus.open) {
                        await ref
                            .read(billsRepositoryProvider)
                            .markSent(detail.bill.id);
                        await _refreshOrder();
                      } else if (next == BillStatus.paid) {
                        if (detail.totalItemCount == 0) {
                          _showSnack('No items.');
                          return;
                        }
                        await showPaymentSheet(
                          context,
                          ref,
                          initialDetail: detail,
                          currencySymbol: sym,
                        );
                      } else if (next == BillStatus.voided) {
                        await _showVoidDialog(detail);
                      }
                    },
                    itemBuilder: (_) => [
                      const PopupMenuItem(
                        value: BillStatus.open,
                        child: Text('Open'),
                      ),
                      if (detail.bill.status == BillStatus.open)
                        const PopupMenuItem(
                          value: BillStatus.sent,
                          child: Text('Sent'),
                        ),
                      const PopupMenuItem(
                        value: BillStatus.paid,
                        child: Text('Paid'),
                      ),
                      const PopupMenuItem(
                        value: BillStatus.voided,
                        child: Text('Void'),
                      ),
                    ],
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      child: StatusPill(status: detail.bill.status),
                    ),
                  ),
                  PopupMenuButton<String>(
                    icon: const Icon(Icons.more_vert),
                    onSelected: (action) async {
                      switch (action) {
                        case 'print':
                          await _printSlip(detail, settings);
                        case 'export':
                          if (!mounted) return;
                          await Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => ExportScreen(
                                initialBillId: detail.bill.id,
                              ),
                            ),
                          );
                        case 'notes':
                          await _showOrderNotesDialog(detail);
                        case 'collapse_all':
                          setState(() {
                            _collapsedNodeIds
                              ..clear()
                              ..addAll(detail.flatNodes.map((n) => n.node.id));
                          });
                        case 'expand_all':
                          setState(() => _collapsedNodeIds.clear());
                      }
                    },
                    itemBuilder: (_) => [
                      const PopupMenuItem(
                        value: 'print',
                        child: Text('Print slip'),
                      ),
                      const PopupMenuItem(
                        value: 'export',
                        child: Text('Export this order'),
                      ),
                      const PopupMenuItem(
                        value: 'notes',
                        child: Text('Notes'),
                      ),
                      if (!detail.isSingleNode) ...[
                        const PopupMenuItem(
                          value: 'collapse_all',
                          child: Text('Collapse all'),
                        ),
                        const PopupMenuItem(
                          value: 'expand_all',
                          child: Text('Expand all'),
                        ),
                      ],
                    ],
                  ),
                ],
              ),
              body: Column(
                children: [
                  _buildMetaStrip(detail, settings),
                  const Divider(height: 1),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        final wide = constraints.maxWidth >= 720;
                        final treePane = _buildTreePane(
                          detail: detail,
                          sym: sym,
                          selectedNodeId: selectedNodeId,
                        );
                        final menuPane = _buildMenuPane(
                          detail: detail,
                          sym: sym,
                          categoriesAsync: categoriesAsync,
                          itemsAsync: itemsAsync,
                        );

                        if (wide) {
                          return Row(
                            children: [
                              Expanded(flex: 6, child: menuPane),
                              const VerticalDivider(width: 1),
                              Expanded(flex: 4, child: treePane),
                            ],
                          );
                        }
                        return Column(
                          children: [
                            Expanded(flex: 4, child: treePane),
                            const Divider(height: 1),
                            Expanded(flex: 6, child: menuPane),
                          ],
                        );
                      },
                    ),
                  ),
                  _buildBottomTotalBar(detail, sym, reconfirmIds),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildMetaStrip(BillDetail detail, AppSettings settings) {
    final isTable = detail.bill.tableOrTakeaway == TableOrTakeaway.table;
    return Container(
      color: BistroTheme.surface,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      child: Row(
        children: [
          SegmentedButton<TableOrTakeaway>(
            showSelectedIcon: false,
            style: ButtonStyle(
              visualDensity: VisualDensity.compact,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            segments: const [
              ButtonSegment(value: TableOrTakeaway.table, label: Text('Table')),
              ButtonSegment(
                value: TableOrTakeaway.takeaway,
                label: Text('Takeaway'),
              ),
            ],
            selected: {detail.bill.tableOrTakeaway},
            onSelectionChanged: (sel) async {
              await ref.read(billsRepositoryProvider).updateMeta(
                    billId: detail.bill.id,
                    tableOrTakeaway: sel.first,
                  );
              await _refreshOrder();
            },
          ),
          if (isTable && settings.tableNumberEnabled) ...[
            const SizedBox(width: 10),
            SizedBox(
              width: 110,
              child: TextField(
                controller: _tableNumberCtrl,
                focusNode: _tableNumberFocus,
                decoration: const InputDecoration(
                  hintText: 'Table #',
                  isDense: true,
                ),
                onChanged: (_) {
                  _tableSaveDebounce?.cancel();
                  _tableSaveDebounce = Timer(
                    const Duration(milliseconds: 250),
                    _saveTableNumber,
                  );
                },
                onSubmitted: (_) {
                  _tableSaveDebounce?.cancel();
                  _saveTableNumber();
                },
              ),
            ),
          ],
          if (detail.bill.notes != null && detail.bill.notes!.isNotEmpty) ...[
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                detail.bill.notes!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 12,
                  color: BistroTheme.inkMuted,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildTreePane({
    required BillDetail detail,
    required String sym,
    required int selectedNodeId,
  }) {
    return Column(
      children: [
        Container(
          color: BistroTheme.bg,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                '#${detail.bill.orderNumber}',
                style: BistroTheme.tabular.copyWith(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: BistroTheme.inkMuted,
                ),
              ),
              OutlinedButton.icon(
                onPressed: () => _promptAddNode(
                  detail: detail,
                  parentNodeId: selectedNodeId,
                ),
                style: OutlinedButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                ),
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add node', style: TextStyle(fontSize: 12)),
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        Expanded(
          child: NodeTreeView(
            detail: detail,
            currencySymbol: sym,
            selectedNodeId: selectedNodeId,
            collapsedNodeIds: _collapsedNodeIds,
            onSelectNode: (id) => setState(() => _selectedNodeId = id),
            onToggleCollapse: (id) => setState(() {
              if (_collapsedNodeIds.contains(id)) {
                _collapsedNodeIds.remove(id);
              } else {
                _collapsedNodeIds.add(id);
              }
            }),
            onTapLine: (line) =>
                _showLineSheet(detail: detail, existingLine: line),
            onLongPressLine: (line) => _showLineActionsSheet(detail, line),
            onLongPressNode: (node) => _showNodeActionsSheet(detail, node),
          ),
        ),
      ],
    );
  }

  Widget _buildMenuPane({
    required BillDetail detail,
    required String sym,
    required AsyncValue<List<dynamic>> categoriesAsync,
    required AsyncValue<List<MenuItem>> itemsAsync,
  }) {
    final categories =
        (categoriesAsync.valueOrNull ?? const []).where((c) => c.isActive).toList();
    final allItems =
        (itemsAsync.valueOrNull ?? const []).where((i) => i.isActive).toList();

    if (itemsAsync.isLoading) {
      return const Center(child: CircularProgressIndicator());
    }

    if (allItems.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('No items. Open Menu Manager.'),
            const SizedBox(height: 8),
            OutlinedButton(
              onPressed: () async {
                await Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const MenuManagerScreen()),
                );
                ref.invalidate(categoriesProvider);
                ref.invalidate(menuItemsProvider);
              },
              child: const Text('Menu Manager'),
            ),
          ],
        ),
      );
    }

    final catFiltered = _selectedCategoryId == null
        ? allItems
        : allItems.where((i) => i.categoryId == _selectedCategoryId).toList();
    final displayed = FzfSearch.filterAndRank(
      query: _menuQuery,
      items: catFiltered,
      labelOf: (item) => item.name,
      frequencyOf: (item) => item.recentFrequency,
    );

    final recentItems = allItems
        .where((i) => i.recentFrequency > 0)
        .toList()
      ..sort((a, b) {
        final f = b.recentFrequency.compareTo(a.recentFrequency);
        return f != 0 ? f : a.name.compareTo(b.name);
      });
    final recentTop =
        recentItems.take(BistroConstants.recentItemsLimit).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 6, 8, 4),
          child: TextField(
            controller: _menuSearchCtrl,
            focusNode: _menuSearchFocus,
            decoration: InputDecoration(
              hintText: 'Search menu...',
              prefixIcon: const Icon(Icons.search, size: 18),
              suffixIcon: _menuQuery.isNotEmpty
                  ? IconButton(
                      icon: const Icon(Icons.close, size: 16),
                      onPressed: () {
                        _menuSearchCtrl.clear();
                        setState(() => _menuQuery = '');
                      },
                    )
                  : null,
            ),
            onChanged: (val) {
              _debounce?.cancel();
              _debounce = Timer(
                const Duration(milliseconds: BistroConstants.searchDebounceMs),
                () {
                  if (mounted) setState(() => _menuQuery = val);
                },
              );
            },
          ),
        ),
        SizedBox(
          height: 36,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            children: [
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(
                  label: const Text('All'),
                  selected: _selectedCategoryId == null,
                  onSelected: (_) => setState(() => _selectedCategoryId = null),
                ),
              ),
              for (final cat in categories)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    label: Text(cat.name),
                    selected: _selectedCategoryId == cat.id,
                    onSelected: (_) =>
                        setState(() => _selectedCategoryId = cat.id),
                  ),
                ),
            ],
          ),
        ),
        if (_menuQuery.trim().isEmpty && recentTop.isNotEmpty) ...[
          SizedBox(
            height: 34,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              itemCount: recentTop.length,
              separatorBuilder: (_, __) => const SizedBox(width: 6),
              itemBuilder: (_, idx) {
                final item = recentTop[idx];
                return ActionChip(
                  label: Text(item.name, style: const TextStyle(fontSize: 12)),
                  onPressed: () => _quickAddItem(detail, item),
                );
              },
            ),
          ),
        ],
        const Divider(height: 1),
        Expanded(
          child: displayed.isEmpty
              ? const Center(child: Text('No matches.'))
              : LayoutBuilder(
                  builder: (context, constraints) {
                    final cols = constraints.maxWidth >= 600 ? 4 : 2;
                    return GridView.builder(
                      padding: const EdgeInsets.all(8),
                      gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: cols,
                        mainAxisSpacing: 6,
                        crossAxisSpacing: 6,
                        mainAxisExtent: 56,
                      ),
                      itemCount: displayed.length,
                      itemBuilder: (context, idx) {
                        final item = displayed[idx];
                        return Material(
                          color: BistroTheme.surface,
                          shape: RoundedRectangleBorder(
                            side: const BorderSide(color: BistroTheme.border),
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: InkWell(
                            onTap: () => _quickAddItem(detail, item),
                            onLongPress: () =>
                                _showLineSheet(detail: detail, item: item),
                            borderRadius: BorderRadius.circular(4),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 6,
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    item.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w500,
                                    ),
                                  ),
                                  Align(
                                    alignment: Alignment.bottomRight,
                                    child: Text(
                                      CurrencyFormatter.format(
                                        item.priceMinor,
                                        sym,
                                      ),
                                      style: BistroTheme.tabular.copyWith(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                        color: BistroTheme.inkMuted,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    );
                  },
                ),
        ),
      ],
    );
  }

  Widget _buildBottomTotalBar(
    BillDetail detail,
    String sym,
    Set<int> reconfirmIds,
  ) {
    final isAmber = detail.needsPaymentReconfirm ||
        reconfirmIds.contains(detail.bill.id);
    final badgeText = isAmber && !detail.needsPaymentReconfirm
        ? 'Payment needs re-confirm'
        : detail.paymentBadgeText(sym);
    final emptyBill = detail.totalItemCount == 0;

    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: const BoxDecoration(
        color: BistroTheme.surface,
        border: Border(top: BorderSide(color: BistroTheme.border)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Text(
                      'Total ',
                      style: TextStyle(
                        fontSize: 13,
                        color: BistroTheme.inkMuted,
                      ),
                    ),
                    Text(
                      CurrencyFormatter.format(detail.bill.totalMinor, sym),
                      style: BistroTheme.tabular.copyWith(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                  color: isAmber ? BistroTheme.warningBg : Colors.transparent,
                  child: Text(
                    badgeText,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: isAmber
                          ? BistroTheme.warningAmber
                          : BistroTheme.inkMuted,
                    ),
                  ),
                ),
              ],
            ),
          ),
          OutlinedButton(
            onPressed: detail.bill.status == BillStatus.open
                ? () async {
                    await ref
                        .read(billsRepositoryProvider)
                        .markSent(detail.bill.id);
                    await _refreshOrder();
                  }
                : null,
            child: const Text('Mark Sent'),
          ),
          const SizedBox(width: 6),
          Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              FilledButton(
                onPressed: emptyBill || detail.bill.status == BillStatus.voided
                    ? null
                    : () async {
                        await showPaymentSheet(
                          context,
                          ref,
                          initialDetail: detail,
                          currencySymbol: sym,
                        );
                      },
                child: const Text('Mark Paid'),
              ),
              if (emptyBill)
                const Text(
                  'No items.',
                  style: TextStyle(fontSize: 10, color: BistroTheme.inkMuted),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
