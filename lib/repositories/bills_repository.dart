import 'package:sqflite/sqflite.dart';
import '../core/constants.dart';
import '../core/currency.dart';
import '../core/errors.dart';
import '../db/daos/bill_dao.dart';
import '../db/daos/menu_dao.dart';
import '../db/daos/settings_dao.dart';
import '../db/database_helper.dart';
import '../models/bill.dart';
import '../models/bill_tree.dart';
import '../models/order_line.dart';
import '../models/order_node.dart';

class ExtraSelectionInput {
  const ExtraSelectionInput({required this.extraId, this.qty = 1});

  final int extraId;
  final int qty;
}

sealed class UndoAction {
  const UndoAction(this.label);
  final String label;
}

class UndoDeletedLine extends UndoAction {
  const UndoDeletedLine({
    required this.billId,
    required this.line,
    required this.autoPrunedNode,
    required this.prevStatus,
    required this.prevIsReopened,
    required this.prevOriginalPaidMinor,
  }) : super('Line deleted.');

  final int billId;
  final OrderLine line;
  final OrderNode? autoPrunedNode;
  final BillStatus prevStatus;
  final bool prevIsReopened;
  final int? prevOriginalPaidMinor;
}

class UndoDeletedNode extends UndoAction {
  const UndoDeletedNode({
    required this.billId,
    required this.deletedNodes,
    required this.deletedLines,
    required this.reassignedLineOriginalNodeIds,
    required this.prevStatus,
    required this.prevIsReopened,
    required this.prevOriginalPaidMinor,
  }) : super('Node deleted.');

  final int billId;
  final List<OrderNode> deletedNodes;
  final List<OrderLine> deletedLines;
  final Map<int, int> reassignedLineOriginalNodeIds;
  final BillStatus prevStatus;
  final bool prevIsReopened;
  final int? prevOriginalPaidMinor;
}

class UndoVoidedBill extends UndoAction {
  const UndoVoidedBill({
    required this.billId,
    required this.prevStatus,
    required this.prevVoidReason,
  }) : super('Order voided.');

  final int billId;
  final BillStatus prevStatus;
  final String? prevVoidReason;
}

class BillsRepository {
  BillsRepository(
    this._dbHelper, [
    this._billDao = const BillDao(),
    this._menuDao = const MenuDao(),
    this._settingsDao = const SettingsDao(),
  ]);

  final BistroDatabase _dbHelper;
  final BillDao _billDao;
  final MenuDao _menuDao;
  final SettingsDao _settingsDao;

  Future<List<BillSummary>> listSummaries() async {
    final db = await _dbHelper.database;
    return _billDao.listSummaries(db);
  }

  Future<BillDetail?> fetchDetail(int billId) async {
    final db = await _dbHelper.database;
    return _billDao.fetchDetail(db, billId);
  }

  Future<List<BillDetail>> fetchDetailsInScope({
    int? billId,
    String? startUtcIso,
    String? endUtcExclusiveIso,
    bool includeVoid = false,
  }) async {
    final db = await _dbHelper.database;
    return _billDao.fetchDetailsInScope(
      db,
      billId: billId,
      startUtcIso: startUtcIso,
      endUtcExclusiveIso: endUtcExclusiveIso,
      includeVoid: includeVoid,
    );
  }

  Future<int> createBill({
    TableOrTakeaway tableOrTakeaway = TableOrTakeaway.table,
    String? tableNumber,
    String? notes,
  }) async {
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final rawNext = await _settingsDao.getValue(
        txn,
        BistroConstants.settingNextOrderNumber,
      );
      var orderNumber = int.tryParse(rawNext ?? '1') ?? 1;
      if (orderNumber < 1) orderNumber = 1;
      // Guard against collision after counter reset.
      while (true) {
        final existing = await txn.query(
          'bills',
          columns: ['id'],
          where: 'order_number = ?',
          whereArgs: [orderNumber],
          limit: 1,
        );
        if (existing.isEmpty) break;
        orderNumber++;
      }

      await _settingsDao.setValue(
        txn,
        BistroConstants.settingNextOrderNumber,
        (orderNumber + 1).toString(),
      );

      final nowIso = BistroDates.nowUtcIso();
      final cleanTable =
          (tableNumber == null || tableNumber.trim().isEmpty)
              ? null
              : tableNumber.trim();
      final cleanNotes =
          (notes == null || notes.trim().isEmpty) ? null : notes.trim();

      final billId = await txn.insert('bills', {
        'order_number': orderNumber,
        'created_at': nowIso,
        'updated_at': nowIso,
        'status': BillStatus.open.dbValue,
        'table_or_takeaway': tableOrTakeaway.dbValue,
        'table_number': cleanTable,
        'notes': cleanNotes,
        'total_minor': 0,
        'is_reopened': 0,
        'original_paid_minor': null,
        'void_reason': null,
        'day_closed_at': null,
      });

      await txn.insert('order_nodes', {
        'bill_id': billId,
        'parent_node_id': null,
        'label': BistroConstants.rootNodeLabel,
        'sort_order': 0,
        'created_at': nowIso,
        'updated_at': nowIso,
        'sent_at': null,
      });

      return billId;
    });
  }

  Future<bool> hasOtherOpenTableOrder({
    required int billId,
    required String tableNumber,
  }) async {
    final trimmed = tableNumber.trim();
    if (trimmed.isEmpty) return false;
    final db = await _dbHelper.database;
    final rows = await db.rawQuery('''
      SELECT COUNT(*) AS cnt
      FROM bills
      WHERE id != ?
        AND status IN ('open', 'sent')
        AND table_or_takeaway = 'table'
        AND LOWER(TRIM(COALESCE(table_number, ''))) = LOWER(?)
    ''', [billId, trimmed]);
    return ((rows.first['cnt'] as int?) ?? 0) > 0;
  }

  Future<void> updateMeta({
    required int billId,
    TableOrTakeaway? tableOrTakeaway,
    String? tableNumber,
    bool updateTableNumber = false,
    String? notes,
    bool updateNotes = false,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final map = <String, Object?>{'updated_at': BistroDates.nowUtcIso()};
      if (tableOrTakeaway != null) {
        map['table_or_takeaway'] = tableOrTakeaway.dbValue;
      }
      if (updateTableNumber) {
        final t = tableNumber?.trim();
        map['table_number'] = (t == null || t.isEmpty) ? null : t;
      }
      if (updateNotes) {
        final n = notes?.trim();
        map['notes'] = (n == null || n.isEmpty) ? null : n;
      }
      await txn.update('bills', map, where: 'id = ?', whereArgs: [billId]);
    });
  }

  Future<int> addLine({
    required int billId,
    required int nodeId,
    required int itemId,
    int qty = 1,
    List<ExtraSelectionInput> extras = const [],
    String? notes,
  }) async {
    if (qty <= 0) {
      throw const BistroException('Quantity must be at least 1.');
    }
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final targetNode = before.nodesById[nodeId];
      if (targetNode == null) {
        throw const BistroException('Target node not found.');
      }

      final itemRows = await txn.query(
        'items',
        where: 'id = ?',
        whereArgs: [itemId],
        limit: 1,
      );
      if (itemRows.isEmpty) {
        throw const BistroException('Item not found.');
      }
      final unitPriceMinor = itemRows.first['price_minor']! as int;
      final allowedIds = await _menuDao.getAllowedExtraIds(txn, itemId);

      final resolvedExtras = <({int extraId, int priceMinor, int qty})>[];
      for (final ex in extras) {
        if (ex.qty <= 0) continue;
        if (!allowedIds.contains(ex.extraId)) {
          throw const WhitelistException();
        }
        final exRows = await txn.query(
          'extras',
          where: 'id = ?',
          whereArgs: [ex.extraId],
          limit: 1,
        );
        if (exRows.isEmpty) {
          throw const WhitelistException();
        }
        resolvedExtras.add((
          extraId: ex.extraId,
          priceMinor: exRows.first['price_minor']! as int,
          qty: ex.qty,
        ));
      }

      final lineTotal = OrderLine.computeLineTotal(
        unitPriceMinor: unitPriceMinor,
        qty: qty,
        extras: resolvedExtras
            .map((e) => (priceMinor: e.priceMinor, qty: e.qty))
            .toList(),
      );

      final nowIso = BistroDates.nowUtcIso();
      final cleanNotes =
          (notes == null || notes.trim().isEmpty) ? null : notes.trim();

      final lineId = await txn.insert('order_lines', {
        'node_id': nodeId,
        'item_id': itemId,
        'qty': qty,
        'unit_price_minor': unitPriceMinor,
        'line_total_minor': lineTotal,
        'notes': cleanNotes,
        'created_at': nowIso,
      });

      for (final ex in resolvedExtras) {
        await txn.insert('order_line_extras', {
          'order_line_id': lineId,
          'extra_id': ex.extraId,
          'price_minor': ex.priceMinor,
          'qty': ex.qty,
        });
      }

      await txn.update(
        'order_nodes',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [nodeId],
      );

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);
      return lineId;
    });
  }

  Future<void> updateLine({
    required int billId,
    required int lineId,
    required int qty,
    required List<ExtraSelectionInput> extras,
    String? notes,
  }) async {
    if (qty <= 0) {
      throw const BistroException('Quantity must be at least 1.');
    }
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final existingLine =
          before.flatLines.where((l) => l.id == lineId).firstOrNull;
      if (existingLine == null) {
        throw const BistroException('Line not found.');
      }

      final allowedIds =
          await _menuDao.getAllowedExtraIds(txn, existingLine.itemId);
      final existingPriceByExtra = <int, int>{
        for (final ex in existingLine.extras) ex.extraId: ex.priceMinor,
      };

      final resolvedExtras = <({int extraId, int priceMinor, int qty})>[];
      for (final ex in extras) {
        if (ex.qty <= 0) continue;
        if (!allowedIds.contains(ex.extraId)) {
          throw const WhitelistException();
        }
        int priceMinor;
        if (existingPriceByExtra.containsKey(ex.extraId)) {
          priceMinor = existingPriceByExtra[ex.extraId]!;
        } else {
          final exRows = await txn.query(
            'extras',
            where: 'id = ?',
            whereArgs: [ex.extraId],
            limit: 1,
          );
          if (exRows.isEmpty) throw const WhitelistException();
          priceMinor = exRows.first['price_minor']! as int;
        }
        resolvedExtras.add((
          extraId: ex.extraId,
          priceMinor: priceMinor,
          qty: ex.qty,
        ));
      }

      final lineTotal = OrderLine.computeLineTotal(
        unitPriceMinor: existingLine.unitPriceMinor,
        qty: qty,
        extras: resolvedExtras
            .map((e) => (priceMinor: e.priceMinor, qty: e.qty))
            .toList(),
      );

      final nowIso = BistroDates.nowUtcIso();
      final cleanNotes =
          (notes == null || notes.trim().isEmpty) ? null : notes.trim();

      await txn.update(
        'order_lines',
        {
          'qty': qty,
          'line_total_minor': lineTotal,
          'notes': cleanNotes,
        },
        where: 'id = ?',
        whereArgs: [lineId],
      );

      await txn.delete(
        'order_line_extras',
        where: 'order_line_id = ?',
        whereArgs: [lineId],
      );
      for (final ex in resolvedExtras) {
        await txn.insert('order_line_extras', {
          'order_line_id': lineId,
          'extra_id': ex.extraId,
          'price_minor': ex.priceMinor,
          'qty': ex.qty,
        });
      }

      await txn.update(
        'order_nodes',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [existingLine.nodeId],
      );

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);
    });
  }

  Future<int> duplicateLine({
    required int billId,
    required int lineId,
  }) async {
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final existingLine =
          before.flatLines.where((l) => l.id == lineId).firstOrNull;
      if (existingLine == null) {
        throw const BistroException('Line not found.');
      }

      final nowIso = BistroDates.nowUtcIso();
      final newLineId = await txn.insert('order_lines', {
        'node_id': existingLine.nodeId,
        'item_id': existingLine.itemId,
        'qty': existingLine.qty,
        'unit_price_minor': existingLine.unitPriceMinor,
        'line_total_minor': existingLine.lineTotalMinor,
        'notes': existingLine.notes,
        'created_at': nowIso,
      });

      for (final ex in existingLine.extras) {
        await txn.insert('order_line_extras', {
          'order_line_id': newLineId,
          'extra_id': ex.extraId,
          'price_minor': ex.priceMinor,
          'qty': ex.qty,
        });
      }

      await txn.update(
        'order_nodes',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [existingLine.nodeId],
      );

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);
      return newLineId;
    });
  }

  Future<void> moveLine({
    required int billId,
    required int lineId,
    required int targetNodeId,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final line = before.flatLines.where((l) => l.id == lineId).firstOrNull;
      if (line == null) throw const BistroException('Line not found.');
      final targetNode = before.nodesById[targetNodeId];
      if (targetNode == null) {
        throw const BistroException('Target node not found.');
      }
      if (line.nodeId == targetNodeId) return;

      final oldNodeId = line.nodeId;
      final nowIso = BistroDates.nowUtcIso();

      await txn.update(
        'order_lines',
        {'node_id': targetNodeId},
        where: 'id = ?',
        whereArgs: [lineId],
      );
      await txn.update(
        'order_nodes',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [targetNodeId],
      );

      // Auto-prune old node if it became an empty non-root leaf.
      final oldComputed = before.nodesById[oldNodeId];
      if (oldComputed != null &&
          !oldComputed.node.isRoot &&
          oldComputed.children.isEmpty &&
          oldComputed.lines.length == 1) {
        await txn.delete('order_nodes', where: 'id = ?', whereArgs: [oldNodeId]);
      } else {
        await txn.update(
          'order_nodes',
          {'updated_at': nowIso},
          where: 'id = ?',
          whereArgs: [oldNodeId],
        );
      }

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);
    });
  }

  Future<UndoDeletedLine> deleteLine({
    required int billId,
    required int lineId,
  }) async {
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final line = before.flatLines.where((l) => l.id == lineId).firstOrNull;
      if (line == null) throw const BistroException('Line not found.');

      final parentComputed = before.nodesById[line.nodeId];
      final nowIso = BistroDates.nowUtcIso();

      await txn.delete('order_lines', where: 'id = ?', whereArgs: [lineId]);

      OrderNode? prunedNode;
      if (parentComputed != null &&
          !parentComputed.node.isRoot &&
          parentComputed.children.isEmpty &&
          parentComputed.lines.length == 1) {
        prunedNode = parentComputed.node;
        await txn.delete(
          'order_nodes',
          where: 'id = ?',
          whereArgs: [parentComputed.node.id],
        );
      } else {
        await txn.update(
          'order_nodes',
          {'updated_at': nowIso},
          where: 'id = ?',
          whereArgs: [line.nodeId],
        );
      }

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);

      return UndoDeletedLine(
        billId: billId,
        line: line,
        autoPrunedNode: prunedNode,
        prevStatus: before.bill.status,
        prevIsReopened: before.bill.isReopened,
        prevOriginalPaidMinor: before.bill.originalPaidMinor,
      );
    });
  }

  Future<int> addChildNode({
    required int billId,
    required int parentNodeId,
    String? label,
  }) async {
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final parent = detail.nodesById[parentNodeId];
      if (parent == null) {
        throw const BistroException('Parent node not found.');
      }
      if (parent.depth >= BistroConstants.maxTreeDepth) {
        throw const TreeDepthException();
      }

      final trimmed = label?.trim() ?? '';
      final finalLabel = trimmed.isNotEmpty
          ? trimmed
          : 'Round ${parent.children.length + 1}';

      final nowIso = BistroDates.nowUtcIso();
      final nextOrder = parent.children.isEmpty
          ? 0
          : parent.children
                  .map((c) => c.node.sortOrder)
                  .reduce((a, b) => a > b ? a : b) +
              1;

      final newId = await txn.insert('order_nodes', {
        'bill_id': billId,
        'parent_node_id': parentNodeId,
        'label': finalLabel,
        'sort_order': nextOrder,
        'created_at': nowIso,
        'updated_at': nowIso,
        'sent_at': null,
      });

      await txn.update(
        'bills',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [billId],
      );

      return newId;
    });
  }

  Future<int> addSiblingNode({
    required int billId,
    required int siblingOfNodeId,
    String? label,
  }) async {
    final db = await _dbHelper.database;
    final detail = await _requireDetail(db, billId);
    final node = detail.nodesById[siblingOfNodeId];
    if (node == null) throw const BistroException('Node not found.');
    if (node.node.isRoot || node.node.parentNodeId == null) {
      throw const RootImmutableException();
    }
    return addChildNode(
      billId: billId,
      parentNodeId: node.node.parentNodeId!,
      label: label,
    );
  }

  Future<void> renameNode({
    required int billId,
    required int nodeId,
    required String label,
  }) async {
    final trimmed = label.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Node label cannot be empty.');
    }
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final target = detail.nodesById[nodeId];
      if (target == null) throw const BistroException('Node not found.');
      if (target.node.isRoot) throw const RootImmutableException();
      final nowIso = BistroDates.nowUtcIso();
      await txn.update(
        'order_nodes',
        {'label': trimmed, 'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [nodeId],
      );
      await txn.update(
        'bills',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }

  Future<void> reorderNode({
    required int billId,
    required int nodeId,
    required int direction,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final target = detail.nodesById[nodeId];
      if (target == null || target.node.isRoot) return;
      final parent = detail.nodesById[target.node.parentNodeId!];
      if (parent == null) return;
      final siblings = [...parent.children];
      final idx = siblings.indexWhere((c) => c.node.id == nodeId);
      final newIdx = idx + direction;
      if (idx < 0 || newIdx < 0 || newIdx >= siblings.length) return;
      final moved = siblings.removeAt(idx);
      siblings.insert(newIdx, moved);
      final nowIso = BistroDates.nowUtcIso();
      for (var i = 0; i < siblings.length; i++) {
        await txn.update(
          'order_nodes',
          {'sort_order': i, 'updated_at': nowIso},
          where: 'id = ?',
          whereArgs: [siblings[i].node.id],
        );
      }
      await txn.update(
        'bills',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }

  Future<void> moveNode({
    required int billId,
    required int nodeId,
    required int newParentId,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final node = detail.nodesById[nodeId];
      final newParent = detail.nodesById[newParentId];
      if (node == null || newParent == null) {
        throw const BistroException('Node not found.');
      }
      if (node.node.isRoot) throw const RootImmutableException();
      if (nodeId == newParentId || _isDescendant(node, newParentId)) {
        throw const CycleMoveException();
      }
      final subtreeHeight = _subtreeHeight(node);
      if (newParent.depth + subtreeHeight > BistroConstants.maxTreeDepth) {
        throw const TreeDepthException();
      }

      final nowIso = BistroDates.nowUtcIso();
      final nextOrder = newParent.children.isEmpty
          ? 0
          : newParent.children
                  .map((c) => c.node.sortOrder)
                  .reduce((a, b) => a > b ? a : b) +
              1;

      await txn.update(
        'order_nodes',
        {
          'parent_node_id': newParentId,
          'sort_order': nextOrder,
          'updated_at': nowIso,
        },
        where: 'id = ?',
        whereArgs: [nodeId],
      );
      await txn.update(
        'bills',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }

  Future<void> mergeNodeIntoParent({
    required int billId,
    required int nodeId,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final target = detail.nodesById[nodeId];
      if (target == null) throw const BistroException('Node not found.');
      if (target.node.isRoot || target.node.parentNodeId == null) {
        throw const RootImmutableException();
      }

      final parentId = target.node.parentNodeId!;
      final parent = detail.nodesById[parentId]!;
      final nowIso = BistroDates.nowUtcIso();

      await txn.update(
        'order_lines',
        {'node_id': parentId},
        where: 'node_id = ?',
        whereArgs: [nodeId],
      );

      var nextOrder = parent.children.isEmpty
          ? 0
          : parent.children
                  .map((c) => c.node.sortOrder)
                  .reduce((a, b) => a > b ? a : b) +
              1;
      for (final child in target.children) {
        await txn.update(
          'order_nodes',
          {
            'parent_node_id': parentId,
            'sort_order': nextOrder++,
            'updated_at': nowIso,
          },
          where: 'id = ?',
          whereArgs: [child.node.id],
        );
      }

      await txn.delete('order_nodes', where: 'id = ?', whereArgs: [nodeId]);
      await txn.update(
        'order_nodes',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [parentId],
      );
      await txn.update(
        'bills',
        {'updated_at': nowIso},
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }

  Future<UndoDeletedNode> deleteNode({
    required int billId,
    required int nodeId,
    required bool moveLinesToParent,
  }) async {
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final before = await _requireDetail(txn, billId);
      final target = before.nodesById[nodeId];
      if (target == null) throw const BistroException('Node not found.');
      if (target.node.isRoot || target.node.parentNodeId == null) {
        throw const RootImmutableException();
      }

      final parentId = target.node.parentNodeId!;
      final subtreeNodes = <OrderNode>[];
      final subtreeLines = <OrderLine>[];
      void collectPostOrder(ComputedNode cur) {
        for (final c in cur.children) {
          collectPostOrder(c);
        }
        subtreeNodes.add(cur.node);
        subtreeLines.addAll(cur.lines);
      }

      collectPostOrder(target);

      final reassigned = <int, int>{};
      final nowIso = BistroDates.nowUtcIso();

      if (moveLinesToParent) {
        for (final line in subtreeLines) {
          reassigned[line.id] = line.nodeId;
          await txn.update(
            'order_lines',
            {'node_id': parentId},
            where: 'id = ?',
            whereArgs: [line.id],
          );
        }
        for (final n in subtreeNodes) {
          await txn.delete('order_nodes', where: 'id = ?', whereArgs: [n.id]);
        }
        await txn.update(
          'order_nodes',
          {'updated_at': nowIso},
          where: 'id = ?',
          whereArgs: [parentId],
        );
      } else {
        for (final n in subtreeNodes) {
          await txn.delete('order_nodes', where: 'id = ?', whereArgs: [n.id]);
        }
        await txn.update(
          'order_nodes',
          {'updated_at': nowIso},
          where: 'id = ?',
          whereArgs: [parentId],
        );
      }

      await _finalizeBillAfterMutation(txn, before: before, nowIso: nowIso);

      return UndoDeletedNode(
        billId: billId,
        deletedNodes: subtreeNodes.reversed.toList(),
        deletedLines: moveLinesToParent ? const [] : subtreeLines,
        reassignedLineOriginalNodeIds: reassigned,
        prevStatus: before.bill.status,
        prevIsReopened: before.bill.isReopened,
        prevOriginalPaidMinor: before.bill.originalPaidMinor,
      );
    });
  }

  Future<void> markSent(int billId) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      if (detail.bill.status != BillStatus.open) return;
      final nowIso = BistroDates.nowUtcIso();
      await txn.update(
        'bills',
        {'status': BillStatus.sent.dbValue, 'updated_at': nowIso},
        where: 'id = ? AND status = ?',
        whereArgs: [billId, BillStatus.open.dbValue],
      );
      await txn.update(
        'order_nodes',
        {'sent_at': nowIso},
        where: 'bill_id = ? AND sent_at IS NULL',
        whereArgs: [billId],
      );
    });
  }

  Future<UndoVoidedBill> voidBill({
    required int billId,
    required String reason,
  }) async {
    final trimmed = reason.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Void reason is required.');
    }
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final detail = await _requireDetail(txn, billId);
      final nowIso = BistroDates.nowUtcIso();
      await txn.update(
        'bills',
        {
          'status': BillStatus.voided.dbValue,
          'void_reason': trimmed,
          'updated_at': nowIso,
        },
        where: 'id = ?',
        whereArgs: [billId],
      );
      return UndoVoidedBill(
        billId: billId,
        prevStatus: detail.bill.status,
        prevVoidReason: detail.bill.voidReason,
      );
    });
  }

  Future<int> duplicateBill(int sourceBillId) async {
    final db = await _dbHelper.database;
    final source = await _billDao.fetchDetail(db, sourceBillId);
    if (source == null) {
      throw const BistroException('Source order not found.');
    }

    final newBillId = await createBill(
      tableOrTakeaway: source.bill.tableOrTakeaway,
      tableNumber: source.bill.tableNumber,
      notes: source.bill.notes,
    );

    await db.transaction((txn) async {
      final destDetail = await _requireDetail(txn, newBillId);
      final nodeMap = <int, int>{
        source.rootNode.node.id: destDetail.rootNode.node.id,
      };
      final nowIso = BistroDates.nowUtcIso();

      Future<void> copyNode(ComputedNode srcNode) async {
        final destNodeId = nodeMap[srcNode.node.id]!;
        for (final line in srcNode.lines) {
          final allowed = await _menuDao.getAllowedExtraIds(txn, line.itemId);
          final itemRows = await txn.query(
            'items',
            where: 'id = ?',
            whereArgs: [line.itemId],
            limit: 1,
          );
          final unitPrice = itemRows.isNotEmpty
              ? itemRows.first['price_minor']! as int
              : line.unitPriceMinor;
          final validExtras = <({int extraId, int priceMinor, int qty})>[];
          for (final ex in line.extras) {
            if (!allowed.contains(ex.extraId)) continue;
            final exRows = await txn.query(
              'extras',
              where: 'id = ?',
              whereArgs: [ex.extraId],
              limit: 1,
            );
            final exPrice = exRows.isNotEmpty
                ? exRows.first['price_minor']! as int
                : ex.priceMinor;
            validExtras.add((
              extraId: ex.extraId,
              priceMinor: exPrice,
              qty: ex.qty,
            ));
          }
          final lineTotal = OrderLine.computeLineTotal(
            unitPriceMinor: unitPrice,
            qty: line.qty,
            extras: validExtras
                .map((e) => (priceMinor: e.priceMinor, qty: e.qty))
                .toList(),
          );
          final newLineId = await txn.insert('order_lines', {
            'node_id': destNodeId,
            'item_id': line.itemId,
            'qty': line.qty,
            'unit_price_minor': unitPrice,
            'line_total_minor': lineTotal,
            'notes': line.notes,
            'created_at': nowIso,
          });
          for (final ex in validExtras) {
            await txn.insert('order_line_extras', {
              'order_line_id': newLineId,
              'extra_id': ex.extraId,
              'price_minor': ex.priceMinor,
              'qty': ex.qty,
            });
          }
        }
        for (final child in srcNode.children) {
          final newChildId = await txn.insert('order_nodes', {
            'bill_id': newBillId,
            'parent_node_id': destNodeId,
            'label': child.node.label,
            'sort_order': child.node.sortOrder,
            'created_at': nowIso,
            'updated_at': nowIso,
            'sent_at': null,
          });
          nodeMap[child.node.id] = newChildId;
          await copyNode(child);
        }
      }

      await copyNode(source.rootNode);
      await _billDao.recomputeBillTotal(txn, newBillId, nowIso: nowIso);
    });

    return newBillId;
  }

  Future<void> markBillsDayClosed({
    required String startUtcIso,
    required String endUtcExclusiveIso,
    required String closedAtUtcIso,
  }) async {
    final db = await _dbHelper.database;
    await db.update(
      'bills',
      {'day_closed_at': closedAtUtcIso},
      where: 'created_at >= ? AND created_at < ?',
      whereArgs: [startUtcIso, endUtcExclusiveIso],
    );
  }

  Future<void> restoreUndo(UndoAction action) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final nowIso = BistroDates.nowUtcIso();
      switch (action) {
        case UndoDeletedLine():
          if (action.autoPrunedNode != null) {
            final n = action.autoPrunedNode!;
            await txn.insert('order_nodes', {
              'id': n.id,
              'bill_id': n.billId,
              'parent_node_id': n.parentNodeId,
              'label': n.label,
              'sort_order': n.sortOrder,
              'created_at': n.createdAt,
              'updated_at': n.updatedAt,
              'sent_at': n.sentAt,
            });
          }
          final l = action.line;
          await txn.insert('order_lines', {
            'id': l.id,
            'node_id': l.nodeId,
            'item_id': l.itemId,
            'qty': l.qty,
            'unit_price_minor': l.unitPriceMinor,
            'line_total_minor': l.lineTotalMinor,
            'notes': l.notes,
            'created_at': l.createdAt,
          });
          for (final ex in l.extras) {
            await txn.insert('order_line_extras', {
              'id': ex.id,
              'order_line_id': l.id,
              'extra_id': ex.extraId,
              'price_minor': ex.priceMinor,
              'qty': ex.qty,
            });
          }
          await _billDao.recomputeBillTotal(txn, action.billId, nowIso: nowIso);
          await txn.update(
            'bills',
            {
              'status': action.prevStatus.dbValue,
              'is_reopened': action.prevIsReopened ? 1 : 0,
              'original_paid_minor': action.prevOriginalPaidMinor,
            },
            where: 'id = ?',
            whereArgs: [action.billId],
          );

        case UndoDeletedNode():
          for (final n in action.deletedNodes) {
            await txn.insert('order_nodes', {
              'id': n.id,
              'bill_id': n.billId,
              'parent_node_id': n.parentNodeId,
              'label': n.label,
              'sort_order': n.sortOrder,
              'created_at': n.createdAt,
              'updated_at': n.updatedAt,
              'sent_at': n.sentAt,
            });
          }
          for (final entry in action.reassignedLineOriginalNodeIds.entries) {
            await txn.update(
              'order_lines',
              {'node_id': entry.value},
              where: 'id = ?',
              whereArgs: [entry.key],
            );
          }
          for (final l in action.deletedLines) {
            await txn.insert('order_lines', {
              'id': l.id,
              'node_id': l.nodeId,
              'item_id': l.itemId,
              'qty': l.qty,
              'unit_price_minor': l.unitPriceMinor,
              'line_total_minor': l.lineTotalMinor,
              'notes': l.notes,
              'created_at': l.createdAt,
            });
            for (final ex in l.extras) {
              await txn.insert('order_line_extras', {
                'id': ex.id,
                'order_line_id': l.id,
                'extra_id': ex.extraId,
                'price_minor': ex.priceMinor,
                'qty': ex.qty,
              });
            }
          }
          await _billDao.recomputeBillTotal(txn, action.billId, nowIso: nowIso);
          await txn.update(
            'bills',
            {
              'status': action.prevStatus.dbValue,
              'is_reopened': action.prevIsReopened ? 1 : 0,
              'original_paid_minor': action.prevOriginalPaidMinor,
            },
            where: 'id = ?',
            whereArgs: [action.billId],
          );

        case UndoVoidedBill():
          await txn.update(
            'bills',
            {
              'status': action.prevStatus.dbValue,
              'void_reason': action.prevVoidReason,
              'updated_at': nowIso,
            },
            where: 'id = ?',
            whereArgs: [action.billId],
          );
      }
    });
  }

  Future<BillDetail> _requireDetail(DatabaseExecutor db, int billId) async {
    final detail = await _billDao.fetchDetail(db, billId);
    if (detail == null) throw const BistroException('Order not found.');
    return detail;
  }

  Future<void> _finalizeBillAfterMutation(
    DatabaseExecutor txn, {
    required BillDetail before,
    required String nowIso,
  }) async {
    final newTotal =
        await _billDao.recomputeBillTotal(txn, before.bill.id, nowIso: nowIso);

    if (before.bill.status == BillStatus.paid) {
      final originalPaid =
          before.bill.originalPaidMinor ?? before.bill.totalMinor;
      final anySent = before.flatNodes.any((n) => n.node.sentAt != null);
      final paymentsStayValid =
          before.payments.isNotEmpty && before.paidSoFarMinor == newTotal;
      final nextStatus = paymentsStayValid
          ? BillStatus.paid
          : (anySent ? BillStatus.sent : BillStatus.open);

      await txn.update(
        'bills',
        {
          'is_reopened': 1,
          'original_paid_minor': originalPaid,
          'status': nextStatus.dbValue,
          'updated_at': nowIso,
        },
        where: 'id = ?',
        whereArgs: [before.bill.id],
      );
    } else if (before.bill.status != BillStatus.voided &&
        before.payments.isNotEmpty &&
        before.paidSoFarMinor == newTotal &&
        newTotal > 0) {
      await txn.update(
        'bills',
        {
          'status': BillStatus.paid.dbValue,
          'original_paid_minor': before.bill.originalPaidMinor ?? newTotal,
          'updated_at': nowIso,
        },
        where: 'id = ?',
        whereArgs: [before.bill.id],
      );
    }
  }

  bool _isDescendant(ComputedNode ancestor, int candidateId) {
    for (final child in ancestor.children) {
      if (child.node.id == candidateId || _isDescendant(child, candidateId)) {
        return true;
      }
    }
    return false;
  }

  int _subtreeHeight(ComputedNode node) {
    if (node.children.isEmpty) return 1;
    var maxChild = 0;
    for (final child in node.children) {
      final h = _subtreeHeight(child);
      if (h > maxChild) maxChild = h;
    }
    return 1 + maxChild;
  }
}
