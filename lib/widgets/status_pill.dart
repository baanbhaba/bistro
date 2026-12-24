import 'package:flutter/material.dart';
import '../core/theme.dart';
import '../models/bill.dart';

class StatusPill extends StatelessWidget {
  const StatusPill({super.key, required this.status});

  final BillStatus status;

  Color get _color => switch (status) {
        BillStatus.open => BistroTheme.statusOpen,
        BillStatus.sent => BistroTheme.statusSent,
        BillStatus.paid => BistroTheme.statusPaid,
        BillStatus.voided => BistroTheme.statusVoid,
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: Colors.transparent,
        border: Border.all(color: _color, width: 1.2),
        borderRadius: BorderRadius.circular(3),
      ),
      child: Text(
        status.label,
        style: TextStyle(
          color: _color,
          fontSize: 11,
          fontWeight: FontWeight.w600,
          height: 1.1,
        ),
      ),
    );
  }
}
