import 'package:flutter/material.dart';
import '../core/currency.dart';
import '../core/theme.dart';
import '../models/bill.dart';
import 'status_pill.dart';

class DenseOrderTile extends StatelessWidget {
  const DenseOrderTile({
    super.key,
    required this.summary,
    required this.currencySymbol,
    required this.height,
    required this.onTap,
    required this.onLongPress,
  });

  final BillSummary summary;
  final String currencySymbol;
  final double height;
  final VoidCallback onTap;
  final VoidCallback onLongPress;

  @override
  Widget build(BuildContext context) {
    final bill = summary.bill;
    final locationText = bill.tableOrTakeaway == TableOrTakeaway.table
        ? (bill.tableNumber != null && bill.tableNumber!.isNotEmpty
            ? 'Table ${bill.tableNumber}'
            : 'Table')
        : 'Takeaway';
    final itemWord = summary.itemCount == 1 ? '1 item' : '${summary.itemCount} items';
    final paymentLabel = summary.paymentShortLabel(currencySymbol);
    final metaParts = <String>[
      locationText,
      itemWord,
      if (paymentLabel != null) paymentLabel,
    ];

    return Material(
      color: BistroTheme.surface,
      shape: RoundedRectangleBorder(
        side: const BorderSide(color: BistroTheme.border),
        borderRadius: BorderRadius.circular(4),
      ),
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        borderRadius: BorderRadius.circular(4),
        child: Container(
          height: height,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        bill.displayTileOrderNumber,
                        style: BistroTheme.tabular.copyWith(
                          fontSize: 22,
                          fontWeight: FontWeight.w700,
                          color: BistroTheme.ink,
                          height: 1.0,
                        ),
                      ),
                      if (summary.hasUnsentChanges) ...[
                        const SizedBox(width: 6),
                        Container(
                          width: 7,
                          height: 7,
                          decoration: const BoxDecoration(
                            color: BistroTheme.warningAmber,
                            shape: BoxShape.circle,
                          ),
                        ),
                      ],
                    ],
                  ),
                  StatusPill(status: bill.status),
                ],
              ),
              Text(
                metaParts.join(' · '),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 12,
                  color: BistroTheme.inkMuted,
                ),
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        Text(
                          BistroDates.formatRelative(bill.createdAt),
                          style: const TextStyle(
                            fontSize: 11,
                            color: BistroTheme.inkMuted,
                          ),
                        ),
                        if (bill.isReopened) ...[
                          const SizedBox(width: 6),
                          _CornerTag('reopened', BistroTheme.warningAmber),
                        ],
                        if (bill.dayClosedAt != null) ...[
                          const SizedBox(width: 4),
                          _CornerTag('closed', BistroTheme.inkMuted),
                        ],
                      ],
                    ),
                  ),
                  Text(
                    CurrencyFormatter.format(bill.totalMinor, currencySymbol),
                    style: BistroTheme.tabular.copyWith(
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                      color: BistroTheme.ink,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _CornerTag extends StatelessWidget {
  const _CornerTag(this.label, this.color);

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
      decoration: BoxDecoration(
        border: Border.all(color: color),
        borderRadius: BorderRadius.circular(2),
      ),
      child: Text(
        label,
        style: TextStyle(fontSize: 9, color: color, fontWeight: FontWeight.w600),
      ),
    );
  }
}
