import 'package:flutter/foundation.dart';
import '../core/constants.dart';

@immutable
class AppSettings {
  const AppSettings({
    required this.restaurantName,
    required this.currencySymbol,
    required this.nextOrderNumber,
    required this.defaultExportFormat,
    required this.slipPaperWidthMm,
    required this.autoBackupKeepDays,
    required this.lastAutoBackupAt,
    required this.autoCloseNudgeEnabled,
    required this.autoCloseNudgeTime,
    required this.appVersion,
    required this.tableNumberEnabled,
  });

  final String restaurantName;
  final String currencySymbol;
  final int nextOrderNumber;
  final String defaultExportFormat;
  final int slipPaperWidthMm;
  final int autoBackupKeepDays;
  final String lastAutoBackupAt;
  final bool autoCloseNudgeEnabled;
  final String autoCloseNudgeTime;
  final String appVersion;
  final bool tableNumberEnabled;

  String get displayTitle =>
      restaurantName.trim().isEmpty ? BistroConstants.appName : restaurantName.trim();

  factory AppSettings.fromMap(Map<String, String> raw) {
    String val(String key) =>
        raw[key] ?? BistroConstants.defaultSettings[key] ?? '';

    return AppSettings(
      restaurantName: val(BistroConstants.settingRestaurantName),
      currencySymbol: val(BistroConstants.settingCurrencySymbol).isEmpty
          ? '₹'
          : val(BistroConstants.settingCurrencySymbol),
      nextOrderNumber:
          int.tryParse(val(BistroConstants.settingNextOrderNumber)) ?? 1,
      defaultExportFormat: val(BistroConstants.settingDefaultExportFormat),
      slipPaperWidthMm:
          int.tryParse(val(BistroConstants.settingSlipPaperWidthMm)) ?? 80,
      autoBackupKeepDays:
          int.tryParse(val(BistroConstants.settingAutoBackupKeepDays)) ?? 7,
      lastAutoBackupAt: val(BistroConstants.settingLastAutoBackupAt),
      autoCloseNudgeEnabled:
          val(BistroConstants.settingAutoCloseNudgeEnabled) == '1',
      autoCloseNudgeTime: val(BistroConstants.settingAutoCloseNudgeTime),
      appVersion: val(BistroConstants.settingAppVersion),
      tableNumberEnabled: val(BistroConstants.settingTableNumberEnabled) == '1',
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is AppSettings &&
          restaurantName == other.restaurantName &&
          currencySymbol == other.currencySymbol &&
          nextOrderNumber == other.nextOrderNumber &&
          defaultExportFormat == other.defaultExportFormat &&
          slipPaperWidthMm == other.slipPaperWidthMm &&
          autoBackupKeepDays == other.autoBackupKeepDays &&
          lastAutoBackupAt == other.lastAutoBackupAt &&
          autoCloseNudgeEnabled == other.autoCloseNudgeEnabled &&
          autoCloseNudgeTime == other.autoCloseNudgeTime &&
          appVersion == other.appVersion &&
          tableNumberEnabled == other.tableNumberEnabled;

  @override
  int get hashCode => Object.hash(
        restaurantName,
        currencySymbol,
        nextOrderNumber,
        defaultExportFormat,
        slipPaperWidthMm,
        autoBackupKeepDays,
        lastAutoBackupAt,
        autoCloseNudgeEnabled,
        autoCloseNudgeTime,
        appVersion,
        tableNumberEnabled,
      );
}
