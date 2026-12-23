import type { PendingEntry } from './offlineStore';
import type { TimeWriteAck } from '../types/timeWrite';

export const LEGACY_KEY = 'tidapp-offline';
export const OFFLINE_PREFIX = 'tidapp-offline:v4:';
const key = (part: string, id: string) => `${OFFLINE_PREFIX}${part}:${encodeURIComponent(id)}`;
const rowPrefix = `${OFFLINE_PREFIX}row:`;
const activePrefix = (id: string) => `${key('active', id)}:`;
const discardPrefix = (id: string) => `${key('discard', id)}:`;
const legacyReview = 'Den här äldre offline-raden måste kontrolleras manuellt. En äldre flik kan ha ändrat eller avslutat försöket. Uppgifterna finns kvar.';
type Meta = Pick<PendingEntry, 'retryAt' | 'attempts' | 'retryable' | 'mayHaveCommitted' | 'syncError' | 'syncErrorCode'>;
type Record = { entry: PendingEntry; source: 'new' | 'legacy' };
export type Terminal = 'acked' | 'discarded' | 'reconciled';

function parse<T>(storage: Storage, name: string): T | undefined {
  const raw = storage.getItem(name);
  return raw === null ? undefined : JSON.parse(raw) as T;
}
function names(storage: Storage) {
  // localStorage has no atomic key enumeration. A deletion can shift the
  // next index, so require two matching scans rather than silently dropping
  // a key. Continuous mutation is a visible read failure, not an empty queue.
  let previous: string[] | undefined;
  for (let pass = 0; pass < 4; pass++) {
    const length = storage.length, result: string[] = [];
    for (let i = 0; i < length; i++) {
      const name = storage.key(i);
      if (name) result.push(name);
    }
    const membership = new Set(result), unique = [...membership];
    if (unique.length === length && storage.length === length) {
      if (previous && previous.length === unique.length && previous.every(name => membership.has(name))) return unique;
      previous = unique;
    } else previous = undefined;
  }
  throw new Error('Lokala sparningar ändrades under kontrollen. Försök igen.');
}
function split(entry: PendingEntry) {
  const { retryAt, attempts, retryable, mayHaveCommitted, syncError, syncErrorCode, ...immutable } = entry;
  return { immutable, meta: { retryAt, attempts, retryable, mayHaveCommitted, syncError, syncErrorCode } };
}
function compact<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }
export function terminalOf(storage: Storage, id: string): Terminal | undefined {
  const value = storage.getItem(key('terminal', id));
  if (value === 'acked' || value === 'discarded' || value === 'reconciled') return value;
  if (value && JSON.parse(value).status === 'acked') return 'acked';
}
export function receiptOf(storage: Storage, id: string): TimeWriteAck | undefined {
  const value = storage.getItem(key('terminal', id));
  if (!value || value === 'acked' || value === 'discarded' || value === 'reconciled') return;
  const terminal = JSON.parse(value);
  if (terminal.status === 'acked' && terminal.ack?.requestKey === id) return terminal.ack;
}
function activeNames(storage: Storage, id: string) { return names(storage).filter(name => name.startsWith(activePrefix(id))); }
function discardNames(storage: Storage, id: string) { return names(storage).filter(name => name.startsWith(discardPrefix(id))); }
function recordOf(storage: Storage, id: string) { return parse<Record>(storage, key('row', id)); }

export function readEntry(storage: Storage, id: string): PendingEntry | undefined {
  if (terminalOf(storage, id)) return;
  const record = recordOf(storage, id);
  if (!record) return;
  const { immutable, meta: initial } = split(record.entry);
  const meta = parse<Meta>(storage, key('meta', id)) || initial;
  const row = { ...immutable, ...compact(meta) };
  if (storage.getItem(key('uncertain', id)) || activeNames(storage, id).length) row.mayHaveCommitted = true;
  if (storage.getItem(key('quarantine', id))) {
    row.syncError = row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW' && row.syncError ? row.syncError : legacyReview;
    row.syncErrorCode = 'LEGACY_SYNC_REQUIRES_REVIEW';
    row.retryable = false;
  } else if (discardNames(storage, id).length) {
    row.syncError = 'Ett avslut av sparandet avbröts. Uppgifterna finns kvar. Kontrollera samma försök eller avsluta det efter kontroll mot servern.';
    row.syncErrorCode = 'DISCARD_REQUIRES_REVIEW';
  }
  // A concurrent terminal write after the first read must also win.
  return terminalOf(storage, id) ? undefined : row;
}

export function readPendingEntries(storage: Storage): PendingEntry[] {
  return names(storage).filter(name => name.startsWith(rowPrefix))
    .map(name => readEntry(storage, decodeURIComponent(name.slice(rowPrefix.length))))
    .filter((entry): entry is PendingEntry => Boolean(entry))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function writeRow(storage: Storage, entry: PendingEntry, source: Record['source']) {
  if (terminalOf(storage, entry.localId)) return false;
  const existing = recordOf(storage, entry.localId);
  if (existing) {
    // Never replace an immutable operation, even if a stale legacy tab writes a different payload.
    if (JSON.stringify(split(existing.entry).immutable) !== JSON.stringify(split(entry).immutable)
      || (source === 'legacy' && existing.source === 'legacy' && JSON.stringify(existing.entry) !== JSON.stringify(entry))) {
      storage.setItem(key('quarantine', entry.localId), '1');
    }
    return false;
  }
  storage.setItem(key('row', entry.localId), JSON.stringify({ entry, source }));
  if (!recordOf(storage, entry.localId)) throw new Error('Kunde inte verifiera det lokala sparandet.');
  return true;
}

function parseLegacy(raw: string | null): PendingEntry[] {
  if (raw === null) return [];
  const data = JSON.parse(raw);
  if (!Array.isArray(data?.state?.pendingEntries)) throw new Error('Kunde inte läsa äldre sparade tidrader.');
  return data.state.pendingEntries.map((entry: PendingEntry) => {
    if (!entry || typeof entry.localId !== 'string' || typeof entry.ownerUserId !== 'string' || typeof entry.createdAt !== 'string') {
      throw new Error('En äldre sparad tidrad kunde inte identifieras.');
    }
    return data.version < 2 ? { ...entry, syncError: 'Den här offline-raden skapades före den säkra synkningen. Den sparas här men måste kontrolleras manuellt för att undvika dubbletter.', syncErrorCode: 'LEGACY_SYNC_REQUIRES_REVIEW' } : entry;
  });
}
function importRows(storage: Storage, rows: PendingEntry[]) {
  for (const row of rows) {
    if (terminalOf(storage, row.localId)) continue;
    if (writeRow(storage, row, 'legacy')) {
      if (row.mayHaveCommitted) storage.setItem(key('uncertain', row.localId), '1');
      if (row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW') storage.setItem(key('quarantine', row.localId), '1');
    }
  }
}

// Old client snapshots are never overwritten or erased. Observe both sides of
// a storage event: a stale old client can overwrite the only copy of a row.
export function migrateLegacy(storage: Storage, change?: { oldValue: string | null; newValue: string | null }) {
  if (change) {
    const oldRows = parseLegacy(change.oldValue), newRows = parseLegacy(change.newValue);
    importRows(storage, oldRows); importRows(storage, newRows);
    const next = new Set(newRows.map(row => row.localId));
    for (const row of oldRows) if (!next.has(row.localId) && !terminalOf(storage, row.localId)) storage.setItem(key('quarantine', row.localId), '1');
  }
  // Re-read the current snapshot before every dispatch; removals by old clients
  // are ambiguous (a receipt, discard, or destructive stale overwrite).
  const current = parseLegacy(storage.getItem(LEGACY_KEY));
  importRows(storage, current);
  const ids = new Set(current.map(row => row.localId));
  for (const name of names(storage).filter(name => name.startsWith(rowPrefix))) {
    const record = parse<Record>(storage, name);
    if (record?.source === 'legacy' && !ids.has(record.entry.localId) && !terminalOf(storage, record.entry.localId)) {
      storage.setItem(key('quarantine', record.entry.localId), '1');
    }
  }
}

export function persistNewEntry(storage: Storage, entry: PendingEntry) {
  if (!writeRow(storage, entry, 'new')) throw new Error('Sparnyckeln finns redan. Inget nytt försök har sparats.');
}

export function patchEntry(storage: Storage, id: string, patch: Partial<Meta>, definitive = false) {
  const record = recordOf(storage, id);
  if (!record || terminalOf(storage, id)) return;
  const current = parse<Meta>(storage, key('meta', id)) || split(record.entry).meta;
  if (patch.mayHaveCommitted) storage.setItem(key('uncertain', id), '1');
  const next = { ...current, ...patch };
  // Ordinary stale failures may not clear another tab's unknown outcome.
  if (!definitive && (current.mayHaveCommitted || storage.getItem(key('uncertain', id)))) next.mayHaveCommitted = true;
  storage.setItem(key('meta', id), JSON.stringify(next));
  if (definitive) storage.removeItem(key('uncertain', id));
}

// An active attempt survives a crash or network ambiguity. Distinct attempts
// get distinct keys; a stale failure cannot clear another tab's active marker.
export function beginAttempt(storage: Storage, id: string, attempt: string, serialized = false) {
  if (!readEntry(storage, id)) throw Object.assign(new Error('Det sparade försöket finns inte längre.'), { code: 'LOCAL_ATTEMPT_CLOSED' });
  // Only an exclusive browser lock proves that no cooperating tab is still
  // executing an abandoned discard. Without it, refuse to transmit.
  if (serialized) for (const name of discardNames(storage, id)) storage.removeItem(name);
  if (discardNames(storage, id).length) throw Object.assign(new Error('Det sparade försöket håller på att avslutas.'), { code: 'LOCAL_ATTEMPT_CLOSED' });
  storage.setItem(activePrefix(id) + attempt, '1');
  if (terminalOf(storage, id) || discardNames(storage, id).length) {
    storage.removeItem(activePrefix(id) + attempt);
    throw Object.assign(new Error('Det sparade försöket är redan avslutat.'), { code: 'LOCAL_ATTEMPT_CLOSED' });
  }
}
export function finishAttempt(storage: Storage, id: string, attempt: string, patch: Partial<Meta>, definitive: boolean, serialized: boolean) {
  const own = activePrefix(id) + attempt;
  if (terminalOf(storage, id)) { storage.removeItem(own); return; }
  const otherActive = activeNames(storage, id).filter(name => name !== own);
  // A no-lock snapshot of active markers cannot prove a second tab didn't
  // complete an uncertain write between our read and marker removal.
  const canResolve = definitive && serialized;
  patchEntry(storage, id, patch, canResolve);
  storage.removeItem(own);
  if (canResolve && serialized) for (const name of otherActive) storage.removeItem(name);
}

export function finishEntry(storage: Storage, id: string, status: Terminal, ack?: TimeWriteAck) {
  if (terminalOf(storage, id)) return;
  // Durable, one-way tombstone FIRST. If this write fails the row remains.
  // Keep only the validated receipt fields, not time-row/customer data.
  const receipt = ack && { requestKey: ack.requestKey, outcome: ack.outcome, operation: ack.operation, resultIds: ack.resultIds, resourceExists: ack.resourceExists, replayed: ack.replayed, totalHours: ack.totalHours };
  storage.setItem(key('terminal', id), status === 'acked' && receipt ? JSON.stringify({ status, ack: receipt }) : status);
  // Never garbage-collect tombstones while an old client can reintroduce a row.
  // Cleanup is optional once the terminal marker is durable.
  try {
    for (const name of [key('row', id), key('meta', id), key('uncertain', id), key('quarantine', id), ...activeNames(storage, id), ...discardNames(storage, id)]) storage.removeItem(name);
  } catch { /* the terminal marker still hides the payload */ }
}

export function discardEntry(storage: Storage, id: string, attempt: string, owns: (entry: PendingEntry) => boolean) {
  // Fence against a concurrent transport even on browsers lacking Web Locks.
  // Either its active marker precedes our check (we refuse) or it observes
  // this intent/terminal marker before posting (it refuses).
  const intent = discardPrefix(id) + attempt;
  storage.setItem(intent, '1');
  try {
    const row = readEntry(storage, id);
    if (!row || !owns(row) || row.retryable !== false || row.mayHaveCommitted || row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW') {
      throw new Error('Försöket kan inte avslutas säkert. Kontrollera sparandet igen.');
    }
    finishEntry(storage, id, 'discarded');
  } finally { storage.removeItem(intent); }
}

// Manual reconciliation never sends or claims a server receipt. The operator
// must first close all old clients and verify that this exact operation has
// already been accounted for on the server. Keep the original payload and
// evidence before closing the live queue row; archive failures leave it pending.
export function reconcileLegacyEntry(storage: Storage, id: string, attempt: string, evidence: string, oldClientsClosedAndVerified: boolean, owns: (entry: PendingEntry) => boolean, serialized: boolean) {
  const reason = evidence.trim();
  if (!oldClientsClosedAndVerified || reason.length < 8) throw new Error('Bekräfta kontrollen och ange ett underlag.');
  const intent = discardPrefix(id) + attempt;
  storage.setItem(intent, '1');
  try {
    const row = readEntry(storage, id), record = recordOf(storage, id);
    if (!row || !record || !owns(row) || row.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW' || (!serialized && activeNames(storage, id).length)) {
      throw new Error('Raden kan inte avstämmas säkert just nu.');
    }
    storage.setItem(`${key('review', id)}:${attempt}`, JSON.stringify({ record, reviewedEntry: row, evidence: reason, reviewedAt: new Date().toISOString() }));
    finishEntry(storage, id, 'reconciled');
  } finally { storage.removeItem(intent); }
}
