import 'package:flutter/foundation.dart';

enum PaymentMethod {
  cash('cash', 'Cash'),
  online('online', 'Online'),
  zomato('zomato', 'Zomato'),
  swiggy('swiggy', 'Swiggy'),
  other('other', 'Other');

  const PaymentMethod(this.dbValue, this.label);
  final String dbValue;
  final String label;

  bool get requiresNote =>
      this == PaymentMethod.zomato ||
      this == PaymentMethod.swiggy ||
      this == PaymentMethod.other;

  static PaymentMethod fromDb(String value) {
    for (final m in values) {
      if (m.dbValue == value) return m;
    }
    return PaymentMethod.cash;
  }
}

@immutable
class BillPayment {
  const BillPayment({
    required this.id,
    required this.billId,
    required this.method,
    required this.amountMinor,
    required this.note,
    required this.createdAt,
  });

  final int id;
  final int billId;
  final PaymentMethod method;
  final int amountMinor;
  final String? note;
  final String createdAt;

  factory BillPayment.fromMap(Map<String, Object?> map) {
    return BillPayment(
      id: map['id']! as int,
      billId: map['bill_id']! as int,
      method: PaymentMethod.fromDb(map['method']! as String),
      amountMinor: map['amount_minor']! as int,
      note: map['note'] as String?,
      createdAt: map['created_at']! as String,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is BillPayment &&
          id == other.id &&
          billId == other.billId &&
          method == other.method &&
          amountMinor == other.amountMinor &&
          note == other.note &&
          createdAt == other.createdAt;

  @override
  int get hashCode =>
      Object.hash(id, billId, method, amountMinor, note, createdAt);
}
