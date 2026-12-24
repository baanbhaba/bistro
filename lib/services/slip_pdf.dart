import 'dart:typed_data';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import '../core/constants.dart';
import '../core/currency.dart';
import '../models/app_settings.dart';
import '../models/bill.dart';
import '../models/bill_tree.dart';
import 'documents_paths.dart';

class SlipPrintResult {
  const SlipPrintResult({required this.printed, this.fallbackSavedPath});

  final bool printed;
  final String? fallbackSavedPath;
}

class SlipPdfService {
  SlipPdfService(this._pathsService);

  final DocumentsPathsService _pathsService;

  Future<Uint8List> generateSlipBytes({
    required BillDetail detail,
    required AppSettings settings,
  }) async {
    final widthMm = settings.slipPaperWidthMm == 58 ? 58.0 : 80.0;
    final pageFormat = PdfPageFormat(
      widthMm * PdfPageFormat.mm,
      double.infinity,
      marginAll: 3 * PdfPageFormat.mm,
    );
    final sym = settings.currencySymbol;
    final b = detail.bill;
    final tableText = b.tableOrTakeaway == TableOrTakeaway.table
        ? (b.tableNumber != null && b.tableNumber!.isNotEmpty
            ? 'Table ${b.tableNumber}'
            : 'Table')
        : 'Takeaway';

    final doc = pw.Document();
    doc.addPage(
      pw.Page(
        pageFormat: pageFormat,
        build: (context) => pw.Column(
          crossAxisAlignment: pw.CrossAxisAlignment.start,
          mainAxisSize: pw.MainAxisSize.min,
          children: [
            if (settings.restaurantName.trim().isNotEmpty)
              pw.Center(
                child: pw.Text(
                  settings.restaurantName.trim(),
                  style: pw.TextStyle(
                    fontSize: 11,
                    fontWeight: pw.FontWeight.bold,
                  ),
                ),
              ),
            pw.Center(
              child: pw.Text(
                'ORDER #${b.orderNumber}',
                style: pw.TextStyle(
                  fontSize: 16,
                  fontWeight: pw.FontWeight.bold,
                ),
              ),
            ),
            pw.SizedBox(height: 2),
            pw.Text(
              '${BistroDates.formatLocalDateTime(b.createdAt)}  |  $tableText',
              style: const pw.TextStyle(fontSize: 8),
            ),
            if (b.notes != null && b.notes!.isNotEmpty)
              pw.Text('Note: ${b.notes}', style: const pw.TextStyle(fontSize: 8)),
            pw.Divider(thickness: 0.5),
            for (final node in detail.flatNodes) ...[
              if (!detail.isSingleNode)
                pw.Padding(
                  padding: pw.EdgeInsets.only(
                    left: (node.depth - 1) * 6.0,
                    top: 2,
                    bottom: 1,
                  ),
                  child: pw.Row(
                    mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                    children: [
                      pw.Expanded(
                        child: pw.Text(
                          node.nodePath,
                          style: pw.TextStyle(
                            fontSize: 8,
                            fontWeight: pw.FontWeight.bold,
                          ),
                        ),
                      ),
                      pw.Text(
                        CurrencyFormatter.format(node.subtreeSubtotalMinor, sym),
                        style: pw.TextStyle(
                          fontSize: 8,
                          fontWeight: pw.FontWeight.bold,
                        ),
                      ),
                    ],
                  ),
                ),
              for (final line in node.lines)
                pw.Padding(
                  padding: pw.EdgeInsets.only(
                    left: detail.isSingleNode ? 0 : node.depth * 6.0,
                    bottom: 2,
                  ),
                  child: pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.start,
                    children: [
                      pw.Row(
                        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                        children: [
                          pw.Expanded(
                            child: pw.Text(
                              '${line.qty} x ${line.itemName}',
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
                          padding: const pw.EdgeInsets.only(left: 6),
                          child: pw.Text(
                            '+ ${ex.extraName} x${ex.qty} (${CurrencyFormatter.format(ex.priceMinor, sym)})',
                            style: const pw.TextStyle(fontSize: 7.5),
                          ),
                        ),
                      if (line.notes != null && line.notes!.isNotEmpty)
                        pw.Padding(
                          padding: const pw.EdgeInsets.only(left: 6),
                          child: pw.Text(
                            line.notes!,
                            style: pw.TextStyle(
                              fontSize: 7.5,
                              fontStyle: pw.FontStyle.italic,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
            ],
            pw.Divider(thickness: 0.75),
            pw.Row(
              mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
              children: [
                pw.Text(
                  'TOTAL',
                  style: pw.TextStyle(
                    fontSize: 11,
                    fontWeight: pw.FontWeight.bold,
                  ),
                ),
                pw.Text(
                  CurrencyFormatter.format(b.totalMinor, sym),
                  style: pw.TextStyle(
                    fontSize: 11,
                    fontWeight: pw.FontWeight.bold,
                  ),
                ),
              ],
            ),
            pw.SizedBox(height: 4),
            if (detail.payments.isEmpty)
              pw.Text('Payment: Unpaid', style: const pw.TextStyle(fontSize: 8))
            else
              for (final p in detail.payments)
                pw.Row(
                  mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                  children: [
                    pw.Text(
                      p.note != null && p.note!.isNotEmpty
                          ? '${p.method.label} (${p.note})'
                          : p.method.label,
                      style: const pw.TextStyle(fontSize: 8),
                    ),
                    pw.Text(
                      CurrencyFormatter.format(p.amountMinor, sym),
                      style: const pw.TextStyle(fontSize: 8),
                    ),
                  ],
                ),
            pw.SizedBox(height: 8),
          ],
        ),
      ),
    );
    return doc.save();
  }

  Future<SlipPrintResult> printOrSaveSlip({
    required BillDetail detail,
    required AppSettings settings,
  }) async {
    final bytes = await generateSlipBytes(detail: detail, settings: settings);
    try {
      final ok = await Printing.layoutPdf(
        name: 'Order_${detail.bill.orderNumber}_Slip.pdf',
        onLayout: (_) async => bytes,
      );
      if (ok) {
        return const SlipPrintResult(printed: true);
      }
    } catch (_) {
      // Fall through to auto-save fallback.
    }

    final stamp = BistroDates.formatCompactStampMillis(DateTime.now());
    final fileName = 'bistro_slip_${detail.bill.orderNumber}_$stamp.pdf';
    final path = await _pathsService.writeBytes(
      subfolder: BistroConstants.exportsFolder,
      fileName: fileName,
      bytes: bytes,
      mimeType: 'application/pdf',
    );
    return SlipPrintResult(printed: false, fallbackSavedPath: path);
  }
}
