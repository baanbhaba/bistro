import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/currency.dart';
import '../../core/providers.dart';
import '../../core/search.dart';
import '../../core/theme.dart';
import '../../models/category.dart';
import '../../models/extra.dart';
import '../../models/menu_item.dart';

class MenuManagerScreen extends ConsumerStatefulWidget {
  const MenuManagerScreen({super.key});

  @override
  ConsumerState<MenuManagerScreen> createState() => _MenuManagerScreenState();
}

class _MenuManagerScreenState extends ConsumerState<MenuManagerScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabController;
  final _searchController = TextEditingController();
  String _query = '';
  final Set<int> _collapsedCategoryIds = {};

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
    _tabController.addListener(() {
      if (!_tabController.indexIsChanging) setState(() {});
    });
  }

  @override
  void dispose() {
    _tabController.dispose();
    _searchController.dispose();
    super.dispose();
  }

  void _refreshMenu() {
    ref.invalidate(categoriesProvider);
    ref.invalidate(menuItemsProvider);
    ref.invalidate(extrasProvider);
  }

  void _showError(Object e) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(e.toString())),
    );
  }

  Future<void> _showCategoryForm({MenuCategory? existing}) async {
    final nameCtrl = TextEditingController(text: existing?.name ?? '');
    var active = existing?.isActive ?? true;
    String? error;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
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
              Text(
                existing == null ? 'Add category' : 'Edit category',
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: nameCtrl,
                autofocus: true,
                decoration: const InputDecoration(labelText: 'Category name'),
              ),
              if (existing != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Active'),
                  value: active,
                  onChanged: (v) => setSheetState(() => active = v),
                ),
              if (error != null) ...[
                const SizedBox(height: 6),
                Text(
                  error!,
                  style: const TextStyle(color: BistroTheme.statusVoid, fontSize: 12),
                ),
              ],
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(),
                    child: const Text('Cancel'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    onPressed: () async {
                      try {
                        final repo = ref.read(menuRepositoryProvider);
                        if (existing == null) {
                          await repo.addCategory(nameCtrl.text);
                        } else {
                          await repo.updateCategory(
                            id: existing.id,
                            name: nameCtrl.text,
                            isActive: active,
                          );
                        }
                        _refreshMenu();
                        if (ctx.mounted) Navigator.of(ctx).pop();
                      } catch (e) {
                        setSheetState(() => error = e.toString());
                      }
                    },
                    child: Text(existing == null ? 'Add' : 'Apply'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showExtraForm({Extra? existing}) async {
    final nameCtrl = TextEditingController(text: existing?.name ?? '');
    final priceCtrl = TextEditingController(
      text: existing != null
          ? CurrencyFormatter.formatPlain(existing.priceMinor)
          : '',
    );
    var active = existing?.isActive ?? true;
    String? error;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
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
              Text(
                existing == null ? 'Add extra' : 'Edit extra',
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: nameCtrl,
                autofocus: true,
                decoration: const InputDecoration(labelText: 'Extra name'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: priceCtrl,
                keyboardType:
                    const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(labelText: 'Price'),
              ),
              if (existing != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Active'),
                  value: active,
                  onChanged: (v) => setSheetState(() => active = v),
                ),
              if (error != null) ...[
                const SizedBox(height: 6),
                Text(
                  error!,
                  style: const TextStyle(color: BistroTheme.statusVoid, fontSize: 12),
                ),
              ],
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(),
                    child: const Text('Cancel'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    onPressed: () async {
                      final priceMinor =
                          CurrencyFormatter.parseToMinor(priceCtrl.text);
                      if (priceMinor == null) {
                        setSheetState(
                          () => error = 'Enter a valid non-negative price.',
                        );
                        return;
                      }
                      try {
                        final repo = ref.read(menuRepositoryProvider);
                        if (existing == null) {
                          await repo.addExtra(
                            name: nameCtrl.text,
                            priceMinor: priceMinor,
                          );
                        } else {
                          await repo.updateExtra(
                            id: existing.id,
                            name: nameCtrl.text,
                            priceMinor: priceMinor,
                            isActive: active,
                          );
                        }
                        _refreshMenu();
                        if (ctx.mounted) Navigator.of(ctx).pop();
                      } catch (e) {
                        setSheetState(() => error = e.toString());
                      }
                    },
                    child: Text(existing == null ? 'Add' : 'Apply'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showItemForm({
    MenuItem? existing,
    required List<MenuCategory> categories,
    required List<Extra> extras,
  }) async {
    if (categories.isEmpty) {
      _showError('Create a category first.');
      return;
    }

    final nameCtrl = TextEditingController(text: existing?.name ?? '');
    final priceCtrl = TextEditingController(
      text: existing != null
          ? CurrencyFormatter.formatPlain(existing.priceMinor)
          : '',
    );
    var selectedCatId = existing?.categoryId ?? categories.first.id;
    var active = existing?.isActive ?? true;
    final selectedExtras = Set<int>.from(existing?.allowedExtraIds ?? const []);
    String? error;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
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
                Text(
                  existing == null ? 'Add item' : 'Edit item',
                  style:
                      const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameCtrl,
                  autofocus: true,
                  decoration: const InputDecoration(labelText: 'Item name'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: priceCtrl,
                  keyboardType:
                      const TextInputType.numberWithOptions(decimal: true),
                  decoration: const InputDecoration(labelText: 'Price'),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<int>(
                  value: selectedCatId,
                  decoration: const InputDecoration(labelText: 'Category'),
                  items: [
                    for (final c in categories)
                      DropdownMenuItem(value: c.id, child: Text(c.name)),
                  ],
                  onChanged: (v) {
                    if (v != null) setSheetState(() => selectedCatId = v);
                  },
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Active'),
                  value: active,
                  onChanged: (v) => setSheetState(() => active = v),
                ),
                if (extras.isNotEmpty) ...[
                  const Text(
                    'Allowed extras',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                  for (final ex in extras)
                    CheckboxListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text(ex.name),
                      value: selectedExtras.contains(ex.id),
                      onChanged: (checked) {
                        setSheetState(() {
                          if (checked == true) {
                            selectedExtras.add(ex.id);
                          } else {
                            selectedExtras.remove(ex.id);
                          }
                        });
                      },
                    ),
                ],
                if (error != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    error!,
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
                      onPressed: () => Navigator.of(ctx).pop(),
                      child: const Text('Cancel'),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: () async {
                        final priceMinor =
                            CurrencyFormatter.parseToMinor(priceCtrl.text);
                        if (priceMinor == null) {
                          setSheetState(
                            () => error = 'Enter a valid non-negative price.',
                          );
                          return;
                        }
                        try {
                          final repo = ref.read(menuRepositoryProvider);
                          if (existing == null) {
                            await repo.addItem(
                              name: nameCtrl.text,
                              priceMinor: priceMinor,
                              categoryId: selectedCatId,
                              isActive: active,
                              allowedExtraIds: selectedExtras.toList(),
                            );
                          } else {
                            await repo.updateItem(
                              id: existing.id,
                              name: nameCtrl.text,
                              priceMinor: priceMinor,
                              categoryId: selectedCatId,
                              isActive: active,
                              allowedExtraIds: selectedExtras.toList(),
                            );
                          }
                          _refreshMenu();
                          if (ctx.mounted) Navigator.of(ctx).pop();
                        } catch (e) {
                          setSheetState(() => error = e.toString());
                        }
                      },
                      child: Text(existing == null ? 'Add' : 'Apply'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final settingsAsync = ref.watch(settingsProvider);
    final categoriesAsync = ref.watch(categoriesProvider);
    final itemsAsync = ref.watch(menuItemsProvider);
    final extrasAsync = ref.watch(extrasProvider);
    final sym = settingsAsync.valueOrNull?.currencySymbol ?? '₹';

    return Scaffold(
      appBar: AppBar(
        title: const Text('Menu Manager'),
        bottom: TabBar(
          controller: _tabController,
          tabs: const [
            Tab(text: 'Items'),
            Tab(text: 'Categories'),
            Tab(text: 'Extras'),
          ],
        ),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _searchController,
                    decoration: const InputDecoration(
                      hintText: 'Search...',
                      prefixIcon: Icon(Icons.search, size: 18),
                    ),
                    onChanged: (v) => setState(() => _query = v),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton.icon(
                  onPressed: () {
                    final idx = _tabController.index;
                    if (idx == 0) {
                      _showItemForm(
                        categories: categoriesAsync.valueOrNull ?? const [],
                        extras: extrasAsync.valueOrNull ?? const [],
                      );
                    } else if (idx == 1) {
                      _showCategoryForm();
                    } else {
                      _showExtraForm();
                    }
                  },
                  icon: const Icon(Icons.add, size: 18),
                  label: Text(
                    switch (_tabController.index) {
                      0 => 'Add item',
                      1 => 'Add category',
                      _ => 'Add extra',
                    },
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: TabBarView(
              controller: _tabController,
              children: [
                _buildItemsTab(
                  categoriesAsync,
                  itemsAsync,
                  extrasAsync,
                  sym,
                ),
                _buildCategoriesTab(categoriesAsync),
                _buildExtrasTab(extrasAsync, sym),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildItemsTab(
    AsyncValue<List<MenuCategory>> categoriesAsync,
    AsyncValue<List<MenuItem>> itemsAsync,
    AsyncValue<List<Extra>> extrasAsync,
    String sym,
  ) {
    if (itemsAsync.isLoading || categoriesAsync.isLoading) {
      return const Center(child: CircularProgressIndicator());
    }
    final categories = categoriesAsync.valueOrNull ?? const [];
    final allItems = itemsAsync.valueOrNull ?? const [];
    final extras = extrasAsync.valueOrNull ?? const [];

    if (allItems.isEmpty) {
      return const Center(child: Text('No items. Tap Add item.'));
    }

    final filtered = FzfSearch.filterAndRank(
      query: _query,
      items: allItems,
      labelOf: (item) => item.name,
      frequencyOf: (item) => item.recentFrequency,
    );

    if (filtered.isEmpty) {
      return const Center(child: Text('No matches.'));
    }

    return ListView(
      children: [
        for (final cat in categories) ...[
          () {
            final catItems =
                filtered.where((i) => i.categoryId == cat.id).toList();
            if (catItems.isEmpty) return const SizedBox.shrink();
            final collapsed =
                _query.trim().isEmpty && _collapsedCategoryIds.contains(cat.id);
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                InkWell(
                  onTap: () => setState(() {
                    if (collapsed) {
                      _collapsedCategoryIds.remove(cat.id);
                    } else {
                      _collapsedCategoryIds.add(cat.id);
                    }
                  }),
                  child: Container(
                    color: BistroTheme.bg,
                    padding:
                        const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    child: Row(
                      children: [
                        Icon(
                          collapsed ? Icons.chevron_right : Icons.expand_more,
                          size: 18,
                        ),
                        const SizedBox(width: 6),
                        Text(
                          '${cat.name} (${catItems.length})',
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 13,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const Divider(height: 1),
                if (!collapsed)
                  for (var idx = 0; idx < catItems.length; idx++) ...[
                    ListTile(
                      dense: true,
                      title: Text(catItems[idx].name),
                      subtitle: Text(
                        CurrencyFormatter.format(catItems[idx].priceMinor, sym),
                        style: BistroTheme.tabular,
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Switch(
                            value: catItems[idx].isActive,
                            onChanged: (v) async {
                              await ref.read(menuRepositoryProvider).updateItem(
                                    id: catItems[idx].id,
                                    name: catItems[idx].name,
                                    priceMinor: catItems[idx].priceMinor,
                                    categoryId: catItems[idx].categoryId,
                                    isActive: v,
                                    allowedExtraIds:
                                        catItems[idx].allowedExtraIds,
                                  );
                              _refreshMenu();
                            },
                          ),
                          IconButton(
                            icon: const Icon(Icons.arrow_upward, size: 18),
                            onPressed: idx == 0
                                ? null
                                : () async {
                                    await ref
                                        .read(menuRepositoryProvider)
                                        .moveItemWithinCategory(
                                          catItems[idx].id,
                                          -1,
                                        );
                                    _refreshMenu();
                                  },
                          ),
                          IconButton(
                            icon: const Icon(Icons.arrow_downward, size: 18),
                            onPressed: idx == catItems.length - 1
                                ? null
                                : () async {
                                    await ref
                                        .read(menuRepositoryProvider)
                                        .moveItemWithinCategory(
                                          catItems[idx].id,
                                          1,
                                        );
                                    _refreshMenu();
                                  },
                          ),
                          IconButton(
                            icon: const Icon(Icons.edit, size: 18),
                            onPressed: () => _showItemForm(
                              existing: catItems[idx],
                              categories: categories,
                              extras: extras,
                            ),
                          ),
                          IconButton(
                            icon: const Icon(Icons.delete, size: 18),
                            onPressed: () async {
                              try {
                                await ref
                                    .read(menuRepositoryProvider)
                                    .deleteItem(catItems[idx].id);
                                _refreshMenu();
                              } catch (e) {
                                _showError(e);
                              }
                            },
                          ),
                        ],
                      ),
                    ),
                    const Divider(height: 1),
                  ],
              ],
            );
          }(),
        ],
      ],
    );
  }

  Widget _buildCategoriesTab(AsyncValue<List<MenuCategory>> categoriesAsync) {
    if (categoriesAsync.isLoading) {
      return const Center(child: CircularProgressIndicator());
    }
    final all = categoriesAsync.valueOrNull ?? const [];
    if (all.isEmpty) {
      return const Center(child: Text('No categories. Tap Add category.'));
    }
    final filtered = FzfSearch.filterAndRank(
      query: _query,
      items: all,
      labelOf: (c) => c.name,
    );
    if (filtered.isEmpty) {
      return const Center(child: Text('No matches.'));
    }

    return ListView.separated(
      itemCount: filtered.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (context, idx) {
        final c = filtered[idx];
        return ListTile(
          dense: true,
          title: Text(c.name),
          subtitle: Text('${c.itemCount} items'),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Switch(
                value: c.isActive,
                onChanged: (v) async {
                  await ref.read(menuRepositoryProvider).updateCategory(
                        id: c.id,
                        name: c.name,
                        isActive: v,
                      );
                  _refreshMenu();
                },
              ),
              IconButton(
                icon: const Icon(Icons.arrow_upward, size: 18),
                onPressed: idx == 0
                    ? null
                    : () async {
                        await ref
                            .read(menuRepositoryProvider)
                            .moveCategory(c.id, -1);
                        _refreshMenu();
                      },
              ),
              IconButton(
                icon: const Icon(Icons.arrow_downward, size: 18),
                onPressed: idx == filtered.length - 1
                    ? null
                    : () async {
                        await ref
                            .read(menuRepositoryProvider)
                            .moveCategory(c.id, 1);
                        _refreshMenu();
                      },
              ),
              IconButton(
                icon: const Icon(Icons.edit, size: 18),
                onPressed: () => _showCategoryForm(existing: c),
              ),
              IconButton(
                icon: const Icon(Icons.delete, size: 18),
                onPressed: c.itemCount > 0
                    ? null
                    : () async {
                        try {
                          await ref
                              .read(menuRepositoryProvider)
                              .deleteCategory(c.id);
                          _refreshMenu();
                        } catch (e) {
                          _showError(e);
                        }
                      },
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildExtrasTab(AsyncValue<List<Extra>> extrasAsync, String sym) {
    if (extrasAsync.isLoading) {
      return const Center(child: CircularProgressIndicator());
    }
    final all = extrasAsync.valueOrNull ?? const [];
    if (all.isEmpty) {
      return const Center(child: Text('No extras. Tap Add extra.'));
    }
    final filtered = FzfSearch.filterAndRank(
      query: _query,
      items: all,
      labelOf: (e) => e.name,
    );
    if (filtered.isEmpty) {
      return const Center(child: Text('No matches.'));
    }

    return ListView.separated(
      itemCount: filtered.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (context, idx) {
        final ex = filtered[idx];
        return ListTile(
          dense: true,
          title: Text(ex.name),
          subtitle: Text(
            CurrencyFormatter.format(ex.priceMinor, sym),
            style: BistroTheme.tabular,
          ),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Switch(
                value: ex.isActive,
                onChanged: (v) async {
                  await ref.read(menuRepositoryProvider).updateExtra(
                        id: ex.id,
                        name: ex.name,
                        priceMinor: ex.priceMinor,
                        isActive: v,
                      );
                  _refreshMenu();
                },
              ),
              IconButton(
                icon: const Icon(Icons.edit, size: 18),
                onPressed: () => _showExtraForm(existing: ex),
              ),
              IconButton(
                icon: const Icon(Icons.delete, size: 18),
                onPressed: () async {
                  try {
                    await ref.read(menuRepositoryProvider).deleteExtra(ex.id);
                    _refreshMenu();
                  } catch (e) {
                    _showError(e);
                  }
                },
              ),
            ],
          ),
        );
      },
    );
  }
}
