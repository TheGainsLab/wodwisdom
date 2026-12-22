import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';
import { reloadForStaleBundle, shouldReloadForStaleBundle } from '../lib/staleBundle';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  /** The page could not be fetched because this copy of the app is out of
   *  date: the app is loading itself again (staleBundle.ts). */
  reloading: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, reloading: false };

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Stage D: silent breakage made visible.
    try {
      import('../lib/appEvents').then(({ track, routePattern }) =>
        track('client_error', { path: routePattern(window.location.pathname), msg: String(error.message ?? error).slice(0, 200) }));
    } catch { /* never compound a crash */ }
    console.error('[ErrorBoundary]', error, info.componentStack);
    // An out-of-date copy that cannot fetch its next page: load the current
    // one, once. A moment first, so the error above is recorded.
    if (shouldReloadForStaleBundle(String(error?.message ?? error))) {
      this.setState({ reloading: true });
      window.setTimeout(reloadForStaleBundle, 400);
    }
  }

  render() {
    if (this.state.hasError) {
      if (this.state.reloading) {
        return (
          <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-muted)' }}>
            Getting the latest version…
          </div>
        );
      }
      if (this.props.fallback) return this.props.fallback;
      return (
        <div style={{ padding: 32, textAlign: 'center', color: 'var(--text)' }}>
          <h2 style={{ marginBottom: 8 }}>Something went wrong</h2>
          <p style={{ marginBottom: 16, color: 'var(--text-muted)' }}>
            An unexpected error occurred in this section.
          </p>
          <button
            onClick={() => this.setState({ hasError: false })}
            style={{
              padding: '8px 20px',
              background: 'var(--accent)',
              color: '#fff',
              border: 'none',
              borderRadius: 8,
              cursor: 'pointer',
              marginRight: 8,
            }}
          >
            Try again
          </button>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '8px 20px',
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              cursor: 'pointer',
            }}
          >
            Reload page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
