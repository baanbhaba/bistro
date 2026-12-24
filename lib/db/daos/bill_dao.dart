import 'package:sqflite/sqflite.dart';
import '../../models/bill.dart';
import '../../models/bill_payment.dart';
import '../../models/bill_tree.dart';
import '../../models/order_line.dart';
import '../../models/order_node.dart';

class BillDao {
  const BillDao();

  Future<List<BillSummary>> listSummaries(DatabaseExecutor db) async {
    final billRows = await db.rawQuery('''
      SELECT b.*,
             COALESCE((
               SELECT COUNT(*)
               FROM order_lines ol
               JOIN order_nodes onode ON onode.id = ol.node_id
               WHERE onode.bill_id = b.id
             ), 0) AS item_count
      FROM bills b
      ORDER BY b.created_at DESC, b.id DESC
    ''');
    if (billRows.isEmpty) return const [];

    final paymentRows = await db.query(
      'bill_payments',
      orderBy: 'bill_id ASC, created_at ASC, id ASC',
    );
    final paidSumByBill = <int, int>{};
    final methodsByBill = <int, List<PaymentMethod>>{};
    for (final row in paymentRows) {
      final billId = row['bill_id']! as int;
      final amount = row['amount_minor']! as int;
      paidSumByBill[billId] = (paidSumByBill[billId] ?? 0) + amount;
      methodsByBill
          .putIfAbsent(billId, () => [])
          .add(PaymentMethod.fromDb(row['method']! as String));
    }

    final nodeRows = await db.query(
      'order_nodes',
      columns: ['bill_id', 'updated_at', 'sent_at'],
    );
    final nodesByBill = <int, List<Map<String, Object?>>>{};
    for (final row in nodeRows) {
      nodesByBill.putIfAbsent(row['bill_id']! as int, () => []).add(row);
    }

    final itemNameRows = await db.rawQuery('''
      SELECT DISTINCT onode.bill_id, i.name AS item_name
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      JOIN items i ON i.id = ol.item_id
    ''');
    final itemNamesByBill = <int, List<String>>{};
    for (final row in itemNameRows) {
      itemNamesByBill
          .putIfAbsent(row['bill_id']! as int, () => [])
          .add(row['item_name']! as String);
    }

    return billRows.map((row) {
      final bill = Bill.fromMap(row);
      final bNodes = nodesByBill[bill.id] ?? const [];
      final previouslySent =
          bill.status == BillStatus.sent ||
          bill.status == BillStatus.paid ||
          bNodes.any((n) => n['sent_at'] != null);
      final hasUnsent = bNodes.any((n) {
        final sentAt = n['sent_at'] as String?;
        final updatedAt = n['updated_at'] as String?;
        if (sentAt == null) return previouslySent;
        if (updatedAt == null) return false;
        return updatedAt.compareTo(sentAt) > 0;
      });

      return BillSummary(
        bill: bill,
        itemCount: (row['item_count'] as int?) ?? 0,
        paidMinor: paidSumByBill[bill.id] ?? 0,
        paymentMethods: List.unmodifiable(methodsByBill[bill.id] ?? const []),
        hasUnsentChanges: hasUnsent,
        itemNames: List.unmodifiable(itemNamesByBill[bill.id] ?? const []),
      );
    }).toList();
  }

  Future<BillDetail?> fetchDetail(DatabaseExecutor db, int billId) async {
    final billRows = await db.query(
      'bills',
      where: 'id = ?',
      whereArgs: [billId],
      limit: 1,
    );
    if (billRows.isEmpty) return null;
    final bill = Bill.fromMap(billRows.first);

    final nodeRows = await db.query(
      'order_nodes',
      where: 'bill_id = ?',
      whereArgs: [billId],
      orderBy: 'sort_order ASC, id ASC',
    );
    final nodes = nodeRows.map(OrderNode.fromMap).toList();

    final lineRows = await db.rawQuery('''
      SELECT ol.*, i.name AS item_name
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      JOIN items i ON i.id = ol.item_id
      WHERE onode.bill_id = ?
      ORDER BY ol.created_at ASC, ol.id ASC
    ''', [billId]);

    final extraRows = await db.rawQuery('''
      SELECT ole.*, e.name AS extra_name
      FROM order_line_extras ole
      JOIN extras e ON e.id = ole.extra_id
      JOIN order_lines ol ON ol.id = ole.order_line_id
      JOIN order_nodes onode ON onode.id = ol.node_id
      WHERE onode.bill_id = ?
      ORDER BY ole.id ASC
    ''', [billId]);

    final extrasByLine = <int, List<OrderLineExtra>>{};
    for (final row in extraRows) {
      final lineId = row['order_line_id']! as int;
      extrasByLine
          .putIfAbsent(lineId, () => [])
          .add(OrderLineExtra.fromMap(row));
    }

    final lines = lineRows
        .map(
          (row) => OrderLine.fromMap(
            row,
            extras: List.unmodifiable(
              extrasByLine[row['id']! as int] ?? const [],
            ),
          ),
        )
        .toList();

    final paymentRows = await db.query(
      'bill_payments',
      where: 'bill_id = ?',
      whereArgs: [billId],
      orderBy: 'created_at ASC, id ASC',
    );
    final payments = paymentRows.map(BillPayment.fromMap).toList();

    return BillDetail.build(
      bill: bill,
      nodes: nodes,
      lines: lines,
      payments: payments,
    );
  }

  Future<List<BillDetail>> fetchDetailsInScope(
    DatabaseExecutor db, {
    int? billId,
    String? startUtcIso,
    String? endUtcExclusiveIso,
    bool includeVoid = false,
  }) async {
    final whereClauses = <String>[];
    final args = <Object?>[];
    if (billId != null) {
      whereClauses.add('id = ?');
      args.add(billId);
    }
    if (startUtcIso != null && endUtcExclusiveIso != null) {
      whereClauses.add('created_at >= ? AND created_at < ?');
      args.add(startUtcIso);
      args.add(endUtcExclusiveIso);
    }
    if (!includeVoid) {
      whereClauses.add("status != 'void'");
    }
    final whereSql =
        whereClauses.isEmpty ? null : whereClauses.join(' AND ');
    final billRows = await db.query(
      'bills',
      columns: ['id'],
      where: whereSql,
      whereArgs: args,
      orderBy: 'created_at ASC, id ASC',
    );
    final result = <BillDetail>[];
    for (final row in billRows) {
      final detail = await fetchDetail(db, row['id']! as int);
      if (detail != null) result.add(detail);
    }
    return result;
  }

  Future<int> recomputeBillTotal(
    DatabaseExecutor db,
    int billId, {
    required String nowIso,
  }) async {
    final rows = await db.rawQuery('''
      SELECT COALESCE(SUM(ol.line_total_minor), 0) AS total
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      WHERE onode.bill_id = ?
    ''', [billId]);
    final total = (rows.first['total'] as int?) ?? 0;
    await db.update(
      'bills',
      {'total_minor': total, 'updated_at': nowIso},
      where: 'id = ?',
      whereArgs: [billId],
    );
    return total;
  }
}
