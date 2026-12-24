import 'package:sqflite/sqflite.dart';
import '../../models/category.dart';
import '../../models/extra.dart';
import '../../models/menu_item.dart';

class MenuDao {
  const MenuDao();

  Future<List<MenuCategory>> listCategories(
    DatabaseExecutor db, {
    bool activeOnly = false,
  }) async {
    final where = activeOnly ? 'WHERE c.is_active = 1' : '';
    final rows = await db.rawQuery('''
      SELECT c.*,
             (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id) AS item_count
      FROM categories c
      $where
      ORDER BY c.sort_order ASC, c.name ASC
    ''');
    return rows.map(MenuCategory.fromMap).toList();
  }

  Future<List<Extra>> listExtras(
    DatabaseExecutor db, {
    bool activeOnly = false,
  }) async {
    final rows = await db.query(
      'extras',
      where: activeOnly ? 'is_active = 1' : null,
      orderBy: 'name ASC',
    );
    return rows.map(Extra.fromMap).toList();
  }

  Future<List<MenuItem>> listItems(
    DatabaseExecutor db, {
    bool activeOnly = false,
    required String sevenDaysAgoIso,
  }) async {
    final where = activeOnly ? 'WHERE i.is_active = 1 AND c.is_active = 1' : '';
    final itemRows = await db.rawQuery('''
      SELECT i.*, c.name AS category_name
      FROM items i
      JOIN categories c ON c.id = i.category_id
      $where
      ORDER BY c.sort_order ASC, i.sort_order ASC, i.name ASC
    ''');

    final extraLinkRows = await db.query('item_extras');
    final extrasByItem = <int, List<int>>{};
    for (final row in extraLinkRows) {
      final itemId = row['item_id']! as int;
      final extraId = row['extra_id']! as int;
      extrasByItem.putIfAbsent(itemId, () => []).add(extraId);
    }

    final freqRows = await db.rawQuery('''
      SELECT ol.item_id, COALESCE(SUM(ol.qty), 0) AS freq
      FROM order_lines ol
      JOIN order_nodes onode ON onode.id = ol.node_id
      JOIN bills b ON b.id = onode.bill_id
      WHERE b.status != 'void' AND ol.created_at >= ?
      GROUP BY ol.item_id
    ''', [sevenDaysAgoIso]);
    final freqByItem = <int, int>{};
    for (final row in freqRows) {
      freqByItem[row['item_id']! as int] = (row['freq'] as int?) ?? 0;
    }

    return itemRows
        .map(
          (row) => MenuItem.fromMap(
            row,
            allowedExtraIds:
                List.unmodifiable(extrasByItem[row['id']! as int] ?? const []),
            recentFrequency: freqByItem[row['id']! as int] ?? 0,
          ),
        )
        .toList();
  }

  Future<Set<int>> getAllowedExtraIds(DatabaseExecutor db, int itemId) async {
    final rows = await db.query(
      'item_extras',
      columns: ['extra_id'],
      where: 'item_id = ?',
      whereArgs: [itemId],
    );
    return rows.map((r) => r['extra_id']! as int).toSet();
  }

  Future<int> countCategoryItems(DatabaseExecutor db, int categoryId) async {
    final rows = await db.rawQuery(
      'SELECT COUNT(*) AS cnt FROM items WHERE category_id = ?',
      [categoryId],
    );
    return (rows.first['cnt'] as int?) ?? 0;
  }

  Future<List<int>> referencingNonVoidBillIdsForItem(
    DatabaseExecutor db,
    int itemId,
  ) async {
    final rows = await db.rawQuery('''
      SELECT DISTINCT b.id
      FROM order_lines ol
      JOIN order_nodes n ON n.id = ol.node_id
      JOIN bills b ON b.id = n.bill_id
      WHERE ol.item_id = ? AND b.status != 'void'
    ''', [itemId]);
    return rows.map((r) => r['id']! as int).toList();
  }

  Future<List<int>> referencingVoidBillIdsForItem(
    DatabaseExecutor db,
    int itemId,
  ) async {
    final rows = await db.rawQuery('''
      SELECT DISTINCT b.id
      FROM order_lines ol
      JOIN order_nodes n ON n.id = ol.node_id
      JOIN bills b ON b.id = n.bill_id
      WHERE ol.item_id = ? AND b.status = 'void'
    ''', [itemId]);
    return rows.map((r) => r['id']! as int).toList();
  }

  Future<int> countLinesReferencingExtra(
    DatabaseExecutor db,
    int extraId,
  ) async {
    final rows = await db.rawQuery(
      'SELECT COUNT(*) AS cnt FROM order_line_extras WHERE extra_id = ?',
      [extraId],
    );
    return (rows.first['cnt'] as int?) ?? 0;
  }
}
