import 'dart:io';
import 'package:bistro/core/errors.dart';
import 'package:bistro/db/database_helper.dart';
import 'package:bistro/models/bill.dart';
import 'package:bistro/models/bill_payment.dart';
import 'package:bistro/repositories/bills_repository.dart';
import 'package:bistro/repositories/menu_repository.dart';
import 'package:bistro/repositories/payments_repository.dart';
import 'package:bistro/repositories/settings_repository.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

void main() {
  late Directory tempDir;
  late BistroDatabase dbHelper;
  late BillsRepository billsRepo;
  late MenuRepository menuRepo;
  late PaymentsRepository paymentsRepo;
  late SettingsRepository settingsRepo;

  late int catId;
  late int itemPaneerId;
  late int itemNaanId;
  late int extraCheeseId;
  late int extraButterId;

  setUp(() async {
    tempDir = Directory.systemTemp.createTempSync('bistro_repo_test_');
    dbHelper = BistroDatabase(overridePath: p.join(tempDir.path, 'bistro.db'));
    await dbHelper.open();

    billsRepo = BillsRepository(dbHelper);
    menuRepo = MenuRepository(dbHelper);
    paymentsRepo = PaymentsRepository(dbHelper);
    settingsRepo = SettingsRepository(dbHelper);

    catId = await menuRepo.addCategory('Mains');
    extraCheeseId = await menuRepo.addExtra(name: 'Cheese', priceMinor: 3000);
    extraButterId = await menuRepo.addExtra(name: 'Butter', priceMinor: 1500);
    itemPaneerId = await menuRepo.addItem(
      name: 'Paneer Tikka',
      priceMinor: 25000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [extraCheeseId],
    );
    itemNaanId = await menuRepo.addItem(
      name: 'Garlic Naan',
      priceMinor: 6000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: const [],
    );
  });

  tearDown(() async {
    await dbHelper.close();
    if (tempDir.existsSync()) {
      tempDir.deleteSync(recursive: true);
    }
  });

  test('order numbers increment atomically and are never reused after void', () async {
    final id1 = await billsRepo.createBill();
    final id2 = await billsRepo.createBill();
    await billsRepo.voidBill(billId: id2, reason: 'Cancelled');
    final id3 = await billsRepo.createBill();

    final d1 = await billsRepo.fetchDetail(id1);
    final d2 = await billsRepo.fetchDetail(id2);
    final d3 = await billsRepo.fetchDetail(id3);

    expect(d1!.bill.orderNumber, 1);
    expect(d2!.bill.orderNumber, 2);
    expect(d2.bill.status, BillStatus.voided);
    expect(d3!.bill.orderNumber, 3);
    expect((await settingsRepo.load()).nextOrderNumber, 4);
  });

  test('computes line totals with extras, enforces whitelist, and snapshots prices', () async {
    final billId = await billsRepo.createBill();
    final rootId = (await billsRepo.fetchDetail(billId))!.rootNode.node.id;

    // Disallowed extra throws WhitelistException.
    await expectLater(
      billsRepo.addLine(
        billId: billId,
        nodeId: rootId,
        itemId: itemPaneerId,
        qty: 1,
        extras: [ExtraSelectionInput(extraId: extraButterId, qty: 1)],
      ),
      throwsA(isA<WhitelistException>()),
    );

    // Allowed extra: (250.00 + 2 * 30.00) * 2 = 620.00 => 62000
    await billsRepo.addLine(
      billId: billId,
      nodeId: rootId,
      itemId: itemPaneerId,
      qty: 2,
      extras: [ExtraSelectionInput(extraId: extraCheeseId, qty: 2)],
    );

    // Mutating menu prices afterward must not retroactively alter existing lines.
    await menuRepo.updateItem(
      id: itemPaneerId,
      name: 'Paneer Tikka',
      priceMinor: 35000,
      categoryId: catId,
      isActive: true,
      allowedExtraIds: [extraCheeseId],
    );
    await menuRepo.updateExtra(
      id: extraCheeseId,
      name: 'Cheese',
      priceMinor: 5000,
      isActive: true,
    );

    final detail = await billsRepo.fetchDetail(billId);
    expect(detail!.bill.totalMinor, 62000);
    expect(detail.flatLines.single.lineTotalMinor, 62000);
  });

  test('enforces node depth cap, cycle-safe move, merge, delete, and auto-prune', () async {
    final billId = await billsRepo.createBill();
    final d0 = await billsRepo.fetchDetail(billId);
    final rootId = d0!.rootNode.node.id;

    // Root cannot be deleted.
    await expectLater(
      billsRepo.deleteNode(
        billId: billId,
        nodeId: rootId,
        moveLinesToParent: true,
      ),
      throwsA(isA<RootImmutableException>()),
    );

    // Build depth 2..5
    final n2 = await billsRepo.addChildNode(billId: billId, parentNodeId: rootId);
    final n3 = await billsRepo.addChildNode(billId: billId, parentNodeId: n2);
    final n4 = await billsRepo.addChildNode(billId: billId, parentNodeId: n3);
    final n5 = await billsRepo.addChildNode(billId: billId, parentNodeId: n4);

    // Depth > 5 rejected.
    await expectLater(
      billsRepo.addChildNode(billId: billId, parentNodeId: n5),
      throwsA(isA<TreeDepthException>()),
    );

    // Cycle move rejected (move n2 under descendant n4).
    await expectLater(
      billsRepo.moveNode(billId: billId, nodeId: n2, newParentId: n4),
      throwsA(isA<CycleMoveException>()),
    );

    // Add line to n3, delete line -> n3 is NOT leaf because it has n4.
    // Add line to n5, delete line -> n5 is non-root leaf -> auto-pruned.
    final l5 = await billsRepo.addLine(
      billId: billId,
      nodeId: n5,
      itemId: itemNaanId,
      qty: 1,
    );
    await billsRepo.deleteLine(billId: billId, lineId: l5);
    final afterPrune = await billsRepo.fetchDetail(billId);
    expect(afterPrune!.nodesById.containsKey(n5), isFalse);

    // Merge n3 into parent n2: n4 reparents to n2 and lines move to n2.
    await billsRepo.addLine(
      billId: billId,
      nodeId: n3,
      itemId: itemNaanId,
      qty: 2,
    );
    await billsRepo.mergeNodeIntoParent(billId: billId, nodeId: n3);
    final afterMerge = await billsRepo.fetchDetail(billId);
    expect(afterMerge!.nodesById.containsKey(n3), isFalse);
    expect(afterMerge.nodesById[n4]!.node.parentNodeId, n2);
    expect(afterMerge.nodesById[n2]!.lines.length, 1);

    // Delete subtree on n2 removes n2, n4, and total drops to 0.
    await billsRepo.deleteNode(
      billId: billId,
      nodeId: n2,
      moveLinesToParent: false,
    );
    final afterDeleteSubtree = await billsRepo.fetchDetail(billId);
    expect(afterDeleteSubtree!.flatNodes.length, 1);
    expect(afterDeleteSubtree.bill.totalMinor, 0);
  });

  test('enforces payment sum, partial payment, note requirement, and reopen rules', () async {
    final billId = await billsRepo.createBill();
    final rootId = (await billsRepo.fetchDetail(billId))!.rootNode.node.id;

    // Empty bill cannot be paid.
    await expectLater(
      paymentsRepo.addPayments(
        billId: billId,
        drafts: const [PaymentDraft(method: PaymentMethod.cash, amountMinor: 100)],
      ),
      throwsA(isA<EmptyBillPaymentException>()),
    );

    await billsRepo.addLine(
      billId: billId,
      nodeId: rootId,
      itemId: itemNaanId,
      qty: 2, // 12000
    );

    // Zomato requires a note.
    await expectLater(
      paymentsRepo.addPayments(
        billId: billId,
        drafts: const [
          PaymentDraft(method: PaymentMethod.zomato, amountMinor: 12000),
        ],
      ),
      throwsA(isA<PaymentValidationException>()),
    );

    // Partial payment keeps status open.
    await paymentsRepo.addPayments(
      billId: billId,
      drafts: const [
        PaymentDraft(method: PaymentMethod.cash, amountMinor: 5000),
      ],
    );
    var detail = (await billsRepo.fetchDetail(billId))!;
    expect(detail.bill.status, BillStatus.open);
    expect(detail.paidSoFarMinor, 5000);

    // Completing sum flips status to paid and sets original_paid_minor.
    await paymentsRepo.addPayments(
      billId: billId,
      drafts: const [
        PaymentDraft(
          method: PaymentMethod.zomato,
          amountMinor: 7000,
          note: 'ZOM-123',
        ),
      ],
    );
    detail = (await billsRepo.fetchDetail(billId))!;
    expect(detail.bill.status, BillStatus.paid);
    expect(detail.bill.originalPaidMinor, 12000);

    // Editing a paid bill flags is_reopened, keeps original_paid_minor and payments.
    await billsRepo.addLine(
      billId: billId,
      nodeId: rootId,
      itemId: itemNaanId,
      qty: 1, // total becomes 18000
    );
    detail = (await billsRepo.fetchDetail(billId))!;
    expect(detail.bill.isReopened, isTrue);
    expect(detail.bill.originalPaidMinor, 12000);
    expect(detail.bill.totalMinor, 18000);
    expect(detail.paidSoFarMinor, 12000);
    expect(detail.needsPaymentReconfirm, isTrue);
    expect(detail.bill.status, BillStatus.open);
  });
}
