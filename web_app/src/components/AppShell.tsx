import React from 'react';
import type { PersistStatus } from '../db/database';
import {
  AddIcon,
  CashDrawerIcon,
  ExportIcon,
  MenuBookIcon,
  OrdersIcon,
  ReportsIcon,
  SettingsIcon,
  TablesIcon,
} from './Icons';

export type NavSection =
  | 'home'
  | 'board'
  | 'reports'
  | 'menu_manager'
  | 'export'
  | 'settings';

export const AppShell: React.FC<{
  activeSection: NavSection;
  compact?: boolean;
  restaurantName: string;
  inProgressCount: number;
  shiftOpen: boolean;
  persistStatus: PersistStatus;
  onSelectSection: (section: NavSection) => void;
  onNewOrder: () => void;
  onOpenShiftModal: () => void;
  children: React.ReactNode;
}> = ({
  activeSection,
  compact = false,
  restaurantName,
  inProgressCount,
  shiftOpen,
  persistStatus,
  onSelectSection,
  onNewOrder,
  onOpenShiftModal,
  children,
}) => {
  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      id: 'home',
      label: 'Orders',
      icon: <OrdersIcon size={18} />,
      badge: inProgressCount > 0 ? inProgressCount : undefined,
    },
    {
      id: 'board',
      label: 'Status Board',
      icon: <TablesIcon size={18} />,
    },
    {
      id: 'reports',
      label: 'Reports',
      icon: <ReportsIcon size={18} />,
    },
    {
      id: 'menu_manager',
      label: 'Menu',
      icon: <MenuBookIcon size={18} />,
    },
    {
      id: 'export',
      label: 'Export',
      icon: <ExportIcon size={18} />,
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <SettingsIcon size={18} />,
    },
  ];

  return (
    <div className="workspace-shell">
      <aside className={`app-rail ${compact ? 'app-rail-compact' : ''}`}>
        <div className="rail-brand" title={restaurantName || 'Bistro POS'}>
          <div className="rail-logo">B</div>
          {!compact && (
            <div className="rail-brand-text">
              <div className="rail-brand-name">
                {restaurantName.trim() || 'Bistro POS'}
              </div>
              <div className="rail-brand-sub">
                <span
                  className={`save-dot ${
                    persistStatus.saving || persistStatus.dirty
                      ? 'save-dot-busy'
                      : 'save-dot-ok'
                  }`}
                />
                {persistStatus.saving
                  ? 'Saving...'
                  : persistStatus.dirty
                    ? 'Syncing'
                    : 'Ready'}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-primary rail-new-btn"
          onClick={onNewOrder}
          title="New Order (F2)"
        >
          <AddIcon size={18} />
          {!compact && (
            <>
              <span>New Order</span>
              <kbd className="kbd kbd-light">F2</kbd>
            </>
          )}
        </button>

        <nav className="rail-nav" aria-label="Main navigation">
          {navItems.map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`rail-item ${active ? 'rail-item-active' : ''}`}
                onClick={() => onSelectSection(item.id)}
                title={item.label}
              >
                <span className="rail-item-icon">{item.icon}</span>
                {!compact && (
                  <span className="rail-item-label">{item.label}</span>
                )}
                {item.badge !== undefined && (
                  <span className="rail-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="rail-footer">
          <button
            type="button"
            className={`rail-shift-btn ${shiftOpen ? 'rail-shift-open' : ''}`}
            onClick={onOpenShiftModal}
            title="Cash Register / Shift Drawer"
          >
            <CashDrawerIcon size={16} />
            {!compact && (
              <span>{shiftOpen ? 'Cash Drawer Open' : 'Open Drawer'}</span>
            )}
          </button>
        </div>
      </aside>

      <main className="workspace-main">{children}</main>
    </div>
  );
};
