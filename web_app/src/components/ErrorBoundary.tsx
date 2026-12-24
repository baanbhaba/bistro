import React from 'react';
import { getDesktopApi } from '../core/desktopBridge';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    const api = getDesktopApi();
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--bg)',
        }}
      >
        <div className="modal-card" style={{ maxWidth: 460 }}>
          <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>
            Something went wrong
          </div>
          <div
            style={{
              fontSize: 13,
              color: 'var(--ink-muted)',
              marginBottom: 12,
              wordBreak: 'break-word',
            }}
          >
            {this.state.error.message}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            {api && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const cfg = await api.getStorageConfig();
                  await api.openFolder(cfg.dbDir);
                }}
              >
                Open Database Folder
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
