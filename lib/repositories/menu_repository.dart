import 'package:sqflite/sqflite.dart';
import '../core/constants.dart';
import '../core/currency.dart';
import '../core/errors.dart';
import '../db/daos/bill_dao.dart';
import '../db/daos/menu_dao.dart';
import '../db/database_helper.dart';
import '../models/category.dart';
import '../models/extra.dart';
import '../models/menu_item.dart';

class MenuRepository {
  MenuRepository(
    this._dbHelper, [
    this._menuDao = const MenuDao(),
    this._billDao = const BillDao(),
  ]);

  final BistroDatabase _dbHelper;
  final MenuDao _menuDao;
  final BillDao _billDao;

  Future<List<MenuCategory>> listCategories({bool activeOnly = false}) async {
    final db = await _dbHelper.database;
    return _menuDao.listCategories(db, activeOnly: activeOnly);
  }

  Future<List<Extra>> listExtras({bool activeOnly = false}) async {
    final db = await _dbHelper.database;
    return _menuDao.listExtras(db, activeOnly: activeOnly);
  }

  Future<List<MenuItem>> listItems({bool activeOnly = false}) async {
    final db = await _dbHelper.database;
    final sevenDaysAgo = DateTime.now()
        .toUtc()
        .subtract(const Duration(days: BistroConstants.recentItemsDays))
        .toIso8601String();
    return _menuDao.listItems(
      db,
      activeOnly: activeOnly,
      sevenDaysAgoIso: sevenDaysAgo,
    );
  }

  Future<int> addCategory(String name) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Category name is required.');
    }
    final db = await _dbHelper.database;
    final maxRows = await db.rawQuery(
      'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM categories',
    );
    final nextOrder = ((maxRows.first['max_order'] as int?) ?? -1) + 1;
    try {
      return await db.insert('categories', {
        'name': trimmed,
        'sort_order': nextOrder,
        'is_active': 1,
        'created_at': BistroDates.nowUtcIso(),
      });
    } on DatabaseException catch (e) {
      if (e.isUniqueConstraintError()) {
        throw const BistroException('Category name already exists.');
      }
      rethrow;
    }
  }

  Future<void> updateCategory({
    required int id,
    required String name,
    required bool isActive,
  }) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Category name is required.');
    }
    final db = await _dbHelper.database;
    try {
      await db.update(
        'categories',
        {'name': trimmed, 'is_active': isActive ? 1 : 0},
        where: 'id = ?',
        whereArgs: [id],
      );
    } on DatabaseException catch (e) {
      if (e.isUniqueConstraintError()) {
        throw const BistroException('Category name already exists.');
      }
      rethrow;
    }
  }

  Future<void> moveCategory(int categoryId, int direction) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final list = await _menuDao.listCategories(txn);
      final idx = list.indexWhere((c) => c.id == categoryId);
      final targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
      final reordered = [...list];
      final moved = reordered.removeAt(idx);
      reordered.insert(targetIdx, moved);
      for (var i = 0; i < reordered.length; i++) {
        await txn.update(
          'categories',
          {'sort_order': i},
          where: 'id = ?',
          whereArgs: [reordered[i].id],
        );
      }
    });
  }

  Future<void> deleteCategory(int id) async {
    final db = await _dbHelper.database;
    final count = await _menuDao.countCategoryItems(db, id);
    if (count > 0) {
      throw const ReferenceConstraintException(
        'Category has items. Deactivate instead.',
      );
    }
    await db.delete('categories', where: 'id = ?', whereArgs: [id]);
  }

  Future<int> addItem({
    required String name,
    required int priceMinor,
    required int categoryId,
    required bool isActive,
    required List<int> allowedExtraIds,
  }) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Item name is required.');
    }
    if (priceMinor < 0) {
      throw const BistroException('Price must be 0 or greater.');
    }
    final db = await _dbHelper.database;
    return db.transaction((txn) async {
      final maxRows = await txn.rawQuery(
        'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM items WHERE category_id = ?',
        [categoryId],
      );
      final nextOrder = ((maxRows.first['max_order'] as int?) ?? -1) + 1;
      final itemId = await txn.insert('items', {
        'name': trimmed,
        'price_minor': priceMinor,
        'category_id': categoryId,
        'is_active': isActive ? 1 : 0,
        'sort_order': nextOrder,
        'created_at': BistroDates.nowUtcIso(),
      });
      for (final extraId in allowedExtraIds.toSet()) {
        await txn.insert('item_extras', {
          'item_id': itemId,
          'extra_id': extraId,
        });
      }
      return itemId;
    });
  }

  Future<void> updateItem({
    required int id,
    required String name,
    required int priceMinor,
    required int categoryId,
    required bool isActive,
    required List<int> allowedExtraIds,
  }) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Item name is required.');
    }
    if (priceMinor < 0) {
      throw const BistroException('Price must be 0 or greater.');
    }
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      await txn.update(
        'items',
        {
          'name': trimmed,
          'price_minor': priceMinor,
          'category_id': categoryId,
          'is_active': isActive ? 1 : 0,
        },
        where: 'id = ?',
        whereArgs: [id],
      );
      await txn.delete('item_extras', where: 'item_id = ?', whereArgs: [id]);
      for (final extraId in allowedExtraIds.toSet()) {
        await txn.insert('item_extras', {
          'item_id': id,
          'extra_id': extraId,
        });
      }
    });
  }

  Future<void> moveItemWithinCategory(int itemId, int direction) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final rows = await txn.query(
        'items',
        columns: ['category_id'],
        where: 'id = ?',
        whereArgs: [itemId],
        limit: 1,
      );
      if (rows.isEmpty) return;
      final catId = rows.first['category_id']! as int;
      final catItems = await txn.query(
        'items',
        where: 'category_id = ?',
        whereArgs: [catId],
        orderBy: 'sort_order ASC, name ASC',
      );
      final idx = catItems.indexWhere((r) => r['id'] == itemId);
      final targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= catItems.length) return;
      final reordered = [...catItems];
      final moved = reordered.removeAt(idx);
      reordered.insert(targetIdx, moved);
      for (var i = 0; i < reordered.length; i++) {
        await txn.update(
          'items',
          {'sort_order': i},
          where: 'id = ?',
          whereArgs: [reordered[i]['id']],
        );
      }
    });
  }

  Future<bool> canHardDeleteItem(int itemId) async {
    final db = await _dbHelper.database;
    final nonVoid = await _menuDao.referencingNonVoidBillIdsForItem(db, itemId);
    return nonVoid.isEmpty;
  }

  Future<void> deleteItem(int itemId) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final nonVoid =
          await _menuDao.referencingNonVoidBillIdsForItem(txn, itemId);
      if (nonVoid.isNotEmpty) {
        throw const ReferenceConstraintException(
          'Item is used in active orders. Deactivate instead.',
        );
      }
      final voidBillIds =
          await _menuDao.referencingVoidBillIdsForItem(txn, itemId);
      await txn.delete(
        'order_lines',
        where: 'item_id = ?',
        whereArgs: [itemId],
      );
      await txn.delete('items', where: 'id = ?', whereArgs: [itemId]);
      final nowIso = BistroDates.nowUtcIso();
      for (final billId in voidBillIds) {
        await _billDao.recomputeBillTotal(txn, billId, nowIso: nowIso);
      }
    });
  }

  Future<int> addExtra({
    required String name,
    required int priceMinor,
    bool isActive = true,
  }) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Extra name is required.');
    }
    if (priceMinor < 0) {
      throw const BistroException('Price must be 0 or greater.');
    }
    final db = await _dbHelper.database;
    return db.insert('extras', {
      'name': trimmed,
      'price_minor': priceMinor,
      'is_active': isActive ? 1 : 0,
      'created_at': BistroDates.nowUtcIso(),
    });
  }

  Future<void> updateExtra({
    required int id,
    required String name,
    required int priceMinor,
    required bool isActive,
  }) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty) {
      throw const BistroException('Extra name is required.');
    }
    if (priceMinor < 0) {
      throw const BistroException('Price must be 0 or greater.');
    }
    final db = await _dbHelper.database;
    await db.update(
      'extras',
      {
        'name': trimmed,
        'price_minor': priceMinor,
        'is_active': isActive ? 1 : 0,
      },
      where: 'id = ?',
      whereArgs: [id],
    );
  }

  Future<void> deleteExtra(int extraId) async {
    final db = await _dbHelper.database;
    await db.transaction((txn) async {
      final nonVoidRows = await txn.rawQuery('''
        SELECT COUNT(*) AS cnt
        FROM order_line_extras ole
        JOIN order_lines ol ON ol.id = ole.order_line_id
        JOIN order_nodes onode ON onode.id = ol.node_id
        JOIN bills b ON b.id = onode.bill_id
        WHERE ole.extra_id = ? AND b.status != 'void'
      ''', [extraId]);
      final nonVoidCount = (nonVoidRows.first['cnt'] as int?) ?? 0;
      if (nonVoidCount > 0) {
        throw const ReferenceConstraintException(
          'Extra is used in active orders. Deactivate instead.',
        );
      }
      final refCount = await _menuDao.countLinesReferencingExtra(txn, extraId);
      if (refCount > 0) {
        final affectedRows = await txn.rawQuery('''
          SELECT DISTINCT onode.bill_id
          FROM order_line_extras ole
          JOIN order_lines ol ON ol.id = ole.order_line_id
          JOIN order_nodes onode ON onode.id = ol.node_id
          WHERE ole.extra_id = ?
        ''', [extraId]);
        await txn.delete(
          'order_line_extras',
          where: 'extra_id = ?',
          whereArgs: [extraId],
        );
        final lineRows = await txn.rawQuery('''
          SELECT ol.id, ol.unit_price_minor, ol.qty
          FROM order_lines ol
          JOIN order_nodes onode ON onode.id = ol.node_id
          JOIN bills b ON b.id = onode.bill_id
          WHERE b.status = 'void'
        ''');
        for (final lr in lineRows) {
          final lid = lr['id']! as int;
          final exRows = await txn.query(
            'order_line_extras',
            where: 'order_line_id = ?',
            whereArgs: [lid],
          );
          var exSum = 0;
          for (final ex in exRows) {
            exSum += (ex['price_minor']! as int) * ((ex['qty'] as int?) ?? 1);
          }
          final total = ((lr['unit_price_minor']! as int) + exSum) *
              (lr['qty']! as int);
          await txn.update(
            'order_lines',
            {'line_total_minor': total},
            where: 'id = ?',
            whereArgs: [lid],
          );
        }
        final nowIso = BistroDates.nowUtcIso();
        for (final ar in affectedRows) {
          await _billDao.recomputeBillTotal(
            txn,
            ar['bill_id']! as int,
            nowIso: nowIso,
          );
        }
      }
      await txn.delete('extras', where: 'id = ?', whereArgs: [extraId]);
    });
  }
}
