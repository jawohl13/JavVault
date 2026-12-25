import { Component, type ReactNode } from 'react';

/**
 * Instead of an empty page when something breaks. Mostly that is after an update: the page is new
 * at once, but the JavVault that is running stays the old one until it is started again.
 */
export class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <main role="alert" className="mx-auto grid max-w-160 gap-4 p-6">
        <h1 className="m-0 font-display text-lg font-bold">This page can’t be shown</h1>
        <p className="m-0">
          Was JavVault just updated? Then close it completely, open it again and reload this page.
        </p>
        <p className="m-0 font-mono text-sm break-words text-text-muted">{error.message}</p>
        <div>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    );
  }
}
