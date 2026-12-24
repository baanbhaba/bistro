import 'dart:io';
import 'package:bistro/core/constants.dart';
import 'package:bistro/db/database_helper.dart';
import 'package:bistro/models/app_settings.dart';
import 'package:bistro/repositories/bills_repository.dart';
import 'package:bistro/repositories/menu_repository.dart';
import 'package:bistro/repositories/payments_repository.dart';
import 'package:bistro/models/bill_payment.dart';
import 'package:bistro/services/export_csv.dart';
import 'package:bistro/services/export_pdf.dart';
import 'package:bistro/services/export_xlsx.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

void main() {
  late Directory tempDir;
  late BistroDatabase dbHelper;
  late BillsRepository billsRepo;
  late MenuRepository menuRepo;
  late PaymentsRepository paymentsRepo;

  setUp(() async {
    tempDir = Directory.systemTemp.createTempSync('bistro_export_test_');
    dbHelper = BistroDatabase(overridePath: p.join(tempDir.path, 'bistro.db'));
    await dbHelper.open();

    billsRepo = BillsRepository(dbHelper);
    menuRepo = MenuRepository(dbHelper);
    paymentsRepo = PaymentsRepository(dbHelper);
  });

  tearDown(() async {
    await dbHelper.close();
    if (tempDir.existsSync()) {
      tempDir.deleteSync(recursive: true);
    }
  });

  test('generates CSV, XLSX, and PDF with order_number, node_path, and subtotals', () async {
    final catId = await menuRepo.addCategory('Starters');
    final extraId = await menuRepo.addExtra(name: 'Dip', priceMinor: 2000);
    final itemId = await menuRepo.addItem(
      name: 'Chilli Paneer',
      priceMinor: 18000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [extraId],
    );

    final billId = await billsRepo.createBill(tableNumber: '4');
    final rootId = (await billsRepo.fetchDetail(billId))!.rootNode.node.id;
    final round1Id = await billsRepo.addChildNode(
      billId: billId,
      parentNodeId: rootId,
      label: 'Round 1',
    );
    await billsRepo.addLine(
      billId: billId,
      nodeId: round1Id,
      itemId: itemId,
      qty: 1,
      extras: [ExtraSelectionInput(extraId: extraId, qty: 1)],
      notes: 'less spicy',
    );
    await paymentsRepo.addPayments(
      billId: billId,
      drafts: const [PaymentDraft(method: PaymentMethod.cash, amountMinor: 20000)],
    );

    final bills = await billsRepo.fetchDetailsInScope(includeVoid: false);
    expect(bills.length, 1);

    final csv = const ExportCsvService().generateCsv(bills);
    final lines = csv.trim().split('\n');
    expect(lines.length, 2);
    expect(lines.first, contains('order_number,bill_status,table_or_takeaway'));
    expect(lines[1], contains('Order > Round 1'));
    expect(lines[1], contains('20000'));
    expect(lines[1], contains('cash 200.00'));

    final xlsxBytes = const ExportXlsxService().generateBytes(bills);
    expect(xlsxBytes.length, greaterThan(500));

    final pdfBytes = await const ExportPdfService().generateBytes(
      bills: bills,
      settings: AppSettings.fromMap(BistroConstants.defaultSettings),
      rangeLabel: 'Today',
    );
    expect(pdfBytes.length, greaterThan(500));
  });
}
