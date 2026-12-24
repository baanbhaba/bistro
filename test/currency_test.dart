import 'package:bistro/core/currency.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('CurrencyFormatter', () {
    test('formats minor units with symbol and thousands separators', () {
      expect(CurrencyFormatter.format(0, '₹'), '₹0.00');
      expect(CurrencyFormatter.format(50, '₹'), '₹0.50');
      expect(CurrencyFormatter.format(12345, '₹'), '₹123.45');
      expect(CurrencyFormatter.format(1234567, '₹'), '₹12,345.67');
      expect(CurrencyFormatter.format(-2500, r'$'), r'-$25.00');
    });

    test('parses valid decimal inputs into integer minor units', () {
      expect(CurrencyFormatter.parseToMinor('0'), 0);
      expect(CurrencyFormatter.parseToMinor('120'), 12000);
      expect(CurrencyFormatter.parseToMinor('120.5'), 12050);
      expect(CurrencyFormatter.parseToMinor('120.05'), 12005);
      expect(CurrencyFormatter.parseToMinor('1,234.50'), 123450);
      expect(CurrencyFormatter.parseToMinor('-10'), isNull);
      expect(CurrencyFormatter.parseToMinor('abc'), isNull);
    });
  });

  group('BistroDates', () {
    test('converts local date range to UTC exclusive end bound', () {
      final from = DateTime(2026, 5, 10);
      final to = DateTime(2026, 5, 10);
      final (startIso, endIso) = BistroDates.localRangeToUtcBounds(from, to);
      final start = DateTime.parse(startIso);
      final end = DateTime.parse(endIso);
      expect(end.difference(start), const Duration(hours: 24));
    });
  });
}
