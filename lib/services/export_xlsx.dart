import 'dart:convert';
import 'dart:typed_data';
import 'package:archive/archive.dart';
import 'package:excel/excel.dart';
import '../core/currency.dart';
import '../models/bill.dart';
import '../models/bill_payment.dart';
import '../models/bill_tree.dart';

class ExportXlsxService {
  const ExportXlsxService();

  Uint8List generateBytes(
    List<BillDetail> bills, {
    bool includeNodeSubtotals = true,
  }) {
    final excel = Excel.createExcel();
    final defaultSheet = excel.getDefaultSheet();

    final ordersSheet = excel['Orders'];
    final linesSheet = excel['Lines'];
    final nodesSheet = excel['Nodes'];
    final paymentsSheet = excel['Payments'];
    final summarySheet = excel['Summary'];

    if (defaultSheet != null && defaultSheet != 'Orders') {
      excel.delete(defaultSheet);
    }

    final headerStyle = CellStyle(bold: true);

    _writeHeader(ordersSheet, const [
      'order_number',
      'status',
      'table/takeaway',
      'table_number',
      'created_at',
      'updated_at',
      'item_count',
      'total',
      'is_reopened',
      'original_paid_minor',
      'day_closed_at',
      'amount_paid_minor',
    ], headerStyle);

    _writeHeader(linesSheet, const [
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
    ], headerStyle);

    _writeHeader(nodesSheet, const [
      'order_number',
      'node_path',
      'label',
      'line_count',
      'subtotal',
    ], headerStyle);

    _writeHeader(paymentsSheet, const [
      'order_number',
      'method',
      'amount',
      'note',
      'created_at',
    ], headerStyle);

    final dayTotals = <String, ({int count, int minor})>{};
    final statusTotals = <BillStatus, ({int count, int minor})>{};
    final methodTotals = <PaymentMethod, ({int count, int minor})>{};

    for (final detail in bills) {
      final b = detail.bill;
      ordersSheet.appendRow([
        IntCellValue(b.orderNumber),
        TextCellValue(b.status.dbValue),
        TextCellValue(b.tableOrTakeaway.dbValue),
        TextCellValue(b.tableNumber ?? ''),
        TextCellValue(b.createdAt),
        TextCellValue(b.updatedAt),
        IntCellValue(detail.totalItemCount),
        DoubleCellValue(b.totalMinor / 100.0),
        IntCellValue(b.isReopened ? 1 : 0),
        b.originalPaidMinor != null
            ? IntCellValue(b.originalPaidMinor!)
            : TextCellValue(''),
        TextCellValue(b.dayClosedAt ?? ''),
        IntCellValue(detail.paidSoFarMinor),
      ]);

      final localDay = DateTime.tryParse(b.createdAt)?.toLocal();
      final dayKey =
          localDay != null ? BistroDates.formatLocalDate(localDay) : 'Unknown';
      final prevDay = dayTotals[dayKey] ?? (count: 0, minor: 0);
      dayTotals[dayKey] = (
        count: prevDay.count + 1,
        minor: prevDay.minor + (b.status == BillStatus.voided ? 0 : b.totalMinor),
      );

      final prevStatus = statusTotals[b.status] ?? (count: 0, minor: 0);
      statusTotals[b.status] = (
        count: prevStatus.count + 1,
        minor: prevStatus.minor + b.totalMinor,
      );

      final paymentSummary = detail.payments
          .map((p) =>
              '${p.method.dbValue} ${CurrencyFormatter.formatPlain(p.amountMinor)}')
          .join('; ');

      for (final node in detail.flatNodes) {
        nodesSheet.appendRow([
          IntCellValue(b.orderNumber),
          TextCellValue(node.nodePath),
          TextCellValue(node.node.label),
          IntCellValue(node.subtreeLineCount),
          includeNodeSubtotals
              ? DoubleCellValue(node.subtreeSubtotalMinor / 100.0)
              : TextCellValue(''),
        ]);

        for (final line in node.lines) {
          final extrasSummary = line.extras
              .map((ex) =>
                  '${ex.extraName} x${ex.qty} (${CurrencyFormatter.formatPlain(ex.priceMinor)})')
              .join('; ');
          linesSheet.appendRow([
            IntCellValue(b.orderNumber),
            TextCellValue(b.status.dbValue),
            TextCellValue(b.tableOrTakeaway.dbValue),
            TextCellValue(b.tableNumber ?? ''),
            TextCellValue(b.createdAt),
            TextCellValue(node.nodePath),
            TextCellValue(node.node.label),
            includeNodeSubtotals
                ? IntCellValue(node.subtreeSubtotalMinor)
                : TextCellValue(''),
            TextCellValue(line.itemName),
            IntCellValue(line.qty),
            IntCellValue(line.unitPriceMinor),
            TextCellValue(extrasSummary),
            IntCellValue(line.lineTotalMinor),
            TextCellValue(line.notes ?? ''),
            TextCellValue(paymentSummary),
            IntCellValue(detail.paidSoFarMinor),
          ]);
        }
      }

      for (final payment in detail.payments) {
        paymentsSheet.appendRow([
          IntCellValue(b.orderNumber),
          TextCellValue(payment.method.dbValue),
          DoubleCellValue(payment.amountMinor / 100.0),
          TextCellValue(payment.note ?? ''),
          TextCellValue(payment.createdAt),
        ]);
        final prevMethod = methodTotals[payment.method] ?? (count: 0, minor: 0);
        methodTotals[payment.method] = (
          count: prevMethod.count + 1,
          minor: prevMethod.minor + payment.amountMinor,
        );
      }
    }

    _writeHeader(
      summarySheet,
      const ['section', 'key', 'order_or_payment_count', 'total'],
      headerStyle,
    );

    final sortedDays = dayTotals.keys.toList()..sort();
    for (final day in sortedDays) {
      final d = dayTotals[day]!;
      summarySheet.appendRow([
        TextCellValue('Per Day'),
        TextCellValue(day),
        IntCellValue(d.count),
        DoubleCellValue(d.minor / 100.0),
      ]);
    }
    for (final status in BillStatus.values) {
      final s = statusTotals[status] ?? (count: 0, minor: 0);
      summarySheet.appendRow([
        TextCellValue('Per Status'),
        TextCellValue(status.dbValue),
        IntCellValue(s.count),
        DoubleCellValue(s.minor / 100.0),
      ]);
    }
    for (final method in PaymentMethod.values) {
      final m = methodTotals[method] ?? (count: 0, minor: 0);
      summarySheet.appendRow([
        TextCellValue('Per Payment Method'),
        TextCellValue(method.dbValue),
        IntCellValue(m.count),
        DoubleCellValue(m.minor / 100.0),
      ]);
    }

    _autoFitColumns(ordersSheet, 12);
    _autoFitColumns(linesSheet, 16);
    _autoFitColumns(nodesSheet, 5);
    _autoFitColumns(paymentsSheet, 5);
    _autoFitColumns(summarySheet, 4);

    final raw = excel.encode();
    if (raw == null) return Uint8List(0);
    return _freezeTopRowInAllSheets(Uint8List.fromList(raw));
  }

  void _writeHeader(Sheet sheet, List<String> cols, CellStyle style) {
    sheet.appendRow([for (final c in cols) TextCellValue(c)]);
    for (var i = 0; i < cols.length; i++) {
      final cell = sheet.cell(
        CellIndex.indexByColumnRow(columnIndex: i, rowIndex: 0),
      );
      cell.cellStyle = style;
    }
  }

  void _autoFitColumns(Sheet sheet, int colCount) {
    for (var c = 0; c < colCount; c++) {
      sheet.setColumnAutoFit(c);
    }
  }

  /// Injects frozen top row (`ySplit="1"`) into each worksheet XML inside XLSX zip.
  Uint8List _freezeTopRowInAllSheets(Uint8List xlsxBytes) {
    final archive = ZipDecoder().decodeBytes(xlsxBytes);
    final out = Archive();
    const freezeTag =
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';

    for (final entry in archive) {
      if (entry.isFile &&
          entry.name.startsWith('xl/worksheets/sheet') &&
          entry.name.endsWith('.xml')) {
        var xml = utf8.decode(entry.content as List<int>);
        if (!xml.contains('ySplit="1"')) {
          if (xml.contains('<sheetViews')) {
            xml = xml.replaceFirst(
              RegExp(r'<sheetViews>.*?</sheetViews>'),
              freezeTag,
            );
          } else if (xml.contains('<sheetData')) {
            xml = xml.replaceFirst('<sheetData', '$freezeTag<sheetData');
          }
        }
        final encoded = utf8.encode(xml);
        out.addFile(ArchiveFile(entry.name, encoded.length, encoded));
      } else {
        out.addFile(entry);
      }
    }
    return Uint8List.fromList(ZipEncoder().encode(out)!);
  }
}
