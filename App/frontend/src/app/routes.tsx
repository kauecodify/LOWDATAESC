export type Tab = 'repasse' | 'admin';

export function readTabFromHash(): Tab {
  return window.location.hash === '#admin' ? 'admin' : 'repasse';
}

export function writeTabToHash(tab: Tab): void {
  window.location.hash = tab === 'admin' ? '#admin' : '#repasse';
}
