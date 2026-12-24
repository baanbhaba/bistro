import 'package:flutter/foundation.dart';

@immutable
class MenuItem {
  const MenuItem({
    required this.id,
    required this.name,
    required this.priceMinor,
    required this.categoryId,
    required this.isActive,
    required this.sortOrder,
    required this.createdAt,
    this.allowedExtraIds = const [],
    this.recentFrequency = 0,
    this.categoryName = '',
  });

  final int id;
  final String name;
  final int priceMinor;
  final int categoryId;
  final bool isActive;
  final int sortOrder;
  final String createdAt;
  final List<int> allowedExtraIds;
  final int recentFrequency;
  final String categoryName;

  factory MenuItem.fromMap(
    Map<String, Object?> map, {
    List<int> allowedExtraIds = const [],
    int recentFrequency = 0,
  }) {
    return MenuItem(
      id: map['id']! as int,
      name: map['name']! as String,
      priceMinor: map['price_minor']! as int,
      categoryId: map['category_id']! as int,
      isActive: ((map['is_active'] as int?) ?? 1) == 1,
      sortOrder: (map['sort_order'] as int?) ?? 0,
      createdAt: map['created_at']! as String,
      allowedExtraIds: allowedExtraIds,
      recentFrequency: recentFrequency,
      categoryName: (map['category_name'] as String?) ?? '',
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is MenuItem &&
          id == other.id &&
          name == other.name &&
          priceMinor == other.priceMinor &&
          categoryId == other.categoryId &&
          isActive == other.isActive &&
          sortOrder == other.sortOrder &&
          createdAt == other.createdAt &&
          listEquals(allowedExtraIds, other.allowedExtraIds) &&
          recentFrequency == other.recentFrequency &&
          categoryName == other.categoryName;

  @override
  int get hashCode => Object.hash(
        id,
        name,
        priceMinor,
        categoryId,
        isActive,
        sortOrder,
        createdAt,
        Object.hashAll(allowedExtraIds),
        recentFrequency,
        categoryName,
      );
}
