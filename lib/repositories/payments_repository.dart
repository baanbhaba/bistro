import '../core/currency.dart';
import '../core/errors.dart';
import '../db/daos/bill_dao.dart';
import '../db/daos/payment_dao.dart';
import '../db/database_helper.dart';
import '../models/bill.dart';
import '../models/bill_payment.dart';

class PaymentDraft {
  const PaymentDraft({
    required this.method,
    required this.amountMinor,
    this.note,
  });

  final PaymentMethod method;
  final int amountMinor;
  final String? note;
}

class PaymentsRepository {
  PaymentsRepository(
    this._dbHelper, [
    this._paymentDao = const PaymentDao(),
    this._billDao = const BillDao(),
  ]);

  final BistroDatabase _dbHelper;
  final PaymentDao _paymentDao;
  final BillDao _billDao;

  Future<List<BillPayment>> listForBill(int billId) async {
    final db = await _dbHelper.database;
    return _paymentDao.listForBill(db, billId);
  }

  /// Inserts one or more payment rows inside a single transaction.
  /// Transitions status to 'paid' iff total payments == bill.totalMinor.
  Future<void> addPayments({
    required int billId,
    required List<PaymentDraft> drafts,
  }) async {
    if (drafts.isEmpty) {
      throw const PaymentValidationException('Add at least one payment.');
    }
    for (final d in drafts) {
      if (d.amountMinor <= 0) {
        throw const PaymentValidationException(
          'Payment amount must be greater than zero.',
        );
      }
      if (d.method.requiresNote && (d.note == null || d.note!.trim().isEmpty)) {
        throw PaymentValidationException(
          'Note is required for ${d.method.label}.',
        );
      }
    }

    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _billDao.fetchDetail(txn, billId);
      if (detail == null) {
        throw const BistroException('Order not found.');
      }
      if (detail.totalItemCount == 0) {
        throw const EmptyBillPaymentException();
      }
      if (detail.bill.status == BillStatus.voided) {
        throw const PaymentValidationException('Cannot pay a voided order.');
      }

      var newSum = detail.paidSoFarMinor;
      for (final d in drafts) {
        newSum += d.amountMinor;
      }
      if (newSum > detail.bill.totalMinor) {
        throw const PaymentValidationException(
          'Payments cannot exceed order total.',
        );
      }

      final nowIso = BistroDates.nowUtcIso();
      for (final d in drafts) {
        final trimmedNote = d.note?.trim();
        await _paymentDao.insertPayment(
          txn,
          billId: billId,
          method: d.method,
          amountMinor: d.amountMinor,
          note: (trimmedNote == null || trimmedNote.isEmpty) ? null : trimmedNote,
          createdAt: nowIso,
        );
      }

      final updates = <String, Object?>{'updated_at': nowIso};
      if (newSum == detail.bill.totalMinor) {
        updates['status'] = BillStatus.paid.dbValue;
        if (detail.bill.originalPaidMinor == null) {
          updates['original_paid_minor'] = detail.bill.totalMinor;
        }
      }

      await txn.update(
        'bills',
        updates,
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }

  /// Deletes a payment row. If bill was paid, transitions back to sent/open.
  Future<void> deletePayment({
    required int billId,
    required int paymentId,
  }) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final detail = await _billDao.fetchDetail(txn, billId);
      if (detail == null) return;
      await _paymentDao.deletePayment(txn, paymentId);

      final remaining = await _paymentDao.listForBill(txn, billId);
      var sum = 0;
      for (final p in remaining) {
        sum += p.amountMinor;
      }
      final nowIso = BistroDates.nowUtcIso();
      final anySent = detail.flatNodes.any((n) => n.node.sentAt != null);
      final targetStatus = (remaining.isNotEmpty &&
              sum == detail.bill.totalMinor &&
              detail.bill.status != BillStatus.voided)
          ? BillStatus.paid
          : (detail.bill.status == BillStatus.voided
              ? BillStatus.voided
              : (anySent ? BillStatus.sent : BillStatus.open));

      await txn.update(
        'bills',
        {
          'status': targetStatus.dbValue,
          'updated_at': nowIso,
        },
        where: 'id = ?',
        whereArgs: [billId],
      );
    });
  }
}
