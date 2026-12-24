import 'package:flutter/foundation.dart';

@immutable
class OrderNode {
  const OrderNode({
    required this.id,
    required this.billId,
    required this.parentNodeId,
    required this.label,
    required this.sortOrder,
    required this.createdAt,
    required this.updatedAt,
    required this.sentAt,
  });

  final int id;
  final int billId;
  final int? parentNodeId;
  final String label;
  final int sortOrder;
  final String createdAt;
  final String updatedAt;
  final String? sentAt;

  bool get isRoot => parentNodeId == null;

  bool hasUnsentChanges({required bool billPreviouslySent}) {
    if (sentAt == null) return billPreviouslySent;
    return updatedAt.compareTo(sentAt!) > 0;
  }

  factory OrderNode.fromMap(Map<String, Object?> map) {
    return OrderNode(
      id: map['id']! as int,
      billId: map['bill_id']! as int,
      parentNodeId: map['parent_node_id'] as int?,
      label: map['label']! as String,
      sortOrder: (map['sort_order'] as int?) ?? 0,
      createdAt: map['created_at']! as String,
      updatedAt: (map['updated_at'] as String?) ?? (map['created_at']! as String),
      sentAt: map['sent_at'] as String?,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is OrderNode &&
          id == other.id &&
          billId == other.billId &&
          parentNodeId == other.parentNodeId &&
          label == other.label &&
          sortOrder == other.sortOrder &&
          createdAt == other.createdAt &&
          updatedAt == other.updatedAt &&
          sentAt == other.sentAt;

  @override
  int get hashCode => Object.hash(
        id,
        billId,
        parentNodeId,
        label,
        sortOrder,
        createdAt,
        updatedAt,
        sentAt,
      );
}
