/// Integer minor-unit currency formatting and parsing.
class CurrencyFormatter {
  CurrencyFormatter._();

  /// Formats integer minor units as `[symbol]1,234.50`.
  static String format(int minorUnits, String symbol) {
    final isNegative = minorUnits < 0;
    final abs = minorUnits.abs();
    final major = abs ~/ 100;
    final minor = abs % 100;
    final majorStr = _withThousands(major.toString());
    final minorStr = minor.toString().padLeft(2, '0');
    final prefix = isNegative ? '-$symbol' : symbol;
    return '$prefix$majorStr.$minorStr';
  }

  /// Formats integer minor units as plain decimal string `1234.50` without symbol.
  static String formatPlain(int minorUnits) {
    final isNegative = minorUnits < 0;
    final abs = minorUnits.abs();
    final major = abs ~/ 100;
    final minor = abs % 100;
    final prefix = isNegative ? '-' : '';
    return '$prefix$major.${minor.toString().padLeft(2, '0')}';
  }

  /// Parses decimal text like `120`, `120.5`, `120.50` into minor units.
  /// Returns null if invalid or negative.
  static int? parseToMinor(String raw) {
    final cleaned = raw.trim().replaceAll(',', '');
    if (cleaned.isEmpty) return null;
    final match = RegExp(r'^(\d+)(?:\.(\d{0,2}))?$').firstMatch(cleaned);
    if (match == null) return null;
    final major = int.tryParse(match.group(1)!);
    if (major == null) return null;
    final frac = match.group(2) ?? '';
    final paddedFrac = frac.padRight(2, '0');
    final minor = int.tryParse(paddedFrac) ?? 0;
    return major * 100 + minor;
  }

  static String _withThousands(String digits) {
    if (digits.length <= 3) return digits;
    final buf = StringBuffer();
    var count = 0;
    for (var i = digits.length - 1; i >= 0; i--) {
      buf.write(digits[i]);
      count++;
      if (count % 3 == 0 && i != 0) {
        buf.write(',');
      }
    }
    return buf.toString().split('').reversed.join();
  }
}

/// Pure Dart timestamp and date formatting helpers (UTC ISO-8601 & local display).
class BistroDates {
  BistroDates._();

  static String nowUtcIso() => DateTime.now().toUtc().toIso8601String();

  static String formatCompactStampMillis(DateTime dt) {
    final l = dt.toLocal();
    final y = l.year.toString().padLeft(4, '0');
    final m = l.month.toString().padLeft(2, '0');
    final d = l.day.toString().padLeft(2, '0');
    final h = l.hour.toString().padLeft(2, '0');
    final min = l.minute.toString().padLeft(2, '0');
    final s = l.second.toString().padLeft(2, '0');
    final ms = l.millisecond.toString().padLeft(3, '0');
    return '$y$m${d}_$h$min${s}_$ms';
  }

  static String formatDateDashStampMillis(DateTime dt) {
    final l = dt.toLocal();
    final y = l.year.toString().padLeft(4, '0');
    final m = l.month.toString().padLeft(2, '0');
    final d = l.day.toString().padLeft(2, '0');
    final h = l.hour.toString().padLeft(2, '0');
    final min = l.minute.toString().padLeft(2, '0');
    final s = l.second.toString().padLeft(2, '0');
    final ms = l.millisecond.toString().padLeft(3, '0');
    return '$y-$m-${d}_$h$min${s}_$ms';
  }

  static String formatLocalDate(DateTime dt) {
    final l = dt.toLocal();
    final y = l.year.toString().padLeft(4, '0');
    final m = l.month.toString().padLeft(2, '0');
    final d = l.day.toString().padLeft(2, '0');
    return '$y-$m-$d';
  }

  static String formatLocalDateTime(String isoUtc) {
    final dt = DateTime.tryParse(isoUtc)?.toLocal();
    if (dt == null) return isoUtc;
    final y = dt.year.toString().padLeft(4, '0');
    final m = dt.month.toString().padLeft(2, '0');
    final d = dt.day.toString().padLeft(2, '0');
    final h = dt.hour.toString().padLeft(2, '0');
    final min = dt.minute.toString().padLeft(2, '0');
    return '$y-$m-$d $h:$min';
  }

  static String formatRelative(String isoUtc, {DateTime? now}) {
    final dt = DateTime.tryParse(isoUtc)?.toLocal();
    if (dt == null) return '';
    final current = (now ?? DateTime.now()).toLocal();
    final diff = current.difference(dt);
    if (diff.inSeconds < 60) return 'Just now';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    if (diff.inHours < 24 &&
        dt.year == current.year &&
        dt.month == current.month &&
        dt.day == current.day) {
      return '${diff.inHours}h ago';
    }
    final yesterday = current.subtract(const Duration(days: 1));
    if (dt.year == yesterday.year &&
        dt.month == yesterday.month &&
        dt.day == yesterday.day) {
      return 'Yesterday';
    }
    final m = dt.month.toString().padLeft(2, '0');
    final d = dt.day.toString().padLeft(2, '0');
    return '${dt.year}-$m-$d';
  }

  /// Converts local inclusive date range [fromDate, toDate] to UTC ISO bounds.
  static (String startUtcIso, String endUtcExclusiveIso) localRangeToUtcBounds(
    DateTime fromLocalDate,
    DateTime toLocalDate,
  ) {
    final startLocal =
        DateTime(fromLocalDate.year, fromLocalDate.month, fromLocalDate.day);
    final endExclusiveLocal =
        DateTime(toLocalDate.year, toLocalDate.month, toLocalDate.day)
            .add(const Duration(days: 1));
    return (
      startLocal.toUtc().toIso8601String(),
      endExclusiveLocal.toUtc().toIso8601String(),
    );
  }
}
