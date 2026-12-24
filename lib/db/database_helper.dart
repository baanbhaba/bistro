import 'dart:io';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:sqflite/sqflite.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import '../core/constants.dart';
import 'migrations.dart';
import 'schema.dart';

/// Manages SQLite connection, pragmas, path resolution, and restore swaps.
class BistroDatabase {
  BistroDatabase({String? overridePath, bool inMemory = false})
      : _overridePath = overridePath,
        _inMemory = inMemory;

  final String? _overridePath;
  final bool _inMemory;

  Database? _db;
  String? _resolvedPath;
  static bool _ffiInitialized = false;

  static void ensureFfiInitialized() {
    if (_ffiInitialized) return;
    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      sqfliteFfiInit();
      databaseFactory = databaseFactoryFfi;
    }
    _ffiInitialized = true;
  }

  Future<String> resolveDbPath() async {
    if (_resolvedPath != null) return _resolvedPath!;
    if (_inMemory) {
      _resolvedPath = inMemoryDatabasePath;
      return _resolvedPath!;
    }
    if (_overridePath != null) {
      _resolvedPath = _overridePath;
      return _resolvedPath!;
    }

    if (Platform.isWindows) {
      final appData = Platform.environment['APPDATA'];
      final baseDir = (appData != null && appData.isNotEmpty)
          ? Directory(p.join(appData, BistroConstants.documentsRootFolder))
          : Directory(
              p.join(
                (await getApplicationSupportDirectory()).path,
                BistroConstants.documentsRootFolder,
              ),
            );
      if (!await baseDir.exists()) {
        await baseDir.create(recursive: true);
      }
      _resolvedPath = p.join(baseDir.path, BistroConstants.dbFileName);
      return _resolvedPath!;
    }

    final dbDir = await getDatabasesPath();
    final dir = Directory(dbDir);
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    _resolvedPath = p.join(dbDir, BistroConstants.dbFileName);
    return _resolvedPath!;
  }

  Future<Database> get database async {
    if (_db != null && _db!.isOpen) return _db!;
    return open();
  }

  Future<Database> open() async {
    ensureFfiInitialized();
    final path = await resolveDbPath();
    _db = await openDatabase(
      path,
      version: BistroSchema.version,
      onConfigure: (db) async {
        await applyPragmas(db);
      },
      onCreate: BistroMigrations.onCreate,
      onUpgrade: BistroMigrations.onUpgrade,
      onOpen: (db) async {
        await applyPragmas(db);
      },
    );
    return _db!;
  }

  static Future<void> applyPragmas(Database db) async {
    await db.rawQuery('PRAGMA journal_mode=WAL');
    await db.execute('PRAGMA synchronous=FULL');
    await db.execute('PRAGMA foreign_keys=ON');
    await db.rawQuery('PRAGMA busy_timeout=5000');
  }

  Future<void> close() async {
    final current = _db;
    _db = null;
    if (current != null && current.isOpen) {
      await current.close();
    }
  }

  /// Creates a consistent file copy of the database using SQLite VACUUM INTO
  /// or WAL checkpoint + file copy fallback.
  Future<void> writeSnapshotCopy(String targetFilePath) async {
    final db = await database;
    final escaped = targetFilePath.replaceAll("'", "''");
    try {
      await db.rawQuery("VACUUM INTO '$escaped'");
    } catch (_) {
      await db.rawQuery('PRAGMA wal_checkpoint(TRUNCATE)');
      final srcPath = await resolveDbPath();
      if (srcPath != inMemoryDatabasePath) {
        await File(srcPath).copy(targetFilePath);
      }
    }
  }
}
