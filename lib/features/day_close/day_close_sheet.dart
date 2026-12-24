import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:open_filex/open_filex.dart';
import 'package:share_plus/share_plus.dart';
import '../../core/constants.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';

Future<void> showDayCloseSheet(BuildContext context, WidgetRef ref) async {
  final now = DateTime.now();
  var fromDate = DateTime(now.year, now.month, now.day);
  var toDate = DateTime(now.year, now.month, now.day);
  String? errorText;
  String? savedPath;
  String? displayPath;
  var running = false;

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) {
        Future<void> pickDate(bool isFrom) async {
          final picked = await showDatePicker(
            context: ctx,
            initialDate: isFrom ? fromDate : toDate,
            firstDate: DateTime(2020),
            lastDate: DateTime(2100),
          );
          if (picked == null) return;
          setState(() {
            if (isFrom) {
              fromDate = picked;
            } else {
              toDate = picked;
            }
            errorText = null;
          });
        }

        Future<void> executeDayClose() async {
          if (fromDate.isAfter(toDate)) {
            setState(() => errorText = 'From must be before To.');
            return;
          }
          setState(() {
            running = true;
            errorText = null;
          });
          try {
            final (startUtc, endUtc) =
                BistroDates.localRangeToUtcBounds(fromDate, toDate);
            final billsRepo = ref.read(billsRepositoryProvider);
            final bills = await billsRepo.fetchDetailsInScope(
              startUtcIso: startUtc,
              endUtcExclusiveIso: endUtc,
              includeVoid: true,
            );
            final bytes = ref
                .read(exportXlsxServiceProvider)
                .generateBytes(bills, includeNodeSubtotals: true);
            final stamp = BistroDates.formatDateDashStampMillis(DateTime.now());
            final fileName = 'bistro_close_$stamp.xlsx';
            const mime =
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            final path = await ref.read(documentsPathsProvider).writeBytes(
                  subfolder: BistroConstants.closesFolder,
                  fileName: fileName,
                  bytes: bytes,
                  mimeType: mime,
                );
            await billsRepo.markBillsDayClosed(
              startUtcIso: startUtc,
              endUtcExclusiveIso: endUtc,
              closedAtUtcIso: BistroDates.nowUtcIso(),
            );
            await ref.read(billSummariesProvider.notifier).refresh();
            setState(() {
              running = false;
              savedPath = path;
              displayPath = ref
                  .read(documentsPathsProvider)
                  .displayPath(BistroConstants.closesFolder, fileName);
            });
          } catch (e) {
            setState(() {
              running = false;
              errorText = e.toString();
            });
          }
        }

        return Padding(
          padding: EdgeInsets.only(
            left: 16,
            right: 16,
            top: 16,
            bottom: 16 + MediaQuery.of(ctx).viewInsets.bottom,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                'Day Close (XLSX)',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: running ? null : () => pickDate(true),
                      child: Text('From: ${BistroDates.formatLocalDate(fromDate)}'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: running ? null : () => pickDate(false),
                      child: Text('To: ${BistroDates.formatLocalDate(toDate)}'),
                    ),
                  ),
                ],
              ),
              if (errorText != null) ...[
                const SizedBox(height: 8),
                Text(
                  errorText!,
                  style: const TextStyle(color: BistroTheme.statusVoid, fontSize: 12),
                ),
              ],
              if (savedPath != null) ...[
                const SizedBox(height: 12),
                Text(
                  'Saved: ${displayPath ?? savedPath}',
                  style: const TextStyle(fontSize: 12, color: BistroTheme.ink),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => OpenFilex.open(savedPath!),
                        child: const Text('Open'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => Share.shareXFiles([XFile(savedPath!)]),
                        child: const Text('Share'),
                      ),
                    ),
                  ],
                ),
              ],
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(),
                    child: const Text('Close'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    onPressed: running ? null : executeDayClose,
                    child: Text(running ? 'Writing...' : 'Run Day Close'),
                  ),
                ],
              ),
            ],
          ),
        );
      },
    ),
  );
}

Future<void> runExportNow(BuildContext context, WidgetRef ref) async {
  final bills = await ref.read(billsRepositoryProvider).fetchDetailsInScope(
        includeVoid: true,
      );
  final bytes = ref
      .read(exportXlsxServiceProvider)
      .generateBytes(bills, includeNodeSubtotals: true);
  final stamp = BistroDates.formatCompactStampMillis(DateTime.now());
  final fileName = 'bistro_full_$stamp.xlsx';
  const mime =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  final savedPath = await ref.read(documentsPathsProvider).writeBytes(
        subfolder: BistroConstants.closesFolder,
        fileName: fileName,
        bytes: bytes,
        mimeType: mime,
      );
  final displayPath = ref
      .read(documentsPathsProvider)
      .displayPath(BistroConstants.closesFolder, fileName);

  if (!context.mounted) return;
  await showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('Export Now'),
      content: Text('Saved: $displayPath'),
      actions: [
        TextButton(
          onPressed: () => OpenFilex.open(savedPath),
          child: const Text('Open'),
        ),
        TextButton(
          onPressed: () => Share.shareXFiles([XFile(savedPath)]),
          child: const Text('Share'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: const Text('Done'),
        ),
      ],
    ),
  );
}
