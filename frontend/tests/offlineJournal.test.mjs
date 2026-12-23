import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

let vite, journal;
before(async () => {
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  journal = await vite.ssrLoadModule('/src/stores/offlineJournal.ts');
});
after(async () => { await vite?.close(); });

function storage() {
  const values = new Map();
  return {
    get length() { return values.size; }, key: i => [...values.keys()][i] ?? null,
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}
const row = (localId, ownerUserId = 'u1', projectId = 'p1', hours = 1) => ({
  localId, ownerUserId, ownerCompanyId: 'company', projectId, hours, activityId: 'a1', date: '2026-10-05', billable: true,
  createdAt: '2026-10-05T07:00:00Z', write: { operation: 'CREATE', payload: { userId: ownerUserId, projectId, hours, activityId: 'a1', date: '2026-10-05', billable: true } },
});
const legacy = (pendingEntries, version = 3) => JSON.stringify({ version, state: { pendingEntries } });

test('independent immutable rows survive stale-tab retry and removal of another row', () => {
  const db = storage(), a = row('a'), b = row('b', 'u2', 'p2', 2);
  journal.persistNewEntry(db, a); journal.persistNewEntry(db, b);
  journal.patchEntry(db, a.localId, { retryable: true, attempts: 1, syncErrorCode: 'NETWORK' });
  assert.deepEqual(journal.readEntry(db, 'b'), b);
  assert.equal(journal.readPendingEntries(db).length, 2);
  journal.finishEntry(db, 'a', 'acked');
  journal.patchEntry(db, 'a', { retryable: true, mayHaveCommitted: true });
  assert.equal(journal.terminalOf(db, 'a'), 'acked');
  assert.deepEqual(journal.readPendingEntries(db), [b]);
  assert.throws(() => journal.beginAttempt(db, 'a', 'late'));
});

test('a stale legacy snapshot cannot resurrect acknowledged or discarded request IDs', () => {
  const db = storage(), a = row('a'), b = row('b');
  db.setItem(journal.LEGACY_KEY, legacy([a, b]));
  journal.migrateLegacy(db);
  journal.finishEntry(db, 'a', 'acked');
  journal.finishEntry(db, 'b', 'discarded');
  journal.migrateLegacy(db, { oldValue: legacy([]), newValue: legacy([a, b]) });
  assert.deepEqual(journal.readPendingEntries(db), []);
  assert.equal(journal.terminalOf(db, 'a'), 'acked');
  assert.equal(journal.terminalOf(db, 'b'), 'discarded');
  assert.equal(db.getItem(journal.LEGACY_KEY), legacy([a, b]));
});

test('v2 and v3 migration preserves exact keys, owners, payload and errors without rewriting old storage', () => {
  const db = storage(), v2 = row('v2', 'legacy-u');
  delete v2.write; delete v2.ownerCompanyId;
  const source = legacy([v2], 2);
  db.setItem(journal.LEGACY_KEY, source);
  journal.migrateLegacy(db); journal.migrateLegacy(db);
  assert.deepEqual(journal.readPendingEntries(db), [v2]);
  assert.equal(db.getItem(journal.LEGACY_KEY), source);
  const v3 = { ...row('v3', 'another-u'), mayHaveCommitted: true, retryable: false, syncError: 'Tidigare fel', syncErrorCode: 'WEEK_APPROVED' };
  db.setItem(journal.LEGACY_KEY, legacy([v2, v3]));
  journal.migrateLegacy(db);
  assert.deepEqual(journal.readEntry(db, 'v3'), v3);
  assert.equal(journal.readPendingEntries(db).length, 2);
});

test('ambiguous legacy removal captures both sides of storage events and is never unquarantined by a stale snapshot', () => {
  const db = storage(), a = row('old-a'), b = row('old-b', 'u2', 'p2', 2);
  const oldValue = legacy([a]), newValue = legacy([b]);
  db.setItem(journal.LEGACY_KEY, newValue);
  journal.migrateLegacy(db, { oldValue, newValue });
  const recovered = journal.readEntry(db, 'old-a');
  assert.equal(recovered.syncErrorCode, 'LEGACY_SYNC_REQUIRES_REVIEW');
  assert.equal(recovered.retryable, false);
  assert.deepEqual(recovered.write, a.write);
  assert.deepEqual(journal.readEntry(db, 'old-b'), b);
  db.setItem(journal.LEGACY_KEY, oldValue);
  journal.migrateLegacy(db, { oldValue: newValue, newValue: oldValue });
  assert.equal(journal.readEntry(db, 'old-a').retryable, false);
  assert.equal(journal.readEntry(db, 'old-b').syncErrorCode, 'LEGACY_SYNC_REQUIRES_REVIEW');
  assert.equal(journal.readPendingEntries(db).length, 2);
});

test('a concurrent ordinary failure cannot clear unknown outcome metadata', () => {
  const db = storage(); journal.persistNewEntry(db, row('a'));
  journal.beginAttempt(db, 'a', 'first'); journal.beginAttempt(db, 'a', 'second');
  journal.finishAttempt(db, 'a', 'first', { retryable: true, mayHaveCommitted: true }, false, false);
  journal.finishAttempt(db, 'a', 'second', { retryable: false, mayHaveCommitted: false }, false, false);
  assert.equal(journal.readEntry(db, 'a').mayHaveCommitted, true);
  journal.patchEntry(db, 'a', { mayHaveCommitted: false });
  assert.equal(journal.readEntry(db, 'a').mayHaveCommitted, true);
  journal.beginAttempt(db, 'a', 'definitive');
  journal.finishAttempt(db, 'a', 'definitive', { retryable: false, mayHaveCommitted: false }, true, false);
  assert.equal(journal.readEntry(db, 'a').mayHaveCommitted, true);
  journal.beginAttempt(db, 'a', 'serialized', true);
  journal.finishAttempt(db, 'a', 'serialized', { retryable: false, mayHaveCommitted: false }, true, true);
  assert.equal(journal.readEntry(db, 'a').mayHaveCommitted, false);
});

test('manual reconciliation closes only a quarantined owned row with explicit evidence, retaining exact payload and terminal tombstone', () => {
  const db = storage(), a = row('a'), b = row('b');
  db.setItem(journal.LEGACY_KEY, legacy([a, b])); journal.migrateLegacy(db);
  assert.throws(() => journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', true, () => true, true));
  db.setItem(journal.LEGACY_KEY, legacy([b])); journal.migrateLegacy(db);
  assert.throws(() => journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', false, () => true, true));
  assert.throws(() => journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', true, () => false, true));
  db.setItem('tidapp-offline:v4:active:a:other', '1');
  assert.throws(() => journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', true, () => true, false));
  db.removeItem('tidapp-offline:v4:active:a:other');
  const set = db.setItem;
  db.setItem = (key, value) => { if (key.includes(':review:')) throw new Error('full'); set(key, value); };
  assert.throws(() => journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', true, () => true, true), /full/);
  assert.equal(journal.readEntry(db, 'a').localId, 'a');
  db.setItem = set;
  journal.reconcileLegacyEntry(db, 'a', 'attempt', 'Server reference 123', true, () => true, true);
  assert.equal(journal.terminalOf(db, 'a'), 'reconciled');
  assert.equal(journal.receiptOf(db, 'a'), undefined);
  const reviewed = JSON.parse(db.getItem('tidapp-offline:v4:review:a:attempt'));
  assert.deepEqual(reviewed.record.entry, a);
  assert.equal(reviewed.evidence, 'Server reference 123');
  assert.equal(reviewed.reviewedEntry.syncErrorCode, 'LEGACY_SYNC_REQUIRES_REVIEW');
  db.setItem(journal.LEGACY_KEY, legacy([a, b])); journal.migrateLegacy(db);
  assert.deepEqual(journal.readPendingEntries(db), [b]);
});

test('discard fence prevents concurrent send and abandoned intent recovers only under exclusive lock', () => {
  const db = storage(); journal.persistNewEntry(db, row('a'));
  journal.patchEntry(db, 'a', { retryable: false, syncErrorCode: 'WEEK_APPROVED' });
  journal.beginAttempt(db, 'a', 'sending');
  assert.throws(() => journal.discardEntry(db, 'a', 'discarding', () => true), /avslutas säkert/);
  assert.equal(journal.terminalOf(db, 'a'), undefined);
  journal.finishAttempt(db, 'a', 'sending', { retryable: false, mayHaveCommitted: false }, false, false);
  db.setItem('tidapp-offline:v4:discard:a:abandoned', '1');
  assert.equal(journal.readEntry(db, 'a').syncErrorCode, 'DISCARD_REQUIRES_REVIEW');
  assert.throws(() => journal.beginAttempt(db, 'a', 'without-lock'), /avslutas/);
  journal.beginAttempt(db, 'a', 'exclusive', true);
  assert.equal(db.getItem('tidapp-offline:v4:discard:a:abandoned'), null);
  assert.equal(journal.readEntry(db, 'a').mayHaveCommitted, true);
});

test('terminal persistence failure leaves the immutable entry intact and later retry metadata cannot resurrect it', () => {
  const db = storage(); journal.persistNewEntry(db, row('a'));
  const set = db.setItem;
  db.setItem = (key, value) => { if (key.includes(':terminal:')) throw new Error('full'); set(key, value); };
  assert.throws(() => journal.finishEntry(db, 'a', 'acked'), /full/);
  assert.deepEqual(journal.readEntry(db, 'a'), row('a'));
  db.setItem = set;
  journal.finishEntry(db, 'a', 'acked');
  journal.finishAttempt(db, 'a', 'stale', { retryable: true, mayHaveCommitted: true }, false, false);
  assert.equal(journal.readEntry(db, 'a'), undefined);
});
