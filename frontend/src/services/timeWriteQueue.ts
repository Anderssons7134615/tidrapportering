import { useAuthStore } from '../stores/authStore';
import { useOfflineStore, type PendingEntry } from '../stores/offlineStore';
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
export function enqueueTimeWrite(write: TimeWriteOperation): PendingEntry {
  const user = useAuthStore.getState().user;
  if (!user?.id || !user.companyId) throw new Error('Logga in igen innan du sparar.');
  if (('revision' in write) && !Number.isInteger(write.revision)) throw new Error('Hämta tidraden igen för att få den senaste versionen.');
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
export function dispatchTimeWrite(row: PendingEntry): Promise<TimeWriteAck> {
  const ongoing = flights.get(row.localId);
  if (ongoing) return ongoing;
  const send = async () => {
    if (!ownsOperation(row)) throw new Error('Sparandet tillhör ett annat konto.');
    if (row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW') throw new Error(row.syncError);
    try {
      const operation = operationOf(row);
      const ack = await timeEntriesApi.write({ ...operation, requestKey: row.localId });
      const expected = operation.operation === 'UPDATE' ? 'UPDATED' : operation.operation === 'DELETE' ? 'DELETED' : 'CREATED';
      const incompleteCopy = operation.operation === 'COPY_DAY' && (ack.operation !== 'COPY_DAY' ||
        !Array.isArray(ack.resultIds) || ack.resultIds.some(id => typeof id !== 'string' || !id) ||
        ack.resultIds.length !== operation.payload.rows.length || new Set(ack.resultIds).size !== operation.payload.rows.length);
      if (incompleteCopy || ack.requestKey !== row.localId || ![expected, 'REPLAYED'].includes(ack.outcome) || !ack.resultIds?.length || ('id' in operation && ack.resultIds[0] !== operation.id)) {
        throw Object.assign(new Error('Serverns kvittens saknas. Sparandet ligger kvar för ett nytt försök.'), { code: 'SYNC_RESPONSE_INCOMPLETE' });
      }
      useOfflineStore.getState().removePendingEntries([row.localId]);
      return ack;
    } catch (error) {
      const err = error as Error & { status?: number; code?: string };
      const retryable = !err.status || err.status >= 500 || [408, 429].includes(err.status);
      const rejectedCopy = row.write?.operation === 'COPY_DAY' && (err.status === 400 || err.status === 409)
        && copyRejections.has(err.code || '');
      // These errors also run after the server's receipt lookup, including on retries.
      const rejectedHours = err.status === 400 && (err.code === 'DAY_HOURS_LIMIT' || err.code === 'HOURS_PRECISION');
      const attempts = (row.attempts || 0) + 1;
      useOfflineStore.getState().updateOperation(row.localId, {
        syncError: retryable ? 'Sparandet är inte bekräftat. Appen försöker igen med samma sparnyckel.' : err.message,
        syncErrorCode: err.code || (retryable ? 'SYNC_CONFIRMATION_MISSING' : 'WRITE_REJECTED'),
        retryable, attempts, retryAt: retryable ? Date.now() + Math.min(30000, 2000 * 2 ** Math.min(attempts, 4)) : undefined,
        mayHaveCommitted: !rejectedCopy && !rejectedHours && (row.mayHaveCommitted || retryable),
      });
      throw error;
    }
  };
  const promise = send().finally(() => flights.delete(row.localId));
  flights.set(row.localId, promise);
  return promise;
}
export async function saveTimeWrite(write: TimeWriteOperation) {
  const row = enqueueTimeWrite(write);
  if (!useOfflineStore.getState().isOnline) return null;
  return dispatchTimeWrite(row);
}
