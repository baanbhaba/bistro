import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:open_filex/open_filex.dart';
import 'package:share_plus/share_plus.dart';
import '../../core/constants.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';

enum ExportScope { all, dateRange, singleOrder }

enum ExportFormat { pdf, xlsx, csv }

class ExportScreen extends ConsumerStatefulWidget {
  const ExportScreen({super.key, this.initialBillId});

  final int? initialBillId;

  @override
  ConsumerState<ExportScreen> createState() => _ExportScreenState();
}

class _ExportScreenState extends ConsumerState<ExportScreen> {
  late ExportScope _scope;
  ExportFormat _format = ExportFormat.xlsx;
  bool _formatInitialized = false;
  late DateTime _fromDate;
  late DateTime _toDate;
  bool _includeVoided = false;
  bool _includeNodeSubtotals = true;
  bool _exporting = false;
  String? _errorText;
  String? _savedPath;
  String? _displayPath;

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _fromDate = DateTime(now.year, now.month, now.day);
    _toDate = DateTime(now.year, now.month, now.day);
    _scope = widget.initialBillId != null
        ? ExportScope.singleOrder
        : ExportScope.dateRange;
  }

  Future<void> _pickDate(bool isFrom) async {
    final picked = await showDatePicker(
      context: context,
      initialDate: isFrom ? _fromDate : _toDate,
      firstDate: DateTime(2020),
      lastDate: DateTime(2100),
    );
    if (picked == null) return;
    setState(() {
      if (isFrom) {
        _fromDate = picked;
      } else {
        _toDate = picked;
      }
      _errorText = null;
    });
  }

  Future<void> _runExport() async {
    if (_scope == ExportScope.dateRange && _fromDate.isAfter(_toDate)) {
      setState(() => _errorText = 'From must be before To.');
      return;
    }

    setState(() {
      _exporting = true;
      _errorText = null;
    });

    try {
      String? startUtc;
      String? endUtc;
      String rangeLabel = 'All orders';
      if (_scope == ExportScope.dateRange) {
        (startUtc, endUtc) =
            BistroDates.localRangeToUtcBounds(_fromDate, _toDate);
        rangeLabel =
            '${BistroDates.formatLocalDate(_fromDate)} to ${BistroDates.formatLocalDate(_toDate)}';
      } else if (_scope == ExportScope.singleOrder) {
        rangeLabel = 'Single order';
      }

      final bills = await ref.read(billsRepositoryProvider).fetchDetailsInScope(
            billId:
                _scope == ExportScope.singleOrder ? widget.initialBillId : null,
            startUtcIso: startUtc,
            endUtcExclusiveIso: endUtc,
            includeVoid: _includeVoided || _scope == ExportScope.singleOrder,
          );

      final settings = await ref.read(settingsProvider.future);
      final stamp = BistroDates.formatCompactStampMillis(DateTime.now());
      late Uint8List bytes;
      late String ext;
      late String mime;

      switch (_format) {
        case ExportFormat.csv:
          bytes = ref.read(exportCsvServiceProvider).generateBytes(
                bills,
                includeNodeSubtotals: _includeNodeSubtotals,
              );
          ext = 'csv';
          mime = 'text/csv';
        case ExportFormat.xlsx:
          bytes = ref.read(exportXlsxServiceProvider).generateBytes(
                bills,
                includeNodeSubtotals: _includeNodeSubtotals,
              );
          ext = 'xlsx';
          mime =
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        case ExportFormat.pdf:
          bytes = await ref.read(exportPdfServiceProvider).generateBytes(
                bills: bills,
                settings: settings,
                rangeLabel: rangeLabel,
                includeNodeSubtotals: _includeNodeSubtotals,
              );
          ext = 'pdf';
          mime = 'application/pdf';
      }

      final fileName = 'bistro_export_$stamp.$ext';
      final path = await ref.read(documentsPathsProvider).writeBytes(
            subfolder: BistroConstants.exportsFolder,
            fileName: fileName,
            bytes: bytes,
            mimeType: mime,
          );
      final disp = ref
          .read(documentsPathsProvider)
          .displayPath(BistroConstants.exportsFolder, fileName);

      if (!mounted) return;
      setState(() {
        _exporting = false;
        _savedPath = path;
        _displayPath = disp;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _exporting = false;
        _errorText = e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final settingsAsync = ref.watch(settingsProvider);
    if (!_formatInitialized && settingsAsync.hasValue) {
      _formatInitialized = true;
      final def = settingsAsync.value!.defaultExportFormat;
      _format = switch (def) {
        'pdf' => ExportFormat.pdf,
        'csv' => ExportFormat.csv,
        _ => ExportFormat.xlsx,
      };
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Export')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text(
            'Scope',
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 6),
          RadioListTile<ExportScope>(
            dense: true,
            title: const Text('All orders'),
            value: ExportScope.all,
            groupValue: _scope,
            onChanged: (v) => setState(() => _scope = v!),
          ),
          RadioListTile<ExportScope>(
            dense: true,
            title: const Text('Date range'),
            value: ExportScope.dateRange,
            groupValue: _scope,
            onChanged: (v) => setState(() => _scope = v!),
          ),
          if (widget.initialBillId != null)
            RadioListTile<ExportScope>(
              dense: true,
              title: const Text('This order only'),
              value: ExportScope.singleOrder,
              groupValue: _scope,
              onChanged: (v) => setState(() => _scope = v!),
            ),
          if (_scope == ExportScope.dateRange) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => _pickDate(true),
                    child: Text('From: ${BistroDates.formatLocalDate(_fromDate)}'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => _pickDate(false),
                    child: Text('To: ${BistroDates.formatLocalDate(_toDate)}'),
                  ),
                ),
              ],
            ),
          ],
          const Divider(height: 24),
          const Text(
            'Format',
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              for (final fmt in ExportFormat.values)
                ChoiceChip(
                  label: Text(fmt.name.toUpperCase()),
                  selected: _format == fmt,
                  onSelected: (_) => setState(() => _format = fmt),
                ),
            ],
          ),
          const Divider(height: 24),
          SwitchListTile(
            dense: true,
            title: const Text('Voided orders'),
            value: _includeVoided,
            onChanged: (v) => setState(() => _includeVoided = v),
          ),
          SwitchListTile(
            dense: true,
            title: const Text('Per-node subtotals'),
            value: _includeNodeSubtotals,
            onChanged: (v) => setState(() => _includeNodeSubtotals = v),
          ),
          if (_errorText != null) ...[
            const SizedBox(height: 8),
            Text(
              _errorText!,
              style: const TextStyle(color: BistroTheme.statusVoid, fontSize: 13),
            ),
          ],
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _exporting ? null : _runExport,
            child: Text(_exporting ? 'Exporting...' : 'Export'),
          ),
          if (_savedPath != null) ...[
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: BistroTheme.surface,
                border: Border.all(color: BistroTheme.border),
                borderRadius: BorderRadius.circular(4),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Saved: ${_displayPath ?? _savedPath}',
                    style: const TextStyle(fontSize: 12),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () => OpenFilex.open(_savedPath!),
                          child: const Text('Open'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () =>
                              Share.shareXFiles([XFile(_savedPath!)]),
                          child: const Text('Share'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}
