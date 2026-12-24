import 'dart:convert';
import 'dart:typed_data';
import '../core/currency.dart';
import '../models/bill_tree.dart';

class ExportCsvService {
  const ExportCsvService();

  static const List<String> headers = [
    'order_number',
    'bill_status',
    'table_or_takeaway',
    'table_number',
    'bill_created_at',
    'node_path',
    'node_label',
    'node_subtotal_minor',
    'item_name',
    'qty',
    'unit_price_minor',
    'extras_summary',
    'line_total_minor',
    'line_notes',
    'payment_methods_summary',
    'amount_paid_minor',
  ];

  String generateCsv(
    List<BillDetail> bills, {
    bool includeNodeSubtotals = true,
  }) {
    final buf = StringBuffer();
    buf.writeln(headers.map(_escape).join(','));

    for (final detail in bills) {
      final b = detail.bill;
      final paymentSummary = detail.payments
          .map((p) =>
              '${p.method.dbValue} ${CurrencyFormatter.formatPlain(p.amountMinor)}')
          .join('; ');
      final paidMinor = detail.paidSoFarMinor;

      for (final node in detail.flatNodes) {
        for (final line in node.lines) {
          final extrasSummary = line.extras
              .map((ex) =>
                  '${ex.extraName} x${ex.qty} (${CurrencyFormatter.formatPlain(ex.priceMinor)})')
              .join('; ');

          final row = [
            b.orderNumber.toString(),
            b.status.dbValue,
            b.tableOrTakeaway.dbValue,
            b.tableNumber ?? '',
            b.createdAt,
            node.nodePath,
            node.node.label,
            includeNodeSubtotals ? node.subtreeSubtotalMinor.toString() : '',
            line.itemName,
            line.qty.toString(),
            line.unitPriceMinor.toString(),
            extrasSummary,
            line.lineTotalMinor.toString(),
            line.notes ?? '',
            paymentSummary,
            paidMinor.toString(),
          ];
          buf.writeln(row.map(_escape).join(','));
        }
      }
    }
    return buf.toString();
  }

  Uint8List generateBytes(
    List<BillDetail> bills, {
    bool includeNodeSubtotals = true,
  }) {
    return Uint8List.fromList(
      utf8.encode(
        generateCsv(bills, includeNodeSubtotals: includeNodeSubtotals),
      ),
    );
  }

  String _escape(String value) {
    final needsQuotes = value.contains(',') ||
        value.contains('"') ||
        value.contains('\n') ||
        value.contains('\r');
    if (!needsQuotes) return value;
    final escaped = value.replaceAll('"', '""');
    return '"$escaped"';
  }
}
