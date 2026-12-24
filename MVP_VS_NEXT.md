# Bistro — MVP vs Next

## Shipped in MVP (v1.0.0)

- Offline-first SQLite database (`WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`) on Android and Windows.
- Five flat, forced-light screens: Home Order Grid, Order Detail, Menu Manager, Settings, Export, plus Day Close and Export Now actions.
- Atomic sequential order numbering (never reused on void; counter reset supported with warning).
- Hierarchical order nodes (root `"Order"` hidden until a second node exists, depth cap 5, cycle-safe move, recursive merge into parent, auto-prune of empty non-leaf-excluded non-root leaf nodes, per-node subtotals, unsent-changes indicator).
- Integer minor-unit currency arithmetic, snapshotted item and extra prices, and item-extra whitelist enforcement.
- Split and partial payments across `cash`, `online`, `zomato`, `swiggy`, and `other`, with required notes for aggregator/other methods and reopened paid-order delta tracking.
- Pure-Dart FZF-style fuzzy search (`!`, `^`, `$`, `'`, space-AND, numeric table boost, 7-day frequency tie-break).
- Monochrome 80mm / 58mm customer slip PDF generation and printing with automatic PDF fallback save.
- UTF-8 CSV, multi-sheet XLSX (bold headers, frozen top rows, auto-fit columns), and multi-page PDF exports under `Documents/Bistro/`.
- Single-level in-memory undo (4s snackbar on Android, `Ctrl+Z` on Windows) for line delete, node delete, and void.
- Launch `PRAGMA quick_check` recovery dialog, rolling 7-day silent auto-backup, manual DB backup/restore with `PRAGMA integrity_check`, and end-of-day close nudge.

## Deferred to Next

- Tax rates, service charges, and bill-level or line-level discounts.
- GST-compliant tax invoice formatting.
- Refund workflows and aggregator settlement reconciliation.
- Multi-device local LAN sync.
- Role-based staff accounts, PIN login, and per-user audit logs.
- Visual floor/table layout editor.
- Dedicated ESC/POS thermal printer and kitchen-ticket (KOT) routing.
- Menu item photos and multi-language localization.
