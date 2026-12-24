import 'package:sqflite/sqflite.dart';

class SettingsDao {
  const SettingsDao();

  Future<Map<String, String>> getAll(DatabaseExecutor db) async {
    final rows = await db.query('settings');
    final map = <String, String>{};
    for (final row in rows) {
      map[row['key']! as String] = row['value']! as String;
    }
    return map;
  }

  Future<String?> getValue(DatabaseExecutor db, String key) async {
    final rows = await db.query(
      'settings',
      columns: ['value'],
      where: 'key = ?',
      whereArgs: [key],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return rows.first['value'] as String?;
  }

  Future<void> setValue(DatabaseExecutor db, String key, String value) async {
    await db.insert(
      'settings',
      {'key': key, 'value': value},
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }
}
