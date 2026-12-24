import '../core/constants.dart';
import '../core/currency.dart';
import '../core/errors.dart';
import '../db/daos/settings_dao.dart';
import '../db/database_helper.dart';
import '../models/app_settings.dart';

class SettingsRepository {
  SettingsRepository(this._dbHelper, [this._dao = const SettingsDao()]);

  final BistroDatabase _dbHelper;
  final SettingsDao _dao;

  Future<AppSettings> load() async {
    final db = await _dbHelper.database;
    final raw = await _dao.getAll(db);
    return AppSettings.fromMap(raw);
  }

  Future<void> setRestaurantName(String name) async {
    final db = await _dbHelper.database;
    await _dao.setValue(db, BistroConstants.settingRestaurantName, name.trim());
  }

  Future<void> setCurrencySymbol(String symbol) async {
    final trimmed = symbol.trim();
    if (trimmed.isEmpty || trimmed.length > 3) {
      throw const BistroException('Currency symbol must be 1 to 3 characters.');
    }
    final db = await _dbHelper.database;
    await _dao.setValue(db, BistroConstants.settingCurrencySymbol, trimmed);
  }

  Future<void> setTableNumberEnabled(bool enabled) async {
    final db = await _dbHelper.database;
    await _dao.setValue(
      db,
      BistroConstants.settingTableNumberEnabled,
      enabled ? '1' : '0',
    );
  }

  Future<void> setSlipPaperWidthMm(int widthMm) async {
    if (widthMm != 58 && widthMm != 80) {
      throw const BistroException('Slip width must be 58mm or 80mm.');
    }
    final db = await _dbHelper.database;
    await _dao.setValue(
      db,
      BistroConstants.settingSlipPaperWidthMm,
      widthMm.toString(),
    );
  }

  Future<void> setDefaultExportFormat(String format) async {
    const allowed = {'pdf', 'xlsx', 'csv'};
    final normalized = format.toLowerCase();
    if (!allowed.contains(normalized)) {
      throw const BistroException('Unsupported export format.');
    }
    final db = await _dbHelper.database;
    await _dao.setValue(
      db,
      BistroConstants.settingDefaultExportFormat,
      normalized,
    );
  }

  Future<void> setAutoCloseNudgeEnabled(bool enabled) async {
    final db = await _dbHelper.database;
    await _dao.setValue(
      db,
      BistroConstants.settingAutoCloseNudgeEnabled,
      enabled ? '1' : '0',
    );
  }

  Future<void> setAutoCloseNudgeTime(String hhMm) async {
    if (!RegExp(r'^\d{2}:\d{2}$').hasMatch(hhMm)) {
      throw const BistroException('Time must use HH:MM format.');
    }
    final db = await _dbHelper.database;
    await _dao.setValue(db, BistroConstants.settingAutoCloseNudgeTime, hhMm);
  }

  Future<void> setLastAutoBackupAt(String utcIso) async {
    final db = await _dbHelper.database;
    await _dao.setValue(db, BistroConstants.settingLastAutoBackupAt, utcIso);
  }

  Future<void> resetOrderCounter() async {
    final db = await _dbHelper.database;
    await _dao.setValue(db, BistroConstants.settingNextOrderNumber, '1');
  }

  /// Returns true when auto-close nudge is enabled, local time >= configured time,
  /// today has orders, and no bill today has day_closed_at set.
  Future<bool> shouldShowAutoCloseNudge({DateTime? now}) async {
    final settings = await load();
    if (!settings.autoCloseNudgeEnabled) return false;

    final current = (now ?? DateTime.now()).toLocal();
    final parts = settings.autoCloseNudgeTime.split(':');
    if (parts.length != 2) return false;
    final nudgeHour = int.tryParse(parts[0]) ?? 23;
    final nudgeMinute = int.tryParse(parts[1]) ?? 0;
    final threshold = DateTime(
      current.year,
      current.month,
      current.day,
      nudgeHour,
      nudgeMinute,
    );
    if (current.isBefore(threshold)) return false;

    final (startUtc, endUtc) = BistroDates.localRangeToUtcBounds(current, current);
    final db = await _dbHelper.database;
    final orderRows = await db.rawQuery(
      'SELECT COUNT(*) AS cnt FROM bills WHERE created_at >= ? AND created_at < ?',
      [startUtc, endUtc],
    );
    final ordersToday = (orderRows.first['cnt'] as int?) ?? 0;
    if (ordersToday == 0) return false;

    final closedRows = await db.rawQuery(
      'SELECT COUNT(*) AS cnt FROM bills WHERE created_at >= ? AND created_at < ? AND day_closed_at IS NOT NULL',
      [startUtc, endUtc],
    );
    final closedToday = (closedRows.first['cnt'] as int?) ?? 0;
    return closedToday == 0;
  }
}
