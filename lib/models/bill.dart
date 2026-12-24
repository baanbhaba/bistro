import 'package:flutter/foundation.dart';
import '../core/constants.dart';
import '../core/currency.dart';
import 'bill_payment.dart';

enum BillStatus {
  open('open', 'Open'),
  sent('sent', 'Sent'),
  paid('paid', 'Paid'),
  voided('void', 'Void');

  const BillStatus(this.dbValue, this.label);
  final String dbValue;
  final String label;

  static BillStatus fromDb(String value) {
    for (final s in values) {
      if (s.dbValue == value) return s;
    }
    return BillStatus.open;
  }
}

enum TableOrTakeaway {
  table('table', 'Table'),
  takeaway('takeaway', 'Takeaway');

  const TableOrTakeaway(this.dbValue, this.label);
  final String dbValue;
  final String label;

  static TableOrTakeaway fromDb(String value) {
    for (final t in values) {
      if (t.dbValue == value) return t;
    }
    return TableOrTakeaway.table;
  }
}

@immutable
class Bill {
  const Bill({
    required this.id,
    required this.orderNumber,
    required this.createdAt,
    required this.updatedAt,
    required this.status,
    required this.tableOrTakeaway,
    required this.tableNumber,
    required this.notes,
    required this.totalMinor,
    required this.isReopened,
    required this.originalPaidMinor,
    required this.voidReason,
    required this.dayClosedAt,
  });

  final int id;
  final int orderNumber;
  final String createdAt;
  final String updatedAt;
  final BillStatus status;
  final TableOrTakeaway tableOrTakeaway;
  final String? tableNumber;
  final String? notes;
  final int totalMinor;
  final bool isReopened;
  final int? originalPaidMinor;
  final String? voidReason;
  final String? dayClosedAt;

  /// Order number capped at 5 digits with ellipsis for tile rendering.
  String get displayTileOrderNumber {
    final s = orderNumber.toString();
    if (s.length <= BistroConstants.maxTileOrderDigits) return s;
    return '${s.substring(0, BistroConstants.maxTileOrderDigits)}...';
  }

  factory Bill.fromMap(Map<String, Object?> map) {
    return Bill(
      id: map['id']! as int,
      orderNumber: map['order_number']! as int,
      createdAt: map['created_at']! as String,
      updatedAt: map['updated_at']! as String,
      status: BillStatus.fromDb(map['status']! as String),
      tableOrTakeaway:
          TableOrTakeaway.fromDb(map['table_or_takeaway']! as String),
      tableNumber: map['table_number'] as String?,
      notes: map['notes'] as String?,
      totalMinor: (map['total_minor'] as int?) ?? 0,
      isReopened: ((map['is_reopened'] as int?) ?? 0) == 1,
      originalPaidMinor: map['original_paid_minor'] as int?,
      voidReason: map['void_reason'] as String?,
      dayClosedAt: map['day_closed_at'] as String?,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is Bill &&
          id == other.id &&
          orderNumber == other.orderNumber &&
          createdAt == other.createdAt &&
          updatedAt == other.updatedAt &&
          status == other.status &&
          tableOrTakeaway == other.tableOrTakeaway &&
          tableNumber == other.tableNumber &&
          notes == other.notes &&
          totalMinor == other.totalMinor &&
          isReopened == other.isReopened &&
          originalPaidMinor == other.originalPaidMinor &&
          voidReason == other.voidReason &&
          dayClosedAt == other.dayClosedAt;

  @override
  int get hashCode => Object.hash(
        id,
        orderNumber,
        createdAt,
        updatedAt,
        status,
        tableOrTakeaway,
        tableNumber,
        notes,
        totalMinor,
        isReopened,
        originalPaidMinor,
        voidReason,
        dayClosedAt,
      );
}

@immutable
class BillSummary {
  const BillSummary({
    required this.bill,
    required this.itemCount,
    required this.paidMinor,
    required this.paymentMethods,
    required this.hasUnsentChanges,
    required this.itemNames,
  });

  final Bill bill;
  final int itemCount;
  final int paidMinor;
  final List<PaymentMethod> paymentMethods;
  final bool hasUnsentChanges;
  final List<String> itemNames;

  String? paymentShortLabel(String currencySymbol) {
    if (bill.status == BillStatus.paid) {
      if (paymentMethods.isEmpty) return 'Paid';
      if (paymentMethods.length == 1) return paymentMethods.first.label;
      return paymentMethods.map((m) => m.label).toSet().join('/');
    }
    if (paidMinor > 0) {
      return 'Part ${CurrencyFormatter.format(paidMinor, currencySymbol)}';
    }
    return null;
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is BillSummary &&
          bill == other.bill &&
          itemCount == other.itemCount &&
          paidMinor == other.paidMinor &&
          listEquals(paymentMethods, other.paymentMethods) &&
          hasUnsentChanges == other.hasUnsentChanges &&
          listEquals(itemNames, other.itemNames);

  @override
  int get hashCode => Object.hash(
        bill,
        itemCount,
        paidMinor,
        Object.hashAll(paymentMethods),
        hasUnsentChanges,
        Object.hashAll(itemNames),
      );
}
