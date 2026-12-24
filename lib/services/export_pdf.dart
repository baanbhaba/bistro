import 'dart:typed_data';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import '../core/currency.dart';
import '../models/app_settings.dart';
import '../models/bill.dart';
import '../models/bill_payment.dart';
import '../models/bill_tree.dart';

class ExportPdfService {
  const ExportPdfService();

  Future<Uint8List> generateBytes({
    required List<BillDetail> bills,
    required AppSettings settings,
    required String rangeLabel,
    bool includeNodeSubtotals = true,
  }) async {
    final doc = pw.Document();
    final sym = settings.currencySymbol;

    var totalRevenueMinor = 0;
    final statusCounts = <BillStatus, int>{};
    final statusTotals = <BillStatus, int>{};
    final paymentCounts = <PaymentMethod, int>{};
    final paymentTotals = <PaymentMethod, int>{};
    var unpaidCount = 0;
    var unpaidMinor = 0;

    for (final detail in bills) {
      final b = detail.bill;
      statusCounts[b.status] = (statusCounts[b.status] ?? 0) + 1;
      statusTotals[b.status] = (statusTotals[b.status] ?? 0) + b.totalMinor;
      if (b.status != BillStatus.voided) {
        totalRevenueMinor += b.totalMinor;
      }
      if (b.status != BillStatus.paid && b.status != BillStatus.voided) {
        unpaidCount++;
        unpaidMinor += (b.totalMinor - detail.paidSoFarMinor).clamp(0, b.totalMinor);
      }
      for (final p in detail.payments) {
        paymentCounts[p.method] = (paymentCounts[p.method] ?? 0) + 1;
        paymentTotals[p.method] = (paymentTotals[p.method] ?? 0) + p.amountMinor;
      }
    }

    // Page 1: Summary
    doc.addPage(
      pw.Page(
        pageFormat: PdfPageFormat.a4,
        margin: const pw.EdgeInsets.all(24),
        build: (context) => pw.Column(
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          children: [
            pw.Text(
              '${settings.displayTitle} - Order Export Summary',
              style: pw.TextStyle(fontSize: 16, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 4),
            pw.Text('Range: $rangeLabel', style: const pw.TextStyle(fontSize: 10)),
            pw.Text(
              'Generated: ${BistroDates.formatLocalDateTime(BistroDates.nowUtcIso())}',
              style: const pw.TextStyle(fontSize: 10),
            ),
            pw.Divider(),
            pw.SizedBox(height: 8),
            pw.Text(
              'Orders: ${bills.length}    Revenue (non-void): ${CurrencyFormatter.format(totalRevenueMinor, sym)}',
              style: pw.TextStyle(fontSize: 12, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 12),
            pw.Text(
              'By Status',
              style: pw.TextStyle(fontSize: 11, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 4),
            pw.TableHelper.fromTextArray(
              headers: const ['Status', 'Count', 'Total'],
              data: [
                for (final s in BillStatus.values)
                  [
                    s.label,
                    (statusCounts[s] ?? 0).toString(),
                    CurrencyFormatter.format(statusTotals[s] ?? 0, sym),
                  ],
              ],
            ),
            pw.SizedBox(height: 16),
            pw.Text(
              'Payments',
              style: pw.TextStyle(fontSize: 11, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 4),
            pw.TableHelper.fromTextArray(
              headers: const ['Method', 'Payments', 'Total'],
              data: [
                for (final m in PaymentMethod.values)
                  [
                    m.label,
                    (paymentCounts[m] ?? 0).toString(),
                    CurrencyFormatter.format(paymentTotals[m] ?? 0, sym),
                  ],
                [
                  'Unpaid Balance',
                  unpaidCount.toString(),
                  CurrencyFormatter.format(unpaidMinor, sym),
                ],
              ],
            ),
          ],
        ),
      ),
    );

    // Pages 2+: One section per bill.
    if (bills.isNotEmpty) {
      doc.addPage(
        pw.MultiPage(
          pageFormat: PdfPageFormat.a4,
          margin: const pw.EdgeInsets.all(24),
          build: (context) => [
            for (final detail in bills) ...[
              _buildBillSection(
                detail,
                sym,
                includeNodeSubtotals: includeNodeSubtotals,
              ),
              pw.SizedBox(height: 14),
            ],
          ],
        ),
      );
    }

    return doc.save();
  }

  pw.Widget _buildBillSection(
    BillDetail detail,
    String sym, {
    required bool includeNodeSubtotals,
  }) {
    final b = detail.bill;
    final tableLabel = b.tableOrTakeaway == TableOrTakeaway.table
        ? (b.tableNumber != null && b.tableNumber!.isNotEmpty
            ? 'Table ${b.tableNumber}'
            : 'Table')
        : 'Takeaway';

    return pw.Container(
      padding: const pw.EdgeInsets.all(8),
      decoration: pw.BoxDecoration(
        border: pw.Border.all(color: PdfColors.grey600, width: 0.75),
      ),
      child: pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.start,
        children: [
          pw.Row(
            mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
            children: [
              pw.Text(
                'Order #${b.orderNumber}  [$tableLabel]',
                style: pw.TextStyle(fontSize: 12, fontWeight: pw.FontWeight.bold),
              ),
              pw.Text(
                '${b.status.label}  |  ${BistroDates.formatLocalDateTime(b.createdAt)}',
                style: const pw.TextStyle(fontSize: 9),
              ),
            ],
          ),
          if (b.notes != null && b.notes!.isNotEmpty)
            pw.Text('Order note: ${b.notes}', style: const pw.TextStyle(fontSize: 9)),
          if (b.voidReason != null && b.voidReason!.isNotEmpty)
            pw.Text('Void reason: ${b.voidReason}', style: const pw.TextStyle(fontSize: 9)),
          pw.Divider(thickness: 0.5),
          for (final node in detail.flatNodes) ...[
            if (!detail.isSingleNode)
              pw.Padding(
                padding: pw.EdgeInsets.only(left: (node.depth - 1) * 10.0, top: 2),
                child: pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    pw.Text(
                      node.nodePath,
                      style: pw.TextStyle(fontSize: 9, fontWeight: pw.FontWeight.bold),
                    ),
                    if (includeNodeSubtotals)
                      pw.Text(
                        CurrencyFormatter.format(node.subtreeSubtotalMinor, sym),
                        style: pw.TextStyle(fontSize: 9, fontWeight: pw.FontWeight.bold),
                      ),
                  ],
                ),
              ),
            for (final line in node.lines)
              pw.Padding(
                padding: pw.EdgeInsets.only(
                  left: detail.isSingleNode ? 0 : node.depth * 10.0,
                  top: 2,
                ),
                child: pw.Column(
                  crossAxisAlignment: pw.CrossAxisAlignment.start,
                  children: [
                    pw.Row(
                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                      children: [
                        pw.Expanded(
                          child: pw.Text(
                            '${line.qty} x ${line.itemName} (${CurrencyFormatter.format(line.unitPriceMinor, sym)})',
                            style: const pw.TextStyle(fontSize: 9),
                          ),
                        ),
                        pw.Text(
                          CurrencyFormatter.format(line.lineTotalMinor, sym),
                          style: const pw.TextStyle(fontSize: 9),
                        ),
                      ],
                    ),
                    for (final ex in line.extras)
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(left: 10),
                        child: pw.Text(
                          '+ ${ex.extraName} x${ex.qty} (${CurrencyFormatter.format(ex.priceMinor, sym)})',
                          style: const pw.TextStyle(fontSize: 8),
                        ),
                      ),
                    if (line.notes != null && line.notes!.isNotEmpty)
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(left: 10),
                        child: pw.Text(
                          line.notes!,
                          style: pw.TextStyle(fontSize: 8, fontStyle: pw.FontStyle.italic),
                        ),
                      ),
                  ],
                ),
              ),
          ],
          pw.Divider(thickness: 0.5),
          pw.Row(
            mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
            children: [
              pw.Text(
                detail.payments.isEmpty
                    ? 'Payments: Unpaid'
                    : 'Payments: ${detail.payments.map((p) => '${p.method.label} ${CurrencyFormatter.format(p.amountMinor, sym)}').join(', ')}',
                style: const pw.TextStyle(fontSize: 9),
              ),
              pw.Text(
                'Grand Total: ${CurrencyFormatter.format(b.totalMinor, sym)}',
                style: pw.TextStyle(fontSize: 10, fontWeight: pw.FontWeight.bold),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
