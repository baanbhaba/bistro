import 'package:sqflite/sqflite.dart';
import '../core/constants.dart';
import 'schema.dart';

/// Handles initial schema creation and versioned SQLite migrations.
class BistroMigrations {
  BistroMigrations._();

  static Future<void> onCreate(Database db, int version) async {
    for (final stmt in BistroSchema.createStatementsV1) {
      await db.execute(stmt);
    }
    final batch = db.batch();
    BistroConstants.defaultSettings.forEach((key, value) {
      batch.insert(
        'settings',
        {'key': key, 'value': value},
        conflictAlgorithm: ConflictAlgorithm.ignore,
      );
    });
    await batch.commit(noResult: true);
  }

  static Future<void> onUpgrade(
    Database db,
    int oldVersion,
    int newVersion,
  ) async {
    // Migration scaffold for future schema versions (> 1).
    for (var v = oldVersion + 1; v <= newVersion; v++) {
      switch (v) {
        case 1:
          break;
        default:
          break;
      }
    }
  }
}
