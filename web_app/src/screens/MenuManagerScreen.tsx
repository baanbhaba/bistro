import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCurrency,
  formatPlainMinor,
  parseToMinor,
} from '../core/currency';
import { fzfFilterAndRank } from '../core/search';
import { BistroRepository } from '../db/repository';
import { downloadBlob } from '../services/exports';
import type {
  AppSettings,
  DietType,
  Extra,
  MenuCategory,
  MenuItem,
} from '../types';
import {
  AddIcon,
  BackIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DeleteIcon,
  EditIcon,
  MoreIcon,
} from '../components/Icons';

type Tab = 'items' | 'categories' | 'extras';

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export const MenuManagerScreen: React.FC<{
  repo: BistroRepository;
  settings: AppSettings;
  onRefresh: () => void;
  onBack: () => void;
  onShowSnack: (msg: string) => void;
}> = ({ repo, settings, onRefresh, onBack, onShowSnack }) => {
  const [tab, setTab] = useState<Tab>('items');
  const [query, setQuery] = useState('');
  const [collapsedCats, setCollapsedCats] = useState<Set<number>>(new Set());
  const [openItemMenuId, setOpenItemMenuId] = useState<number | null>(null);
  const [, setTick] = useState(0);
  const csvInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (openItemMenuId === null) return;
    const onDocClick = () => setOpenItemMenuId(null);
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [openItemMenuId]);

  const [itemModal, setItemModal] = useState<{ existing?: MenuItem } | null>(
    null
  );
  const [catModal, setCatModal] = useState<{ existing?: MenuCategory } | null>(
    null
  );
  const [extraModal, setExtraModal] = useState<{ existing?: Extra } | null>(
    null
  );

  const categories = repo.listCategories();
  const items = repo.listItems();
  const extras = repo.listExtras();

  const reload = () => {
    setTick((t) => t + 1);
    onRefresh();
  };

  const filteredItems = useMemo(
    () =>
      fzfFilterAndRank(
        query,
        items,
        (i) => i.name,
        (i) => i.recentFrequency,
        (i) => i.shortcode,
        (i) => i.categoryName
      ),
    [query, items]
  );

  const filteredCats = useMemo(
    () => fzfFilterAndRank(query, categories, (c) => c.name),
    [query, categories]
  );

  const filteredExtras = useMemo(
    () => fzfFilterAndRank(query, extras, (e) => e.name),
    [query, extras]
  );

  const exportMenuCsv = () => {
    const lines = ['Category,Item,Price,Shortcode,Diet'];
    for (const it of items) {
      const esc = (s: string) => `"${s.replaceAll('"', '""')}"`;
      lines.push(
        [
          esc(it.categoryName),
          esc(it.name),
          formatPlainMinor(it.priceMinor),
          esc(it.shortcode ?? ''),
          it.dietType,
        ].join(',')
      );
    }
    downloadBlob(
      new TextEncoder().encode(lines.join('\n')),
      'bistro_menu.csv',
      'text/csv'
    );
    onShowSnack('Exported bistro_menu.csv');
  };

  const handleImportCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const rawLines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) return;

    const parsedRows: Array<{
      category: string;
      name: string;
      priceMinor: number;
      shortcode?: string | null;
      dietType?: DietType;
    }> = [];
    for (let i = 0; i < rawLines.length; i++) {
      const cols = parseCsvLine(rawLines[i]);
      if (i === 0 && cols[0]?.toLowerCase() === 'category') continue;
      const category = cols[0] ?? '';
      const name = cols[1] ?? '';
      const priceMinor = parseToMinor(cols[2] ?? '');
      if (!category || !name || priceMinor === null) continue;
      const shortcode = cols[3] || null;
      const rawDiet = (cols[4] ?? '').toLowerCase();
      const dietType: DietType =
        rawDiet === 'veg' || rawDiet === 'non_veg' || rawDiet === 'egg' || rawDiet === 'drink'
          ? rawDiet
          : 'none';
      parsedRows.push({ category, name, priceMinor, shortcode, dietType });
    }
    if (parsedRows.length === 0) {
      onShowSnack('No valid menu rows found in CSV (Expected: Category,Item,Price,Shortcode,Diet).');
      return;
    }
    const res = await repo.bulkImportMenuRows(parsedRows);
    reload();
    onShowSnack(
      `Imported ${res.upsertedItems} items (${res.createdCategories} new categories).`
    );
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="icon-btn" type="button" onClick={onBack}>
          <BackIcon />
        </button>
        <div className="topbar-title">Menu Manager</div>
        {tab === 'items' && (
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={exportMenuCsv}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => csvInputRef.current?.click()}
            >
              Import CSV
            </button>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: 'none' }}
              onChange={(e) => void handleImportCsv(e)}
            />
          </div>
        )}
      </div>

      <div className="chip-bar">
        {(['items', 'categories', 'extras'] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            className={`chip ${tab === t ? 'chip-active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      <div
        style={{
          display: 'flex',
          gap: 8,
          padding: '8px 14px',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--divider)',
        }}
      >
        <input
          className="input"
          style={{ flex: 1 }}
          placeholder="Search by name or shortcode..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          className="btn btn-primary"
          type="button"
          onClick={() => {
            if (tab === 'items') setItemModal({});
            else if (tab === 'categories') setCatModal({});
            else setExtraModal({});
          }}
        >
          <AddIcon size={16} />
          {tab === 'items'
            ? 'Add item'
            : tab === 'categories'
              ? 'Add category'
              : 'Add extra'}
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', background: 'var(--surface)' }}>
        {tab === 'items' &&
          (categories.length === 0 ? (
            <div className="empty-state">
              <div>Create a category before adding items.</div>
              <button
                className="btn btn-primary"
                style={{ marginTop: 10 }}
                onClick={() => setCatModal({})}
              >
                + Add category
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="empty-state">
              <div>No items yet.</div>
              <button
                className="btn btn-primary"
                style={{ marginTop: 10 }}
                onClick={() => setItemModal({})}
              >
                + Add item
              </button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="empty-state">No matches.</div>
          ) : (
            categories.map((cat) => {
              const catItems = filteredItems.filter(
                (i) => i.categoryId === cat.id
              );
              if (catItems.length === 0) return null;
              const collapsed = !query.trim() && collapsedCats.has(cat.id);
              return (
                <div key={cat.id}>
                  <div
                    style={{
                      background: 'var(--bg)',
                      padding: '8px 14px',
                      borderBottom: '1px solid var(--divider)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: 13,
                    }}
                    onClick={() => {
                      const next = new Set(collapsedCats);
                      if (collapsed) next.delete(cat.id);
                      else next.add(cat.id);
                      setCollapsedCats(next);
                    }}
                  >
                    {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
                    <span>
                      {cat.name} ({catItems.length})
                    </span>
                  </div>
                  {!collapsed &&
                    catItems.map((item, idx) => (
                      <div
                        key={item.id}
                        className="tile-row"
                        style={{
                          padding: '9px 14px',
                          borderBottom: '1px solid var(--divider)',
                          opacity: item.isActive ? 1 : 0.6,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {item.dietType !== 'none' && (
                              <span className={`diet-dot diet-${item.dietType}`} />
                            )}
                            <span style={{ fontWeight: 600 }}>{item.name}</span>
                            {item.shortcode && (
                              <span className="shortcode-badge tabular">
                                #{item.shortcode}
                              </span>
                            )}
                            {!item.isActive && (
                              <span className="pill pill-open" style={{ fontSize: 10 }}>
                                Hidden
                              </span>
                            )}
                          </div>
                          <div className="tile-meta tabular">
                            {formatCurrency(
                              item.priceMinor,
                              settings.currencySymbol
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            className={`btn btn-xs ${
                              item.isAvailable ? '' : 'btn-danger'
                            }`}
                            onClick={async () => {
                              await repo.toggleItemAvailability(
                                item.id,
                                !item.isAvailable
                              );
                              reload();
                            }}
                          >
                            {item.isAvailable ? 'In Stock' : 'Sold Out'}
                          </button>

                          <button
                            className="icon-btn"
                            title="Edit item"
                            onClick={() => setItemModal({ existing: item })}
                          >
                            <EditIcon />
                          </button>

                          <div
                            className="dropdown-menu"
                            onMouseDown={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="icon-btn"
                              title="More actions"
                              onClick={() =>
                                setOpenItemMenuId(
                                  openItemMenuId === item.id ? null : item.id
                                )
                              }
                            >
                              <MoreIcon size={15} />
                            </button>
                            {openItemMenuId === item.id && (
                              <div className="dropdown-panel" style={{ minWidth: 155 }}>
                                <button
                                  type="button"
                                  className="dropdown-item"
                                  disabled={idx === 0}
                                  onClick={async () => {
                                    setOpenItemMenuId(null);
                                    await repo.moveItemWithinCategory(item.id, -1);
                                    reload();
                                  }}
                                >
                                  Move Up
                                </button>
                                <button
                                  type="button"
                                  className="dropdown-item"
                                  disabled={idx === catItems.length - 1}
                                  onClick={async () => {
                                    setOpenItemMenuId(null);
                                    await repo.moveItemWithinCategory(item.id, 1);
                                    reload();
                                  }}
                                >
                                  Move Down
                                </button>
                                <button
                                  type="button"
                                  className="dropdown-item"
                                  onClick={async () => {
                                    setOpenItemMenuId(null);
                                    await repo.updateItem({
                                      id: item.id,
                                      name: item.name,
                                      priceMinor: item.priceMinor,
                                      categoryId: item.categoryId,
                                      isActive: !item.isActive,
                                      isAvailable: item.isAvailable,
                                      shortcode: item.shortcode,
                                      dietType: item.dietType,
                                      allowedExtraIds: item.allowedExtraIds,
                                    });
                                    reload();
                                  }}
                                >
                                  {item.isActive ? 'Hide from Menu' : 'Show in Menu'}
                                </button>
                                <button
                                  type="button"
                                  className="dropdown-item"
                                  style={{ color: 'var(--status-void)' }}
                                  onClick={async () => {
                                    setOpenItemMenuId(null);
                                    try {
                                      await repo.deleteItem(item.id);
                                      reload();
                                    } catch (e) {
                                      onShowSnack(
                                        e instanceof Error ? e.message : String(e)
                                      );
                                    }
                                  }}
                                >
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              );
            })
          ))}

        {tab === 'categories' &&
          (categories.length === 0 ? (
            <div className="empty-state">No categories. Tap Add category.</div>
          ) : filteredCats.length === 0 ? (
            <div className="empty-state">No matches.</div>
          ) : (
            filteredCats.map((c, idx) => (
              <div
                key={c.id}
                className="tile-row"
                style={{
                  padding: '9px 14px',
                  borderBottom: '1px solid var(--divider)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{c.name}</div>
                  <div className="tile-meta">{c.itemCount} items</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <label style={{ fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={c.isActive}
                      onChange={async (e) => {
                        await repo.updateCategory(
                          c.id,
                          c.name,
                          e.target.checked
                        );
                        reload();
                      }}
                    />{' '}
                    Active
                  </label>
                  <button
                    className="btn btn-xs"
                    disabled={idx === 0}
                    onClick={async () => {
                      await repo.moveCategory(c.id, -1);
                      reload();
                    }}
                  >
                    Up
                  </button>
                  <button
                    className="btn btn-xs"
                    disabled={idx === filteredCats.length - 1}
                    onClick={async () => {
                      await repo.moveCategory(c.id, 1);
                      reload();
                    }}
                  >
                    Down
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => setCatModal({ existing: c })}
                  >
                    <EditIcon />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={c.itemCount > 0}
                    onClick={async () => {
                      try {
                        await repo.deleteCategory(c.id);
                        reload();
                      } catch (e) {
                        onShowSnack(
                          e instanceof Error ? e.message : String(e)
                        );
                      }
                    }}
                  >
                    <DeleteIcon />
                  </button>
                </div>
              </div>
            ))
          ))}

        {tab === 'extras' &&
          (extras.length === 0 ? (
            <div className="empty-state">No extras. Tap Add extra.</div>
          ) : filteredExtras.length === 0 ? (
            <div className="empty-state">No matches.</div>
          ) : (
            filteredExtras.map((ex) => (
              <div
                key={ex.id}
                className="tile-row"
                style={{
                  padding: '9px 14px',
                  borderBottom: '1px solid var(--divider)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{ex.name}</div>
                  <div className="tile-meta tabular">
                    {formatCurrency(ex.priceMinor, settings.currencySymbol)}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <label style={{ fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={ex.isActive}
                      onChange={async (e) => {
                        await repo.updateExtra({
                          id: ex.id,
                          name: ex.name,
                          priceMinor: ex.priceMinor,
                          isActive: e.target.checked,
                        });
                        reload();
                      }}
                    />{' '}
                    Active
                  </label>
                  <button
                    className="icon-btn"
                    onClick={() => setExtraModal({ existing: ex })}
                  >
                    <EditIcon />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={async () => {
                      try {
                        await repo.deleteExtra(ex.id);
                        reload();
                      } catch (e) {
                        onShowSnack(
                          e instanceof Error ? e.message : String(e)
                        );
                      }
                    }}
                  >
                    <DeleteIcon />
                  </button>
                </div>
              </div>
            ))
          ))}
      </div>

      {catModal && (
        <CategoryFormModal
          existing={catModal.existing}
          repo={repo}
          onSaved={() => {
            setCatModal(null);
            reload();
          }}
          onClose={() => setCatModal(null)}
        />
      )}

      {extraModal && (
        <ExtraFormModal
          existing={extraModal.existing}
          repo={repo}
          onSaved={() => {
            setExtraModal(null);
            reload();
          }}
          onClose={() => setExtraModal(null)}
        />
      )}

      {itemModal && (
        <ItemFormModal
          existing={itemModal.existing}
          categories={categories}
          extras={extras}
          repo={repo}
          onSaved={() => {
            setItemModal(null);
            reload();
          }}
          onClose={() => setItemModal(null)}
        />
      )}
    </div>
  );
};

const CategoryFormModal: React.FC<{
  existing?: MenuCategory;
  repo: BistroRepository;
  onSaved: () => void;
  onClose: () => void;
}> = ({ existing, repo, onSaved, onClose }) => {
  const [name, setName] = useState(existing?.name ?? '');
  const [active, setActive] = useState(existing?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    try {
      if (existing) await repo.updateCategory(existing.id, name, active);
      else await repo.addCategory(name);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>
          {existing ? 'Edit category' : 'Add category'}
        </div>
        <input
          className="input"
          style={{ width: '100%' }}
          placeholder="Category name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        {existing && (
          <label style={{ display: 'block', marginTop: 10 }}>
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />{' '}
            Active
          </label>
        )}
        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12, marginTop: 8 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit}>
            {existing ? 'Apply' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
};

const ExtraFormModal: React.FC<{
  existing?: Extra;
  repo: BistroRepository;
  onSaved: () => void;
  onClose: () => void;
}> = ({ existing, repo, onSaved, onClose }) => {
  const [name, setName] = useState(existing?.name ?? '');
  const [price, setPrice] = useState(
    existing ? formatPlainMinor(existing.priceMinor) : ''
  );
  const [active, setActive] = useState(existing?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const minor = parseToMinor(price);
    if (minor === null) {
      setError('Enter a valid non-negative price.');
      return;
    }
    try {
      if (existing) {
        await repo.updateExtra({
          id: existing.id,
          name,
          priceMinor: minor,
          isActive: active,
        });
      } else {
        await repo.addExtra({ name, priceMinor: minor });
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>
          {existing ? 'Edit extra' : 'Add extra'}
        </div>
        <input
          className="input"
          style={{ width: '100%', marginBottom: 8 }}
          placeholder="Extra name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="input tabular"
          style={{ width: '100%' }}
          placeholder="Price"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        {existing && (
          <label style={{ display: 'block', marginTop: 10 }}>
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />{' '}
            Active
          </label>
        )}
        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12, marginTop: 8 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit}>
            {existing ? 'Apply' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
};

const ItemFormModal: React.FC<{
  existing?: MenuItem;
  categories: MenuCategory[];
  extras: Extra[];
  repo: BistroRepository;
  onSaved: () => void;
  onClose: () => void;
}> = ({ existing, categories, extras, repo, onSaved, onClose }) => {
  const [name, setName] = useState(existing?.name ?? '');
  const [price, setPrice] = useState(
    existing ? formatPlainMinor(existing.priceMinor) : ''
  );
  const [shortcode, setShortcode] = useState(existing?.shortcode ?? '');
  const [dietType, setDietType] = useState<DietType>(
    existing?.dietType ?? 'none'
  );
  const [categoryId, setCategoryId] = useState<number>(
    existing?.categoryId ?? categories[0]?.id ?? 0
  );
  const [active, setActive] = useState(existing?.isActive ?? true);
  const [available, setAvailable] = useState(existing?.isAvailable ?? true);
  const [selectedExtras, setSelectedExtras] = useState<Set<number>>(
    new Set(existing?.allowedExtraIds ?? [])
  );
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (categories.length === 0) {
      setError('Create a category first.');
      return;
    }
    const minor = parseToMinor(price);
    if (minor === null) {
      setError('Enter a valid non-negative price.');
      return;
    }
    try {
      if (existing) {
        await repo.updateItem({
          id: existing.id,
          name,
          priceMinor: minor,
          categoryId,
          isActive: active,
          isAvailable: available,
          shortcode,
          dietType,
          allowedExtraIds: [...selectedExtras],
        });
      } else {
        await repo.addItem({
          name,
          priceMinor: minor,
          categoryId,
          isActive: active,
          isAvailable: available,
          shortcode,
          dietType,
          allowedExtraIds: [...selectedExtras],
        });
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>
          {existing ? 'Edit item' : 'Add item'}
        </div>
        <input
          className="input"
          style={{ width: '100%', marginBottom: 8 }}
          placeholder="Item name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <input
            className="input tabular"
            style={{ flex: 1 }}
            placeholder="Price"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <input
            className="input tabular"
            style={{ width: 130 }}
            placeholder="Shortcode (e.g. 101)"
            value={shortcode}
            onChange={(e) => setShortcode(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <select
            className="select"
            style={{ flex: 1 }}
            value={categoryId}
            onChange={(e) => setCategoryId(Number(e.target.value))}
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            style={{ width: 140 }}
            value={dietType}
            onChange={(e) => setDietType(e.target.value as DietType)}
          >
            <option value="none">Diet: None</option>
            <option value="veg">Veg</option>
            <option value="non_veg">Non-Veg</option>
            <option value="egg">Egg</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: 16, marginBottom: 10 }}>
          <label style={{ fontSize: 13 }}>
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />{' '}
            Active
          </label>
          <label style={{ fontSize: 13 }}>
            <input
              type="checkbox"
              checked={available}
              onChange={(e) => setAvailable(e.target.checked)}
            />{' '}
            In Stock
          </label>
        </div>
        {extras.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
              Allowed extras
            </div>
            {extras.map((ex) => (
              <label key={ex.id} style={{ display: 'block', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={selectedExtras.has(ex.id)}
                  onChange={(e) => {
                    const next = new Set(selectedExtras);
                    if (e.target.checked) next.add(ex.id);
                    else next.delete(ex.id);
                    setSelectedExtras(next);
                  }}
                />{' '}
                {ex.name}
              </label>
            ))}
          </div>
        )}
        {error && (
          <div style={{ color: 'var(--status-void)', fontSize: 12, marginTop: 6 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit}>
            {existing ? 'Apply' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
};
