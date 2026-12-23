import { Link } from 'react-router-dom';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { discardPendingEntry, reconcilePendingLegacyEntry, useOfflineStore, type PendingEntry } from '../stores/offlineStore';
import toast from 'react-hot-toast';
import { dispatchTimeWrite, operationOf, ownsOperation } from '../services/timeWriteQueue';
import { useAuthStore } from '../stores/authStore';
import { refreshTimeQueries } from '../utils/timeQueries';

const labels = { CREATE: 'Ny tidrad', UPDATE: 'Ändrad tidrad', DELETE: 'Radering av tidrad', WEEK_VACATION: 'Semestervecka', COPY_DAY: 'Kopiering' };
function ReconcileLegacy({ row }: { row: PendingEntry }) {
  const [evidence, setEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const online = useOfflineStore(state => state.isOnline);
  return <div className="space-y-2 py-2">
    <p>Avsluta bara om exakt detta försök redan är avstämt mot serverns uppgifter (rätt person, datum, projekt, timmar och ändring). Om du är osäker, låt raden ligga kvar. Detta skickar inget nytt till servern.</p>
    <label className="block">Referens till kontrollerat serverunderlag <input className="input w-full" value={evidence} maxLength={500} onChange={event => setEvidence(event.target.value)} placeholder="T.ex. tidrad och datum för kontroll" /></label>
    <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Jag har stängt alla äldre flikar och appar på enheten och kontrollerat exakt detta försök mot servern.</label>
    <button type="button" className="btn-secondary" disabled={!online || !confirmed || evidence.trim().length < 8 || busy} onClick={() => {
      setBusy(true);
      void reconcilePendingLegacyEntry(row.localId, evidence, confirmed, ownsOperation).then(() => toast.success('Manuell avstämning sparad lokalt. Ingen tidrad skickades.')).catch(error => toast.error(error.message)).finally(() => setBusy(false));
    }}>Dokumentera manuell avstämning</button>
  </div>;
}
function RetryWrite({ row }: { row: PendingEntry }) {
  const isOnline = useOfflineStore(state => state.isOnline);
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: () => dispatchTimeWrite(row),
    retry: false,
    onSuccess: () => { if (ownsOperation(row)) void refreshTimeQueries(client); },
    onError: (error: Error) => toast.error(error.message),
  });
  const copy = operationOf(row).operation === 'COPY_DAY';
  return <button type="button" className="btn-secondary" disabled={!isOnline || retry.isPending}
    onClick={() => retry.mutate()}>{copy ? (retry.isPending ? 'Kontrollerar kopieringen…' : 'Försök igen med samma kopiering') : (retry.isPending ? 'Kontrollerar sparförsöket…' : 'Kontrollera samma sparförsök')}</button>;
}

export function PendingTimeWrites() {
  useAuthStore(state => state.user);
  const { pendingEntries, journalError } = useOfflineStore();
  const own = pendingEntries.filter(ownsOperation);
  if (!own.length && !journalError) return null;
  return <details open className="border-b border-graphite-200 bg-white px-4 py-2 text-sm">
    <summary className="flex min-h-11 cursor-pointer items-center font-semibold">{own.length === 1 ? '1 sparad ändring' : `${own.length} sparade ändringar`} väntar på kvittens</summary>
    {journalError && <p role="alert" className="py-2 text-amber-800">{journalError}</p>}
    <ul className="divide-y divide-graphite-200">
      {own.map(row => {
        const write = operationOf(row);
        const editable = row.retryable === false && !row.mayHaveCommitted && row.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW';
        return <li key={row.localId} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div><p>{labels[write.operation]}{write.operation === 'COPY_DAY' ? ` · ${write.payload.sourceDate} → ${write.payload.date}` : row.date ? ` · ${row.date.slice(0, 10)}` : ''}{row.hours ? ` · ${row.hours.toLocaleString('sv-SE')} h` : ''}</p>
            <p className="text-graphite-600">{row.syncError || 'Sparad på enheten. Ingår i veckans summering först efter serverns kvittens.'}</p>
            {row.mayHaveCommitted && row.retryable === false && <p>Utfallet behöver kontrolleras mot servern. De sparade uppgifterna behålls.</p>}
          </div>
          {['CREATE', 'UPDATE'].includes(write.operation) && <Link className="btn-secondary" to={`/time-entry?pending=${row.localId}${'id' in write ? `&id=${write.id}` : ''}`}>Visa sparade uppgifter</Link>}
          {['DELETE', 'WEEK_VACATION', 'COPY_DAY'].includes(write.operation) && (row.mayHaveCommitted && row.retryable === false || row.syncErrorCode === 'DISCARD_REQUIRES_REVIEW') && row.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW' && <RetryWrite row={row} />}
          {editable && ['DELETE', 'WEEK_VACATION', 'COPY_DAY'].includes(write.operation) && <button type="button" className="btn-secondary" onClick={() => void discardPendingEntry(row.localId, ownsOperation).catch(error => toast.error(error.message))}>Avsluta avvisat försök</button>}
          {(row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW' || row.syncErrorCode === 'DISCARD_REQUIRES_REVIEW' || row.mayHaveCommitted && row.retryable === false) && <details className="w-full text-xs">
            <summary className="flex min-h-11 cursor-pointer items-center">Visa underlag för manuell kontroll</summary>
            <p>Kontrollera raden med en attestant innan den rapporteras på nytt. Sparnyckeln och uppgifterna kan kopieras från underlaget.</p>
            <pre className="max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify({ sparnyckel: row.localId, uppgifter: write }, null, 2)}</pre>
            {row.syncErrorCode === 'LEGACY_SYNC_REQUIRES_REVIEW' && <ReconcileLegacy row={row} />}
          </details>}
        </li>;
      })}
    </ul>
  </details>;
}
