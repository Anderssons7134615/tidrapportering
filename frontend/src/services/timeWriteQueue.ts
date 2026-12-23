import { useAuthStore } from '../stores/authStore';
import { freshPendingEntry, useOfflineStore, withOperationLock, type PendingEntry } from '../stores/offlineStore';
import { beginAttempt, finishAttempt, finishEntry, receiptOf } from '../stores/offlineJournal';
import type { TimeWriteAck, TimeWriteOperation } from '../types/timeWrite';
import { timeEntriesApi } from './api';

const flights = new Map<string, Promise<TimeWriteAck>>();
// These errors are returned only after looking up the original receipt and
// reserving the same key. A committed copy would have been replayed instead.
const copyRejections = new Set([
  'COPY_SOURCE_CHANGED', 'COPY_TARGET_CHANGED', 'COPY_ABSENCE', 'COPY_DAY_LIMIT',
  'WEEK_APPROVED', 'INVALID_REFERENCE', 'PROJECT_REQUIRED',
]);
export function ownsOperation(row: PendingEntry) {
  const user = useAuthStore.getState().user;
  return Boolean(user && row.ownerUserId === user.id && (!row.ownerCompanyId || row.ownerCompanyId === user.companyId));
}
export function operationOf(row: PendingEntry): TimeWriteOperation {
  if (row.write) return row.write;
  // Keep the exact v2 key and payload on upgrade.
  const { userId, projectId, activityId, date, startTime, endTime, hours, billable, note, gpsLat, gpsLng } = row;
  return { operation: 'CREATE', payload: { userId, projectId, activityId, date, startTime, endTime, hours, billable, note, gpsLat, gpsLng } };
}
function validateAck(ack: TimeWriteAck, row: PendingEntry) {
  const operation = operationOf(row);
  const expected = operation.operation === 'UPDATE' ? 'UPDATED' : operation.operation === 'DELETE' ? 'DELETED' : 'CREATED';
  // The operations route always returns its operation and the original IDs:
  // one per CREATE/UPDATE/DELETE, five weekday rows for WEEK_VACATION, and
  // one per selected source row for COPY_DAY (also on receipt replay).
  const expectedCount = operation.operation === 'WEEK_VACATION' ? 5 : operation.operation === 'COPY_DAY' ? operation.payload.rows.length : 1;
  if (!ack || ack.operation !== operation.operation || ack.requestKey !== row.localId || ![expected, 'REPLAYED'].includes(ack.outcome)
    || !Array.isArray(ack.resultIds) || ack.resultIds.length !== expectedCount || ack.resultIds.some(id => typeof id !== 'string' || !id.trim())
    || new Set(ack.resultIds).size !== expectedCount || ('id' in operation && ack.resultIds[0] !== operation.id)) {
    throw Object.assign(new Error('Serverns kvittens saknas. Sparandet ligger kvar för ett nytt försök.'), { code: 'SYNC_RESPONSE_INCOMPLETE' });
  }
  return ack;
}
export function enqueueTimeWrite(write: TimeWriteOperation): PendingEntry {
  const user = useAuthStore.getState().user;
  if (!user?.id || !user.companyId) throw new Error('Logga in igen innan du sparar.');
  if (('revision' in write) && !Number.isInteger(write.revision)) throw new Error('Hämta tidraden igen för att få den senaste versionen.');
  if (!useOfflineStore.getState().refresh()) throw new Error('Kunde inte läsa sparade tidrader. Försök igen.');
  const state = useOfflineStore.getState();
  // Separate new time reports may intentionally have identical values.
  const existing = write.operation !== 'CREATE' && state.pendingEntries.find(row => ownsOperation(row) && JSON.stringify(operationOf(row)) === JSON.stringify(write));
  if (existing) return existing;
  const payload = 'payload' in write ? write.payload : {};
  return state.addOperation({ ownerUserId: user.id, ownerCompanyId: user.companyId, write,
    date: 'date' in payload ? payload.date || '' : 'weekStart' in payload ? payload.weekStart : '',
    hours: write.operation === 'COPY_DAY' ? write.payload.rows.reduce((sum, row) => sum + row.hours, 0)
      : 'hours' in payload ? payload.hours || 0 : 'hoursPerDay' in payload ? payload.hoursPerDay * 5 : 0,
    activityId: 'activityId' in payload ? payload.activityId || '' : '',
    billable: 'billable' in payload ? payload.billable ?? false : false,
    ...('projectId' in payload ? { projectId: payload.projectId } : {}),
    ...('note' in payload ? { note: payload.note ?? undefined } : {}),
  });
}
export function dispatchTimeWrite(requested: PendingEntry, automatic = false): Promise<TimeWriteAck> {
  if (!ownsOperation(requested)) return Promise.reject(new Error('Sparandet tillhör ett annat konto.'));
  const ongoing = flights.get(requested.localId);
  if (ongoing) return ongoing;
  const send = async (serialized: boolean) => {
    // Never dispatch an in-memory copy from another/stale tab after a receipt,
    // explicit discard or an ambiguous older-client snapshot change.
    const row = freshPendingEntry(requested.localId);
    if (!row) {
      const receipt = receiptOf(localStorage, requested.localId);
      if (receipt) return validateAck(receipt, requested);
      throw new Error('Det sparade försöket är redan avslutat eller saknas.');
    }
    if (!ownsOperation(row)) throw new Error('Sparandet tillhör ett annat konto.');
    if (row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW') throw new Error(row.syncError);
    if (automatic && (row.syncErrorCode === 'DISCARD_REQUIRES_REVIEW' || (row.syncError && !row.retryable))) throw new Error(row.syncError);
    const attempt = crypto.randomUUID();
    try { beginAttempt(localStorage, row.localId, attempt, serialized); }
    catch (error) {
      const receipt = receiptOf(localStorage, row.localId);
      if (receipt) return validateAck(receipt, row);
      useOfflineStore.getState().refresh();
      if ((error as Error & { code?: string }).code !== 'LOCAL_ATTEMPT_CLOSED') {
        useOfflineStore.setState({ journalError: 'Det lokala sparförsöket kunde inte kontrolleras. Rensa inte webbläsarens data.' });
      }
      throw error;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let persistenceFailed = false;
    try {
      const current = freshPendingEntry(row.localId);
      if (!current) {
        const receipt = receiptOf(localStorage, row.localId);
        if (receipt) return validateAck(receipt, row);
        throw new Error('Det sparade försöket behöver kontrolleras.');
      }
      if (!ownsOperation(current) || current.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW') throw new Error('Det sparade försöket behöver kontrolleras.');
      const operation = operationOf(row);
      const ack = await timeEntriesApi.write({ ...operation, requestKey: row.localId }, controller.signal);
      validateAck(ack, row);
      finishEntry(localStorage, row.localId, 'acked', ack);
      return ack;
    } catch (error) {
      const err = error as Error & { status?: number; code?: string };
      const retryable = !err.status || err.status >= 500 || [408, 429].includes(err.status);
      const rejectedCopy = row.write?.operation === 'COPY_DAY' && (err.status === 400 || err.status === 409)
        && copyRejections.has(err.code || '');
      // These errors also run after the server's receipt lookup, including on retries.
      const rejectedHours = err.status === 400 && (err.code === 'DAY_HOURS_LIMIT' || err.code === 'HOURS_PRECISION');
      const attempts = (row.attempts || 0) + 1;
      try { finishAttempt(localStorage, row.localId, attempt, {
        syncError: retryable ? 'Sparandet är inte bekräftat. Appen försöker igen med samma sparnyckel.' : err.message,
        syncErrorCode: err.code || (retryable ? 'SYNC_CONFIRMATION_MISSING' : 'WRITE_REJECTED'),
        retryable, attempts, retryAt: retryable ? Date.now() + Math.min(30000, 2000 * 2 ** Math.min(attempts, 4)) : undefined,
        mayHaveCommitted: !rejectedCopy && !rejectedHours && (row.mayHaveCommitted || retryable),
      }, rejectedCopy || rejectedHours, serialized); }
      catch (persistError) {
        persistenceFailed = true;
        useOfflineStore.setState({ journalError: 'Sparförsökets resultat kunde inte lagras lokalt. Uppgifterna behålls.' });
        throw persistError;
      }
      throw error;
    } finally { clearTimeout(timeout); if (!persistenceFailed) useOfflineStore.getState().refresh(); }
  };
  const promise = withOperationLock(requested.localId, send).finally(() => flights.delete(requested.localId));
  flights.set(requested.localId, promise);
  return promise;
}
export async function saveTimeWrite(write: TimeWriteOperation) {
  const row = enqueueTimeWrite(write);
  if (!useOfflineStore.getState().isOnline) return null;
  return dispatchTimeWrite(row);
}
