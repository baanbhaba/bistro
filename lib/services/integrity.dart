import 'dart:io';
import 'package:sqflite/sqflite.dart';
import '../db/database_helper.dart';

class IntegrityService {
  IntegrityService(this._dbHelper);

  final BistroDatabase _dbHelper;

  Future<bool> runQuickCheck() async {
    try {
      final db = await _dbHelper.database;
      final rows = await db.rawQuery('PRAGMA quick_check');
      return _isOkRows(rows);
    } catch (_) {
      return false;
    }
  }

  Future<bool> attemptRepair() async {
    try {
      final db = await _dbHelper.database;
      await db.rawQuery('PRAGMA integrity_check');
      await db.execute('VACUUM');
      await db.execute('REINDEX');
      final rows = await db.rawQuery('PRAGMA quick_check');
      return _isOkRows(rows);
    } catch (_) {
      return false;
    }
  }

  Future<bool> validateExternalDbFile(String path) async {
    final file = File(path);
    if (!await file.exists()) return false;
    BistroDatabase.ensureFfiInitialized();
    Database? extDb;
    try {
      extDb = await openDatabase(path, readOnly: true, singleInstance: false);
      final rows = await extDb.rawQuery('PRAGMA integrity_check');
      return _isOkRows(rows);
    } catch (_) {
      return false;
    } finally {
      if (extDb != null && extDb.isOpen) {
        await extDb.close();
      }
    }
  }

  static bool _isOkRows(List<Map<String, Object?>> rows) {
    if (rows.length != 1) return false;
    final val = rows.first.values.first;
    return val?.toString().toLowerCase() == 'ok';
  }
}
