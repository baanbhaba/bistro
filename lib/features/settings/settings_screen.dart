import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';
import '../day_close/day_close_sheet.dart';

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  final _restaurantController = TextEditingController();
  final _currencyController = TextEditingController();
  final _restaurantFocus = FocusNode();
  final _currencyFocus = FocusNode();
  bool _controllersLoaded = false;

  @override
  void initState() {
    super.initState();
    _restaurantFocus.addListener(() {
      if (!_restaurantFocus.hasFocus) _saveRestaurantName();
    });
    _currencyFocus.addListener(() {
      if (!_currencyFocus.hasFocus) _saveCurrencySymbol();
    });
  }

  @override
  void dispose() {
    _restaurantController.dispose();
    _currencyController.dispose();
    _restaurantFocus.dispose();
    _currencyFocus.dispose();
    super.dispose();
  }

  Future<void> _saveRestaurantName() async {
    await ref
        .read(settingsRepositoryProvider)
        .setRestaurantName(_restaurantController.text);
    await ref.read(settingsProvider.notifier).refresh();
  }

  Future<void> _saveCurrencySymbol() async {
    try {
      await ref
          .read(settingsRepositoryProvider)
          .setCurrencySymbol(_currencyController.text);
      await ref.read(settingsProvider.notifier).refresh();
    } catch (e) {
      if (!mounted) return;
      _showMessage(e.toString());
    }
  }

  void _showMessage(String msg) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(msg)),
    );
  }

  Future<void> _confirmResetCounter() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Reset order counter'),
        content: const Text(
          'Sets next order number back to 1. Existing orders keep their numbers, which may repeat across days.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Reset'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await ref.read(settingsRepositoryProvider).resetOrderCounter();
    await ref.read(settingsProvider.notifier).refresh();
    if (mounted) _showMessage('Order counter reset to 1.');
  }

  Future<void> _pickNudgeTime(String currentHhMm) async {
    final parts = currentHhMm.split(':');
    final initial = TimeOfDay(
      hour: int.tryParse(parts.firstOrNull ?? '23') ?? 23,
      minute: int.tryParse(parts.elementAtOrNull(1) ?? '0') ?? 0,
    );
    final picked = await showTimePicker(
      context: context,
      initialTime: initial,
    );
    if (picked == null) return;
    final hh = picked.hour.toString().padLeft(2, '0');
    final mm = picked.minute.toString().padLeft(2, '0');
    await ref.read(settingsRepositoryProvider).setAutoCloseNudgeTime('$hh:$mm');
    await ref.read(settingsProvider.notifier).refresh();
  }

  Future<void> _backupDb() async {
    try {
      final path = await ref.read(backupServiceProvider).createManualBackup();
      if (!mounted) return;
      _showMessage('Backup saved.');
      await Share.shareXFiles([XFile(path)]);
    } catch (e) {
      if (!mounted) return;
      _showMessage(e.toString());
    }
  }

  Future<void> _restoreDb() async {
    final picked = await FilePicker.platform.pickFiles(type: FileType.any);
    final path = picked?.files.single.path;
    if (path == null) return;

    final valid =
        await ref.read(integrityServiceProvider).validateExternalDbFile(path);
    if (!mounted) return;
    if (!valid) {
      _showMessage('Selected file failed integrity check.');
      return;
    }

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Restore database'),
        content: const Text(
          'Replace current database with the selected backup. This overwrites current data.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Restore'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    try {
      await ref.read(backupServiceProvider).restoreFromFile(path);
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          title: const Text('Restart to apply'),
          content: const Text(
            'Database restored. Bistro will exit now so you can reopen it cleanly.',
          ),
          actions: [
            FilledButton(
              onPressed: () => exit(0),
              child: const Text('Exit'),
            ),
          ],
        ),
      );
    } catch (e) {
      if (!mounted) return;
      _showMessage(e.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final settingsAsync = ref.watch(settingsProvider);

    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: settingsAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text(e.toString())),
        data: (settings) {
          if (!_controllersLoaded) {
            _restaurantController.text = settings.restaurantName;
            _currencyController.text = settings.currencySymbol;
            _controllersLoaded = true;
          }

          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              TextField(
                controller: _restaurantController,
                focusNode: _restaurantFocus,
                decoration: const InputDecoration(labelText: 'Restaurant name'),
                onSubmitted: (_) => _saveRestaurantName(),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _currencyController,
                focusNode: _currencyFocus,
                maxLength: 3,
                decoration: const InputDecoration(
                  labelText: 'Currency symbol (1-3 chars)',
                  counterText: '',
                ),
                onSubmitted: (_) => _saveCurrencySymbol(),
              ),
              const SizedBox(height: 8),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Table number field enabled'),
                value: settings.tableNumberEnabled,
                onChanged: (v) async {
                  await ref
                      .read(settingsRepositoryProvider)
                      .setTableNumberEnabled(v);
                  await ref.read(settingsProvider.notifier).refresh();
                },
              ),
              const Divider(height: 20),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Next order number',
                        style: TextStyle(fontSize: 13, color: BistroTheme.inkMuted),
                      ),
                      Text(
                        '${settings.nextOrderNumber}',
                        style: BistroTheme.tabular.copyWith(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                  OutlinedButton(
                    onPressed: _confirmResetCounter,
                    child: const Text('Reset order counter'),
                  ),
                ],
              ),
              const Divider(height: 20),
              const Text(
                'Slip paper width',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                children: [
                  for (final width in const [58, 80])
                    ChoiceChip(
                      label: Text('${width}mm'),
                      selected: settings.slipPaperWidthMm == width,
                      onSelected: (_) async {
                        await ref
                            .read(settingsRepositoryProvider)
                            .setSlipPaperWidthMm(width);
                        await ref.read(settingsProvider.notifier).refresh();
                      },
                    ),
                ],
              ),
              const SizedBox(height: 12),
              const Text(
                'Default export format',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                children: [
                  for (final fmt in const ['pdf', 'xlsx', 'csv'])
                    ChoiceChip(
                      label: Text(fmt.toUpperCase()),
                      selected: settings.defaultExportFormat == fmt,
                      onSelected: (_) async {
                        await ref
                            .read(settingsRepositoryProvider)
                            .setDefaultExportFormat(fmt);
                        await ref.read(settingsProvider.notifier).refresh();
                      },
                    ),
                ],
              ),
              const Divider(height: 20),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Auto-close nudge'),
                value: settings.autoCloseNudgeEnabled,
                onChanged: (v) async {
                  await ref
                      .read(settingsRepositoryProvider)
                      .setAutoCloseNudgeEnabled(v);
                  await ref.read(settingsProvider.notifier).refresh();
                },
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Auto-close nudge time'),
                trailing: Text(
                  settings.autoCloseNudgeTime,
                  style: BistroTheme.tabular.copyWith(fontWeight: FontWeight.w600),
                ),
                onTap: () => _pickNudgeTime(settings.autoCloseNudgeTime),
              ),
              const Divider(height: 20),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () => showDayCloseSheet(context, ref),
                      child: const Text('Day Close'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _backupDb,
                      child: const Text('Backup DB'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _restoreDb,
                      child: const Text('Restore DB'),
                    ),
                  ),
                ],
              ),
              const Divider(height: 20),
              ListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                title: const Text('Last auto-backup'),
                trailing: Text(
                  settings.lastAutoBackupAt.isEmpty
                      ? 'Never'
                      : BistroDates.formatLocalDateTime(
                          settings.lastAutoBackupAt,
                        ),
                  style: const TextStyle(fontSize: 12, color: BistroTheme.inkMuted),
                ),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                title: const Text('App version'),
                trailing: Text(
                  settings.appVersion,
                  style: const TextStyle(fontSize: 12, color: BistroTheme.inkMuted),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
