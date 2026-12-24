/// Application-wide constants and default settings values.
class BistroConstants {
  BistroConstants._();

  static const String appName = 'Bistro';
  static const String appVersion = '1.0.0';
  static const int dbSchemaVersion = 1;
  static const String dbFileName = 'bistro.db';

  static const int maxTreeDepth = 5;
  static const int recommendedMaxTreeDepth = 3;
  static const int maxTileOrderDigits = 5;
  static const int searchDebounceMs = 150;
  static const int undoSnackbarSeconds = 4;
  static const int recentItemsLimit = 8;
  static const int recentItemsDays = 7;

  static const String rootNodeLabel = 'Order';

  static const String documentsRootFolder = 'Bistro';
  static const String exportsFolder = 'exports';
  static const String closesFolder = 'closes';
  static const String backupsFolder = 'backups';
  static const String readmeFileName = 'README.txt';

  static const String settingRestaurantName = 'restaurant_name';
  static const String settingCurrencySymbol = 'currency_symbol';
  static const String settingNextOrderNumber = 'next_order_number';
  static const String settingDefaultExportFormat = 'default_export_format';
  static const String settingSlipPaperWidthMm = 'slip_paper_width_mm';
  static const String settingAutoBackupKeepDays = 'auto_backup_keep_days';
  static const String settingLastAutoBackupAt = 'last_auto_backup_at';
  static const String settingAutoCloseNudgeEnabled = 'auto_close_nudge_enabled';
  static const String settingAutoCloseNudgeTime = 'auto_close_nudge_time';
  static const String settingAppVersion = 'app_version';
  static const String settingTableNumberEnabled = 'table_number_enabled';

  static const Map<String, String> defaultSettings = {
    settingRestaurantName: '',
    settingCurrencySymbol: '₹',
    settingNextOrderNumber: '1',
    settingDefaultExportFormat: 'xlsx',
    settingSlipPaperWidthMm: '80',
    settingAutoBackupKeepDays: '7',
    settingLastAutoBackupAt: '',
    settingAutoCloseNudgeEnabled: '1',
    settingAutoCloseNudgeTime: '23:00',
    settingAppVersion: appVersion,
    settingTableNumberEnabled: '1',
  };

  static const String documentsReadmeText = '''BISTRO DATA FOLDERS

Folders inside Documents/Bistro/:
1. exports/  Ad-hoc CSV, XLSX, and PDF order exports.
2. closes/   Day Close and Export Now XLSX snapshots.
3. backups/  Automatic rolling 7-day SQLite backups and manual backups.

Restoring a database backup:
1. Open Bistro and go to Settings.
2. Select Restore DB and pick a .db file from backups/.
3. Bistro validates the file with SQLite integrity_check before swapping.
4. Confirm "Restart to apply" to exit cleanly, then relaunch Bistro.
''';
}
