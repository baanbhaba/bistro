import 'package:flutter/foundation.dart';

@immutable
class MenuCategory {
  const MenuCategory({
    required this.id,
    required this.name,
    required this.sortOrder,
    required this.isActive,
    required this.createdAt,
    this.itemCount = 0,
  });

  final int id;
  final String name;
  final int sortOrder;
  final bool isActive;
  final String createdAt;
  final int itemCount;

  factory MenuCategory.fromMap(Map<String, Object?> map) {
    return MenuCategory(
      id: map['id']! as int,
      name: map['name']! as String,
      sortOrder: (map['sort_order'] as int?) ?? 0,
      isActive: ((map['is_active'] as int?) ?? 1) == 1,
      createdAt: map['created_at']! as String,
      itemCount: (map['item_count'] as int?) ?? 0,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is MenuCategory &&
          id == other.id &&
          name == other.name &&
          sortOrder == other.sortOrder &&
          isActive == other.isActive &&
          createdAt == other.createdAt &&
          itemCount == other.itemCount;

  @override
  int get hashCode =>
      Object.hash(id, name, sortOrder, isActive, createdAt, itemCount);
}
