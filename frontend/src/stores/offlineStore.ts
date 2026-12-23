import { create } from 'zustand';
import type { OfflineSyncEntry } from '../types';
import type { TimeWriteOperation } from '../types/timeWrite';
import { LEGACY_KEY, OFFLINE_PREFIX, migrateLegacy, persistNewEntry, patchEntry, readPendingEntries, readEntry, terminalOf, discardEntry, reconcileLegacyEntry } from './offlineJournal';

export interface PendingEntry extends OfflineSyncEntry {
  ownerCompanyId?: string;
  write?: TimeWriteOperation;
  retryAt?: number;
  attempts?: number;
  retryable?: boolean;
  mayHaveCommitted?: boolean;
  syncError?: string;
  syncErrorCode?: string;
  createdAt: string;
}

interface OfflineState {
  pendingEntries: PendingEntry[];
  isOnline: boolean;
  journalError?: string;
  refresh: (legacyChange?: { oldValue: string | null; newValue: string | null }) => boolean;
  addOperation: (entry: Omit<PendingEntry, 'localId' | 'createdAt'>) => PendingEntry;
  updateOperation: (id: string, patch: Partial<Pick<PendingEntry, 'syncError' | 'syncErrorCode' | 'retryAt' | 'attempts' | 'retryable' | 'mayHaveCommitted'>>) => void;
  retryPendingEntries: (localIds?: string[]) => void;
  setOnline: (online: boolean) => void;
}

const journalError = 'Kunde inte läsa eller spara alla lokala tidrader. Rensa inte webbläsarens data. Försök igen.';

export const useOfflineStore = create<OfflineState>()((set, get) => ({
  pendingEntries: [],
  isOnline: navigator.onLine,
  refresh: (legacyChange) => {
    try {
      migrateLegacy(localStorage, legacyChange);
      const pendingEntries = readPendingEntries(localStorage);
      if (get().journalError || JSON.stringify(get().pendingEntries) !== JSON.stringify(pendingEntries)) {
        set({ pendingEntries, journalError: undefined });
      }
      return true;
    } catch {
      // Do not replace the last known journal with an empty list on storage failure.
      set({ journalError });
      return false;
    }
  },
  addOperation: (entry) => {
    if (!get().refresh()) throw new Error(journalError);
    const row = { ...entry, localId: crypto.randomUUID(), createdAt: new Date().toISOString() };
    // Each operation owns an immutable key; another tab never rewrites our row.
    persistNewEntry(localStorage, row);
    // Even if a refresh after this point fails, the new row is already durable.
    if (!get().refresh() && !get().pendingEntries.some(pending => pending.localId === row.localId)) {
      set(state => ({ pendingEntries: [...state.pendingEntries, row] }));
    }
    return row;
  },
  updateOperation: (id, patch) => {
    patchEntry(localStorage, id, patch);
    get().refresh();
  },
  retryPendingEntries: (localIds) => {
    if (!get().refresh()) return;
    try {
      for (const row of get().pendingEntries) {
        if ((!localIds || localIds.includes(row.localId)) && row.retryable !== false && row.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW') {
          patchEntry(localStorage, row.localId, { syncError: undefined, syncErrorCode: undefined, retryAt: undefined });
        }
      }
      get().refresh();
    } catch { set({ journalError }); }
  },
  setOnline: (online) => { get().refresh(); set({ isOnline: online }); },
}));

export function freshPendingEntry(id: string) {
  if (!useOfflineStore.getState().refresh()) throw new Error(journalError);
  // Key enumeration can race other tabs. Read the exact immutable key and
  // terminal marker independently from the projected list before dispatch.
  const entry = readEntry(localStorage, id);
  if (entry && !useOfflineStore.getState().pendingEntries.some(row => row.localId === id)) {
    useOfflineStore.setState(state => ({ pendingEntries: [...state.pendingEntries, entry] }));
  }
  return entry;
}

export function pendingTerminal(id: string) {
  try { return terminalOf(localStorage, id); } catch { return undefined; }
}

// Web Locks avoid unnecessary same-key dispatches across modern tabs; the
// local journal, durable tombstones and server receipts are safe without them.
const localLocks = new Map<string, Promise<unknown>>();
export async function withOperationLock<T>(id: string, task: (serialized: boolean) => Promise<T> | T): Promise<T> {
  if (typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(`${OFFLINE_PREFIX}send:${id}`, () => task(true));
  }
  const previous = localLocks.get(id) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => task(false));
  localLocks.set(id, current);
  try { return await current; } finally { if (localLocks.get(id) === current) localLocks.delete(id); }
}

export async function discardPendingEntry(id: string, owns: (entry: PendingEntry) => boolean) {
  return withOperationLock(id, () => {
    freshPendingEntry(id); // also import/check the current older-client snapshot
    try { discardEntry(localStorage, id, crypto.randomUUID(), owns); }
    finally { useOfflineStore.getState().refresh(); }
  });
}

export async function reconcilePendingLegacyEntry(id: string, evidence: string, confirmed: boolean, owns: (entry: PendingEntry) => boolean) {
  return withOperationLock(id, serialized => {
    freshPendingEntry(id);
    try { reconcileLegacyEntry(localStorage, id, crypto.randomUUID(), evidence, confirmed, owns, serialized); }
    finally { useOfflineStore.getState().refresh(); }
  });
}

if (typeof window !== 'undefined') {
  const refresh = () => useOfflineStore.getState().refresh();
  refresh();
  window.addEventListener('storage', event => {
    if (event.key === LEGACY_KEY) useOfflineStore.getState().refresh({ oldValue: event.oldValue, newValue: event.newValue });
    else if (event.key === null || event.key.startsWith(OFFLINE_PREFIX)) refresh();
  });
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('online', () => useOfflineStore.getState().setOnline(true));
  window.addEventListener('offline', () => useOfflineStore.getState().setOnline(false));
}
