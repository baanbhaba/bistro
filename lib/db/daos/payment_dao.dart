import 'package:sqflite/sqflite.dart';
import '../../models/bill_payment.dart';

class PaymentDao {
  const PaymentDao();

  Future<List<BillPayment>> listForBill(
    DatabaseExecutor db,
    int billId,
  ) async {
    final rows = await db.query(
      'bill_payments',
      where: 'bill_id = ?',
      whereArgs: [billId],
      orderBy: 'created_at ASC, id ASC',
    );
    return rows.map(BillPayment.fromMap).toList();
  }

  Future<int> insertPayment(
    DatabaseExecutor db, {
    required int billId,
    required PaymentMethod method,
    required int amountMinor,
    required String? note,
    required String createdAt,
  }) async {
    return db.insert('bill_payments', {
      'bill_id': billId,
      'method': method.dbValue,
      'amount_minor': amountMinor,
      'note': note,
      'created_at': createdAt,
    });
  }

  Future<void> deletePayment(DatabaseExecutor db, int paymentId) async {
    await db.delete(
      'bill_payments',
      where: 'id = ?',
      whereArgs: [paymentId],
    );
  }
}
