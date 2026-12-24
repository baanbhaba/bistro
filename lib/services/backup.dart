import 'dart:io';
import 'package:path/path.dart' as p;
import '../core/constants.dart';
import '../core/currency.dart';
import '../core/errors.dart';
import '../db/database_helper.dart';
import '../repositories/settings_repository.dart';
import 'documents_paths.dart';
import 'integrity.dart';

class BackupService {
  BackupService({
    required BistroDatabase dbHelper,
    required DocumentsPathsService pathsService,
    required SettingsRepository settingsRepo,
    required IntegrityService integrityService,
  })  : _dbHelper = dbHelper,
        _pathsService = pathsService,
        _settingsRepo = settingsRepo,
        _integrityService = integrityService;

  final BistroDatabase _dbHelper;
  final DocumentsPathsService _pathsService;
  final SettingsRepository _settingsRepo;
  final IntegrityService _integrityService;

  Future<void> runAutoBackupIfDue({DateTime? now}) async {
    try {
      final settings = await _settingsRepo.load();
      final current = (now ?? DateTime.now()).toUtc();
      if (settings.lastAutoBackupAt.isNotEmpty) {
        final last = DateTime.tryParse(settings.lastAutoBackupAt);
        if (last != null && current.difference(last).inHours < 24) {
          return;
        }
      }

      final stamp = BistroDates.formatCompactStampMillis(current);
      final fileName = 'bistro_auto_$stamp.db';
      final backupsDir =
          await _pathsService.subfolderPath(BistroConstants.backupsFolder);
      final targetPath = p.join(backupsDir, fileName);
      await _dbHelper.writeSnapshotCopy(targetPath);

      final bytes = await File(targetPath).readAsBytes();
      await _pathsService.writeBytes(
        subfolder: BistroConstants.backupsFolder,
        fileName: fileName,
        bytes: bytes,
        mimeType: 'application/octet-stream',
      );

      await _settingsRepo.setLastAutoBackupAt(current.toIso8601String());
      await _pruneOldAutoBackups(backupsDir, settings.autoBackupKeepDays);
    } catch (_) {
      // Auto-backup failures on launch are non-blocking.
    }
  }

  Future<String> createManualBackup() async {
    final stamp = BistroDates.formatCompactStampMillis(DateTime.now());
    final fileName = 'bistro_manual_$stamp.db';
    final backupsDir =
        await _pathsService.subfolderPath(BistroConstants.backupsFolder);
    final targetPath = p.join(backupsDir, fileName);
    await _dbHelper.writeSnapshotCopy(targetPath);

    final bytes = await File(targetPath).readAsBytes();
    return _pathsService.writeBytes(
      subfolder: BistroConstants.backupsFolder,
      fileName: fileName,
      bytes: bytes,
      mimeType: 'application/octet-stream',
    );
  }

  Future<void> restoreFromFile(String incomingPath) async {
    final valid = await _integrityService.validateExternalDbFile(incomingPath);
    if (!valid) {
      throw const IntegrityFailureException(
        'Selected file failed SQLite integrity check.',
      );
    }

    final dbPath = await _dbHelper.resolveDbPath();
    await _dbHelper.close();

    for (final suffix in const ['-wal', '-shm']) {
      final sidecar = File('$dbPath$suffix');
      if (await sidecar.exists()) {
        await sidecar.delete();
      }
    }

    await File(incomingPath).copy(dbPath);
  }

  Future<void> _pruneOldAutoBackups(String backupsDir, int keepCount) async {
    final keep = keepCount < 1 ? 7 : keepCount;
    final dir = Directory(backupsDir);
    if (!await dir.exists()) return;
    final autoFiles = dir
        .listSync()
        .whereType<File>()
        .where((f) => p.basename(f.path).startsWith('bistro_auto_'))
        .toList();
    autoFiles.sort((a, b) => p.basename(b.path).compareTo(p.basename(a.path)));
    if (autoFiles.length <= keep) return;
    for (final old in autoFiles.sublist(keep)) {
      try {
        await old.delete();
      } catch (_) {}
    }
  }
}
