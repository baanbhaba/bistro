import 'package:flutter/foundation.dart';

@immutable
class Extra {
  const Extra({
    required this.id,
    required this.name,
    required this.priceMinor,
    required this.isActive,
    required this.createdAt,
  });

  final int id;
  final String name;
  final int priceMinor;
  final bool isActive;
  final String createdAt;

  factory Extra.fromMap(Map<String, Object?> map) {
    return Extra(
      id: map['id']! as int,
      name: map['name']! as String,
      priceMinor: map['price_minor']! as int,
      isActive: ((map['is_active'] as int?) ?? 1) == 1,
      createdAt: map['created_at']! as String,
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is Extra &&
          id == other.id &&
          name == other.name &&
          priceMinor == other.priceMinor &&
          isActive == other.isActive &&
          createdAt == other.createdAt;

  @override
  int get hashCode => Object.hash(id, name, priceMinor, isActive, createdAt);
}
