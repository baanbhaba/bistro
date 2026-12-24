import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../db/database_helper.dart';
import '../models/app_settings.dart';
import '../models/bill.dart';
import '../models/bill_tree.dart';
import '../models/category.dart';
import '../models/extra.dart';
import '../models/menu_item.dart';
import '../repositories/bills_repository.dart';
import '../repositories/menu_repository.dart';
import '../repositories/payments_repository.dart';
import '../repositories/settings_repository.dart';
import '../services/backup.dart';
import '../services/documents_paths.dart';
import '../services/export_csv.dart';
import '../services/export_pdf.dart';
import '../services/export_xlsx.dart';
import '../services/integrity.dart';
import '../services/slip_pdf.dart';

final databaseProvider = Provider<BistroDatabase>((ref) {
  return BistroDatabase();
});

final documentsPathsProvider = Provider<DocumentsPathsService>((ref) {
  return DocumentsPathsService();
});

final settingsRepositoryProvider = Provider<SettingsRepository>((ref) {
  return SettingsRepository(ref.watch(databaseProvider));
});

final menuRepositoryProvider = Provider<MenuRepository>((ref) {
  return MenuRepository(ref.watch(databaseProvider));
});

final billsRepositoryProvider = Provider<BillsRepository>((ref) {
  return BillsRepository(ref.watch(databaseProvider));
});

final paymentsRepositoryProvider = Provider<PaymentsRepository>((ref) {
  return PaymentsRepository(ref.watch(databaseProvider));
});

final integrityServiceProvider = Provider<IntegrityService>((ref) {
  return IntegrityService(ref.watch(databaseProvider));
});

final backupServiceProvider = Provider<BackupService>((ref) {
  return BackupService(
    dbHelper: ref.watch(databaseProvider),
    pathsService: ref.watch(documentsPathsProvider),
    settingsRepo: ref.watch(settingsRepositoryProvider),
    integrityService: ref.watch(integrityServiceProvider),
  );
});

final slipPdfServiceProvider = Provider<SlipPdfService>((ref) {
  return SlipPdfService(ref.watch(documentsPathsProvider));
});

final exportCsvServiceProvider = Provider<ExportCsvService>((ref) {
  return const ExportCsvService();
});

final exportXlsxServiceProvider = Provider<ExportXlsxService>((ref) {
  return const ExportXlsxService();
});

final exportPdfServiceProvider = Provider<ExportPdfService>((ref) {
  return const ExportPdfService();
});

final settingsProvider =
    AsyncNotifierProvider<SettingsNotifier, AppSettings>(SettingsNotifier.new);

class SettingsNotifier extends AsyncNotifier<AppSettings> {
  @override
  Future<AppSettings> build() async {
    return ref.watch(settingsRepositoryProvider).load();
  }

  Future<void> refresh() async {
    state = AsyncData(await ref.read(settingsRepositoryProvider).load());
  }
}

final billSummariesProvider =
    AsyncNotifierProvider<BillSummariesNotifier, List<BillSummary>>(
  BillSummariesNotifier.new,
);

class BillSummariesNotifier extends AsyncNotifier<List<BillSummary>> {
  @override
  Future<List<BillSummary>> build() async {
    return ref.watch(billsRepositoryProvider).listSummaries();
  }

  Future<void> refresh() async {
    state = AsyncData(await ref.read(billsRepositoryProvider).listSummaries());
  }
}

final billDetailProvider =
    FutureProvider.family<BillDetail?, int>((ref, billId) async {
  return ref.watch(billsRepositoryProvider).fetchDetail(billId);
});

final categoriesProvider =
    FutureProvider<List<MenuCategory>>((ref) async {
  return ref.watch(menuRepositoryProvider).listCategories();
});

final menuItemsProvider = FutureProvider<List<MenuItem>>((ref) async {
  return ref.watch(menuRepositoryProvider).listItems();
});

final extrasProvider = FutureProvider<List<Extra>>((ref) async {
  return ref.watch(menuRepositoryProvider).listExtras();
});

/// Tracks paid bills whose edit left sum(payments)==totalMinor and still need re-confirm.
class ReconfirmBillsNotifier extends Notifier<Set<int>> {
  @override
  Set<int> build() => const {};

  void markPending(int billId) => state = {...state, billId};
  void clear(int billId) => state = state.where((id) => id != billId).toSet();
}

final reconfirmBillsProvider =
    NotifierProvider<ReconfirmBillsNotifier, Set<int>>(
  ReconfirmBillsNotifier.new,
);

/// Single-level in-memory undo state across Home and Order Detail.
class UndoNotifier extends Notifier<UndoAction?> {
  @override
  UndoAction? build() => null;

  void record(UndoAction action) => state = action;
  void clear() => state = null;

  Future<UndoAction?> performUndo() async {
    final action = state;
    if (action == null) return null;
    state = null;
    await ref.read(billsRepositoryProvider).restoreUndo(action);
    await ref.read(billSummariesProvider.notifier).refresh();
    return action;
  }
}

final undoProvider = NotifierProvider<UndoNotifier, UndoAction?>(
  UndoNotifier.new,
);
