# Bistro (`biller`)

Offline-first local order-logging, billing, and customer slip generation application for small restaurants.

The repository contains two implementations:
1. **Flutter App** (root `lib/`, `test/`, `android/`, `windows/`) — Android & Windows native app using `sqflite` / `sqflite_common_ffi` and `flutter_riverpod`.
2. **Web & Electron Desktop App** (`web_app/`) — React + TypeScript + Vite + Electron application using `sql.js` (SQLite compiled to WebAssembly) with IndexedDB / local disk persistence, ESC/POS thermal printing, and Windows NSIS packaging.

---

## Tech Stack & Dependencies

### Flutter App (`pubspec.yaml`)
- **Framework**: Flutter (Dart SDK `>=3.4.0 <4.0.0`), forced light theme (`BistroTheme.light()`).
- **State Management**: `flutter_riverpod` (`2.6.1`)
- **Persistence**: `sqflite` (`2.4.5+1`, Android) and `sqflite_common_ffi` (`2.4.7`, Windows/desktop & tests) with `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`.
- **PDF, Printing & Exports**: `pdf` (`3.11.3`), `printing` (`5.14.2`), `excel` (`4.0.6`), `archive` (`3.6.1`), `open_filex` (`4.7.0`), `share_plus` (`10.1.4`), `file_picker` (`9.2.1`), `path_provider` (`2.1.5`), `path` (`1.9.1`).
- **Linting & Testing**: `flutter_test`, `flutter_lints` (`5.0.0`).

### Web & Electron App (`web_app/package.json`)
- **UI**: React (`18.3.1`), React DOM (`18.3.1`), TypeScript (`5.6.3`), Vite (`6.0.3`).
- **Database**: `sql.js` (`1.12.0`) with `public/sql-wasm.wasm`, persisted to IndexedDB (`bistro_local_db`) in browser, `/api/local-db` (`web_app/db/bistro.db`) in Vite dev server, or `Documents/Bistro/Database/bistro.db` via Electron IPC.
- **Exports & QR**: `exceljs` (`4.4.0`), `jspdf` (`2.5.2`), `qrcode-generator` (`2.0.4`).
- **Desktop**: Electron (`45.5.0`), `electron-builder` (`26.18.0`, Windows NSIS x64 target), `electron-updater` (`6.8.11`), custom TCP/IP ESC/POS builder (`web_app/electron/escpos.mjs`).
- **Testing**: Vitest (`2.1.8`).

---

## Directory Structure

```text
biller/
├── pubspec.yaml                  # Flutter dependencies & metadata
├── analysis_options.yaml         # Dart analyzer options
├── MVP_VS_NEXT.md                # MVP scope vs. deferred features
├── bistro-menu-2026-12-06.json   # Sample menu JSON data
├── android/                      # Android manifest & Gradle configuration
├── windows/                      # Windows CMake & Win32 runner
├── lib/
│   ├── main.dart                 # Flutter entry point (BistroApp)
│   ├── core/                     # Constants, currency/date helpers, errors, Riverpod providers, FZF search, theme
│   ├── db/                       # BistroDatabase, schema v1, migrations, DAOs (bill, menu, payment, settings)
│   ├── models/                   # Immutable models (Bill, BillDetail, OrderNode, OrderLine, MenuItem, etc.)
│   ├── repositories/             # BillsRepository, MenuRepository, PaymentsRepository, SettingsRepository
│   ├── services/                 # BackupService, DocumentsPathsService, IntegrityService, SlipPdfService, CSV/XLSX/PDF exports
│   ├── widgets/                  # DenseOrderTile, NodeTreeView, StatusPill, QtyStepper
│   └── features/                 # Screens & sheets: home, order_detail, menu_manager, settings, export, day_close
├── test/                         # Flutter unit & repository tests (4 test files)
└── web_app/
    ├── package.json              # Web & Electron scripts and dependencies
    ├── tsconfig.json             # TypeScript config (strict, ES2022)
    ├── vite.config.ts            # Vite config + /api/local-db dev middleware
    ├── index.html                # HTML entry point
    ├── public/sql-wasm.wasm      # SQLite WASM binary
    ├── db/bistro.db              # Local dev SQLite database
    ├── electron/                 # Electron main, preload, storageHelpers, escpos, updater, storageHelpers.test.mjs
    ├── linux launcher/           # Start Bistro.sh
    ├── windows launcher/         # Start Bistro.bat
    └── src/
        ├── main.tsx              # React entry point
        ├── App.tsx               # Root app, routing, DB init, recovery, auto-backup, nudge
        ├── types.ts              # Domain TypeScript types (v2 schema)
        ├── styles.css            # Application styles
        ├── bistro.test.ts        # Vitest suite for core, repository, migrations, and exports
        ├── core/                 # currency, desktopBridge, filenames, orderCode, pricing, qr, search
        ├── db/                   # database.ts, schema.ts (v2), migrations.ts, repository.ts, seedMenu.ts
        ├── services/exports.ts   # PDF, XLSX, CSV export generators
        ├── components/           # AppShell, ErrorBoundary, Icons, Modals, ShiftDrawerModal, SplitBillModal
        └── screens/              # HomeScreen, OrderDetailScreen, StatusBoardScreen, ReportsScreen, MenuManagerScreen, SettingsScreen, ExportScreen
```

---

## Architecture & Key Modules

### Core Domain Model
- **Integer Minor-Unit Arithmetic**: All monetary values (`price_minor`, `total_minor`, `amount_minor`, etc.) are stored as integers (e.g. paise/cents) to avoid floating-point rounding errors.
- **Hierarchical Order Nodes (`order_nodes`)**: Orders start with a root `"Order"` node (hidden in UI until a second node exists), supporting nested sub-nodes up to depth 5 (`BistroConstants.maxTreeDepth`), cycle-safe moves, recursive merge into parent, and auto-pruning of empty non-root leaf nodes.
- **Snapshotted Pricing & Extra Whitelists**: `order_lines` and `order_line_extras` snapshot unit prices at insertion time; `item_extras` enforces which extras are allowed per menu item (`WhitelistException`).
- **Atomic Sequential Order Numbers**: `settings.next_order_number` increments transactionally, never reusing numbers on `void`.
- **Split & Partial Payments**: `bill_payments` supports `cash`, `online`, `zomato`, `swiggy`, and `other` (with required notes for `zomato`, `swiggy`, and `other`). `status = 'paid'` tracks `SUM(bill_payments.amount_minor) == bills.total_minor`; editing a paid bill flags `is_reopened = 1`.
- **FZF-Style Fuzzy Search**: Pure Dart (`lib/core/search.dart`) and TypeScript (`web_app/src/core/search.ts`) search supporting space-AND, `!exclusion`, `^prefix`, `suffix$`, `'exact`, numeric table-number boosting, and 7-day item frequency tie-breaking.

### Web & Electron Enhancements (`web_app/`)
The `web_app` extends the v1 schema to **schema v2** (`web_app/src/db/schema.ts`, `migrations.ts`), adding:
- **Menu Shortcodes & 86 Availability**: Fast counter entry (`2*101`), `diet_type` badges, and `is_available` toggles.
- **Discounts, Extra Charges & Channels**: Order channels (`dine_in`, `takeaway`, `zomato`, `swiggy`, `delivery`), bill/line discounts, extra charges, and `floor_tables`.
- **Delta KOT Batches & Status Board**: `kot_batches` / `kot_batch_items` tracking incremental kitchen sends/cancellations and a live `StatusBoardScreen`.
- **Shifts, Cash Drawer & Refunds**: `shifts`, `cash_movements`, `bill_refunds`, and `audit_logs`.
- **UPI QR & ESC/POS Printing**: `upi://pay` QR generation (`qrcode-generator`) and direct LAN/USB ESC/POS thermal printing (`web_app/electron/escpos.mjs`).

---

## Setup, Build, Run, and Test

### 1. Flutter App (Android & Windows)

**Prerequisites**: Flutter SDK (Dart `>=3.4.0`), Android SDK (API 24+ min, API 34+ target) for Android, Visual Studio 2022 (C++ Desktop workload) for Windows.

```bash
# Populate platform runner files and fetch dependencies
flutter create --platforms=android,windows .
flutter pub get

# Run unit & repository tests
flutter test

# Run in debug mode
flutter run -d windows
flutter run -d android

# Build release artifacts
flutter build apk --release
flutter build windows --release
```

### 2. Web & Electron Desktop App (`web_app/`)

**Prerequisites**: Node.js and npm.

```bash
cd web_app
npm install

# Run Vitest unit & storage tests
npm test

# Start Vite dev server (http://127.0.0.1:4173)
npm run dev

# Type-check and build production bundle (dist/)
npm run build

# Preview production build
npm run preview

# Run Electron in dev mode (with Vite dev server running)
npm run electron:dev

# Package unpacked Electron app or Windows NSIS installer
npm run pack:dir
npm run dist:win
```

---

## Data Locations & Recovery

### Flutter App
- **SQLite Database**:
  - Android: `/data/data/com.bistro.app/databases/bistro.db`
  - Windows: `%APPDATA%\Bistro\bistro.db`
- **User Documents (`Documents/Bistro/`)**:
  - `exports/` — ad-hoc CSV, XLSX, PDF exports and slip fallback PDFs.
  - `closes/` — Day Close and Export Now XLSX snapshots.
  - `backups/` — rolling 7-day automatic backups (`bistro_auto_*.db`) and manual backups (`bistro_manual_*.db`).
- **Integrity & Recovery**: Runs `PRAGMA quick_check` on launch; if it fails, offers repair (`PRAGMA integrity_check`, `VACUUM`, `REINDEX`), restore from `.db` backup, or full XLSX export.

### Electron Desktop App
- **Default Database**: `Documents/Bistro/Database/bistro.db` (with `.bak` atomic safety copy and `Backups/` subfolder).
- **Default Exports**: `Documents/Bistro/Exports/` (configurable via Settings).
- **Config**: Electron `userData/config.json`.
