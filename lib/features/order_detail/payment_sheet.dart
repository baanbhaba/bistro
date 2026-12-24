import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';
import '../../models/bill.dart';
import '../../models/bill_payment.dart';
import '../../models/bill_tree.dart';
import '../../repositories/payments_repository.dart';

class _DraftRow {
  _DraftRow({
    required this.method,
    required String initialAmountText,
  })  : amountCtrl = TextEditingController(text: initialAmountText),
        noteCtrl = TextEditingController();

  PaymentMethod method;
  final TextEditingController amountCtrl;
  final TextEditingController noteCtrl;

  void dispose() {
    amountCtrl.dispose();
    noteCtrl.dispose();
  }
}

Future<bool> showPaymentSheet(
  BuildContext context,
  WidgetRef ref, {
  required BillDetail initialDetail,
  required String currencySymbol,
}) async {
  var changed = false;
  var detail = initialDetail;
  final remaining = (detail.bill.totalMinor - detail.paidSoFarMinor).clamp(
    0,
    detail.bill.totalMinor,
  );
  final drafts = <_DraftRow>[
    if (remaining > 0)
      _DraftRow(
        method: PaymentMethod.cash,
        initialAmountText: CurrencyFormatter.formatPlain(remaining),
      ),
  ];
  String? errorText;
  var busy = false;

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) {
        var draftSumMinor = 0;
        var allAmountsValid = true;
        var allRequiredNotesValid = true;
        for (final row in drafts) {
          final parsed = CurrencyFormatter.parseToMinor(row.amountCtrl.text);
          if (parsed == null || parsed <= 0) {
            allAmountsValid = false;
          } else {
            draftSumMinor += parsed;
          }
          if (row.method.requiresNote && row.noteCtrl.text.trim().isEmpty) {
            allRequiredNotesValid = false;
          }
        }

        final combinedMinor = detail.paidSoFarMinor + draftSumMinor;
        final totalMinor = detail.bill.totalMinor;
        final canConfirmFull = drafts.isNotEmpty &&
            allAmountsValid &&
            allRequiredNotesValid &&
            combinedMinor == totalMinor &&
            !busy;
        final canRecordPartial = drafts.isNotEmpty &&
            allAmountsValid &&
            allRequiredNotesValid &&
            combinedMinor > detail.paidSoFarMinor &&
            combinedMinor < totalMinor &&
            !busy;
        final needsReconfirmSameTotal =
            (detail.needsPaymentReconfirm ||
                ref.read(reconfirmBillsProvider).contains(detail.bill.id)) &&
            detail.paidSoFarMinor == totalMinor &&
            detail.payments.isNotEmpty;

        Future<void> reloadDetail() async {
          final updated =
              await ref.read(billsRepositoryProvider).fetchDetail(detail.bill.id);
          if (updated != null) {
            detail = updated;
          }
          ref.invalidate(billDetailProvider(detail.bill.id));
          await ref.read(billSummariesProvider.notifier).refresh();
        }

        Future<void> submitDrafts() async {
          setState(() {
            busy = true;
            errorText = null;
          });
          try {
            final payload = <PaymentDraft>[
              for (final d in drafts)
                PaymentDraft(
                  method: d.method,
                  amountMinor:
                      CurrencyFormatter.parseToMinor(d.amountCtrl.text) ?? 0,
                  note: d.noteCtrl.text.trim(),
                ),
            ];
            await ref.read(paymentsRepositoryProvider).addPayments(
                  billId: detail.bill.id,
                  drafts: payload,
                );
            ref.read(reconfirmBillsProvider.notifier).clear(detail.bill.id);
            changed = true;
            await reloadDetail();
            if (ctx.mounted) Navigator.of(ctx).pop();
          } catch (e) {
            setState(() {
              busy = false;
              errorText = e.toString();
            });
          }
        }

        Future<void> removeExistingPayment(BillPayment payment) async {
          if (detail.bill.status == BillStatus.paid) {
            final confirm = await showDialog<bool>(
              context: ctx,
              builder: (dCtx) => AlertDialog(
                title: const Text('Remove payment'),
                content: const Text(
                  'Removing this payment will reopen the paid order.',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(dCtx).pop(false),
                    child: const Text('Cancel'),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.of(dCtx).pop(true),
                    child: const Text('Remove'),
                  ),
                ],
              ),
            );
            if (confirm != true) return;
          }
          await ref.read(paymentsRepositoryProvider).deletePayment(
                billId: detail.bill.id,
                paymentId: payment.id,
              );
          changed = true;
          await reloadDetail();
          final newRemaining =
              (detail.bill.totalMinor - detail.paidSoFarMinor).clamp(
            0,
            detail.bill.totalMinor,
          );
          setState(() {
            if (drafts.isEmpty && newRemaining > 0) {
              drafts.add(_DraftRow(
                method: PaymentMethod.cash,
                initialAmountText: CurrencyFormatter.formatPlain(newRemaining),
              ));
            }
          });
        }

        return Padding(
          padding: EdgeInsets.only(
            left: 16,
            right: 16,
            top: 16,
            bottom: 16 + MediaQuery.of(ctx).viewInsets.bottom,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Payment — Order #${detail.bill.orderNumber}',
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      CurrencyFormatter.format(totalMinor, currencySymbol),
                      style: BistroTheme.tabular.copyWith(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ),
                if (detail.paidSoFarMinor > 0) ...[
                  const SizedBox(height: 6),
                  Text(
                    'Paid so far: ${CurrencyFormatter.format(detail.paidSoFarMinor, currencySymbol)}   Remaining: ${CurrencyFormatter.format(totalMinor - detail.paidSoFarMinor, currencySymbol)}',
                    style: BistroTheme.tabular.copyWith(
                      fontSize: 12,
                      color: BistroTheme.inkMuted,
                    ),
                  ),
                ],
                if (detail.payments.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  const Text(
                    'Recorded payments',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                  ),
                  for (final p in detail.payments)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text(
                        '${p.method.label} — ${CurrencyFormatter.format(p.amountMinor, currencySymbol)}',
                        style: BistroTheme.tabular,
                      ),
                      subtitle: p.note != null && p.note!.isNotEmpty
                          ? Text(p.note!)
                          : null,
                      trailing: IconButton(
                        icon: const Icon(Icons.delete, size: 18),
                        onPressed:
                            busy ? null : () => removeExistingPayment(p),
                      ),
                    ),
                ],
                const Divider(height: 16),
                for (var i = 0; i < drafts.length; i++) ...[
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Method ${i + 1}',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      if (drafts.length > 1)
                        TextButton(
                          onPressed: () {
                            setState(() {
                              final removed = drafts.removeAt(i);
                              removed.dispose();
                            });
                          },
                          child: const Text('Remove'),
                        ),
                    ],
                  ),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      for (final method in PaymentMethod.values)
                        ChoiceChip(
                          label: Text(method.label),
                          selected: drafts[i].method == method,
                          onSelected: (_) {
                            setState(() => drafts[i].method = method);
                          },
                        ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        flex: 2,
                        child: TextField(
                          controller: drafts[i].amountCtrl,
                          keyboardType: const TextInputType.numberWithOptions(
                            decimal: true,
                          ),
                          decoration: const InputDecoration(labelText: 'Amount'),
                          onChanged: (_) => setState(() => errorText = null),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        flex: 3,
                        child: TextField(
                          controller: drafts[i].noteCtrl,
                          decoration: InputDecoration(
                            labelText: drafts[i].method.requiresNote
                                ? 'Note (required)'
                                : 'Note (optional)',
                          ),
                          onChanged: (_) => setState(() => errorText = null),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                ],
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: busy
                        ? null
                        : () {
                            final left =
                                (totalMinor - combinedMinor).clamp(0, totalMinor);
                            setState(() {
                              drafts.add(_DraftRow(
                                method: PaymentMethod.online,
                                initialAmountText: left > 0
                                    ? CurrencyFormatter.formatPlain(left)
                                    : '',
                              ));
                            });
                          },
                    icon: const Icon(Icons.add, size: 18),
                    label: const Text('Add another method'),
                  ),
                ),
                if (errorText != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    errorText!,
                    style: const TextStyle(
                      color: BistroTheme.statusVoid,
                      fontSize: 12,
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      onPressed: busy ? null : () => Navigator.of(ctx).pop(),
                      child: const Text('Cancel'),
                    ),
                    if (needsReconfirmSameTotal) ...[
                      const SizedBox(width: 8),
                      FilledButton(
                        onPressed: busy
                            ? null
                            : () {
                                ref
                                    .read(reconfirmBillsProvider.notifier)
                                    .clear(detail.bill.id);
                                changed = true;
                                Navigator.of(ctx).pop();
                              },
                        child: const Text('Confirm no change'),
                      ),
                    ],
                    if (canRecordPartial) ...[
                      const SizedBox(width: 8),
                      OutlinedButton(
                        onPressed: submitDrafts,
                        child: const Text('Add Partial'),
                      ),
                    ],
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: canConfirmFull ? submitDrafts : null,
                      child: const Text('Confirm'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    ),
  );

  for (final d in drafts) {
    d.dispose();
  }
  return changed;
}
