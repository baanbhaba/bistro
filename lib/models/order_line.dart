import 'package:flutter/foundation.dart';

@immutable
class OrderLineExtra {
  const OrderLineExtra({
    required this.id,
    required this.orderLineId,
    required this.extraId,
    required this.extraName,
    required this.priceMinor,
    required this.qty,
  });

  final int id;
  final int orderLineId;
  final int extraId;
  final String extraName;
  final int priceMinor;
  final int qty;

  factory OrderLineExtra.fromMap(Map<String, Object?> map) {
    return OrderLineExtra(
      id: map['id']! as int,
      orderLineId: map['order_line_id']! as int,
      extraId: map['extra_id']! as int,
      extraName: (map['extra_name'] as String?) ?? '',
      priceMinor: map['price_minor']! as int,
      qty: (map['qty'] as int?) ?? 1,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is OrderLineExtra &&
          id == other.id &&
          orderLineId == other.orderLineId &&
          extraId == other.extraId &&
          extraName == other.extraName &&
          priceMinor == other.priceMinor &&
          qty == other.qty;

  @override
  int get hashCode =>
      Object.hash(id, orderLineId, extraId, extraName, priceMinor, qty);
}

@immutable
class OrderLine {
  const OrderLine({
    required this.id,
    required this.nodeId,
    required this.itemId,
    required this.itemName,
    required this.qty,
    required this.unitPriceMinor,
    required this.lineTotalMinor,
    required this.notes,
    required this.createdAt,
    this.extras = const [],
  });

  final int id;
  final int nodeId;
  final int itemId;
  final String itemName;
  final int qty;
  final int unitPriceMinor;
  final int lineTotalMinor;
  final String? notes;
  final String createdAt;
  final List<OrderLineExtra> extras;

  static int computeLineTotal({
    required int unitPriceMinor,
    required int qty,
    required List<({int priceMinor, int qty})> extras,
  }) {
    var extraSum = 0;
    for (final e in extras) {
      extraSum += e.priceMinor * e.qty;
    }
    return (unitPriceMinor + extraSum) * qty;
  }

  factory OrderLine.fromMap(
    Map<String, Object?> map, {
    List<OrderLineExtra> extras = const [],
  }) {
    return OrderLine(
      id: map['id']! as int,
      nodeId: map['node_id']! as int,
      itemId: map['item_id']! as int,
      itemName: (map['item_name'] as String?) ?? '',
      qty: map['qty']! as int,
      unitPriceMinor: map['unit_price_minor']! as int,
      lineTotalMinor: map['line_total_minor']! as int,
      notes: map['notes'] as String?,
      createdAt: map['created_at']! as String,
      extras: extras,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is OrderLine &&
          id == other.id &&
          nodeId == other.nodeId &&
          itemId == other.itemId &&
          itemName == other.itemName &&
          qty == other.qty &&
          unitPriceMinor == other.unitPriceMinor &&
          lineTotalMinor == other.lineTotalMinor &&
          notes == other.notes &&
          createdAt == other.createdAt &&
          listEquals(extras, other.extras);

  @override
  int get hashCode => Object.hash(
        id,
        nodeId,
        itemId,
        itemName,
        qty,
        unitPriceMinor,
        lineTotalMinor,
        notes,
        createdAt,
        Object.hashAll(extras),
      );
}
