import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format, startOfWeek, subDays } from 'date-fns';
import { sv } from 'date-fns/locale';
import { ArrowRight, Check } from 'lucide-react';
import { Dialog } from './ui/design';
import { QueryError } from './ui/QueryError';
import { timeEntriesApi } from '../services/api';
import { dispatchTimeWrite, enqueueTimeWrite } from '../services/timeWriteQueue';
import { useAuthStore } from '../stores/authStore';
import { useOfflineStore } from '../stores/offlineStore';
import type { Activity, ProjectOption, TimeEntry } from '../types';
import type { CopyDayPayload } from '../types/timeWrite';
import { formatHours, parseDateOnlyLocal, parseSwedishNumber, toDateInputValue } from '../utils/format';
import { validDateKey } from '../utils/timeLinks';
import { validHourText } from '../utils/timeEntryHours';

type Props = {
  userId: string; userName: string; date: string; projectId: string;
  projects: ProjectOption[]; activities: Activity[];
  onClose: () => void;
  onSaved: (message: string, confirmed: boolean) => void;
};

const label = (day: string) => format(parseDateOnlyLocal(day), 'EEEE d MMM', { locale: sv }).replace(/\.$/, '');
const sum = (rows: { hours: number }[]) => rows.reduce((total, row) => total + row.hours, 0);
const job = (row: TimeEntry) => row.project ? `${row.project.code} · ${row.project.name}` : 'Intern tid';
const description = (row: TimeEntry) => `${row.activity?.name} · ${row.billable ? 'Debiterbar' : 'Ej debiterbar'}`;
const rowVersion = ({ id, revision }: TimeEntry) => ({ id, revision });
const snapshotQuery = { gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false };

export function CopyDayDialog({ userId, userName, date, projectId, projects, activities, onClose, onSaved }: Props) {
  const actor = useAuthStore(state => state.user);
  // Keep the reviewed selection stable if the parent refreshes its lists on focus.
  // Active references and row revisions are checked again by the server.
  const [active] = useState(() => ({
    projects: new Set(projects.map(item => item.id)),
    activities: new Map(activities.filter(item => item.active && item.category !== 'ABSENCE').map(item => [item.id, item.category])),
  }));
  const online = useOfflineStore(state => state.isOnline);
  const [source, setSource] = useState('');
  const [customDay, setCustomDay] = useState('');
  const [edits, setEdits] = useState<Record<string, { checked: boolean; hours: string }>>({});
  const [review, setReview] = useState<CopyDayPayload | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const monday = startOfWeek(parseDateOnlyLocal(date), { weekStartsOn: 1 });
  const weekStart = toDateInputValue(monday);
  const scope = ['copy-day', actor?.companyId, actor?.id, userId, date];
  const recent = useQuery({
    ...snapshotQuery, queryKey: scope,
    queryFn: async () => {
      const [week, previous] = await Promise.all([
        timeEntriesApi.getWeek(weekStart, userId),
        timeEntriesApi.list({ userId, from: toDateInputValue(subDays(monday, 14)), to: toDateInputValue(subDays(monday, 1)) }),
      ]);
      return { week, rows: [...week.entries, ...previous].filter(row => row.userId === userId) };
    },
  });
  const custom = source === 'custom';
  const other = useQuery({
    ...snapshotQuery, queryKey: [...scope, customDay],
    enabled: custom && validDateKey(customDay) && customDay !== date,
    queryFn: () => timeEntriesApi.list({ userId, from: customDay, to: customDay }),
  });
  const week = recent.data?.week;
  const target = week?.entries.filter(row => toDateInputValue(row.date) === date) || [];
  const eligible = (row: TimeEntry) => {
    const category = active.activities.get(row.activityId);
    return row.userId === userId && category && (row.projectId ? active.projects.has(row.projectId) : category === 'INTERNAL');
  };
  const available = (recent.data?.rows || []).filter(row => toDateInputValue(row.date) !== date && eligible(row));
  const dates = [...new Set(available.map(row => toDateInputValue(row.date)))].sort().reverse();
  const preferred = projectId ? available.filter(row => row.projectId === projectId) : available;
  const lastDay = dates.find(day => day < date && preferred.some(row => toDateInputValue(row.date) === day));
  const sourceDate = custom ? customDay : source || lastDay || dates[0] || '';
  const sourceLabel = (day: string) => label(day) + (date.slice(0, 4) === day.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`);
  const alreadyReported = (row: TimeEntry) => target.some(item => item.projectId === row.projectId && item.activityId === row.activityId);
  const sourceRows = (custom ? other.data || [] : available).filter(row => toDateInputValue(row.date) === sourceDate && eligible(row));
  const choices = sourceRows.map(row => {
    const edit = edits[row.id] ?? {
      checked: (!projectId || projectId === row.projectId) && !alreadyReported(row),
      hours: String(row.hours).replace('.', ','),
    };
    const hours = parseSwedishNumber(edit.hours);
    const valid = validHourText(edit.hours) && hours > 0 && hours <= 24;
    return { row, edit, hours, valid };
  });
  const selected = choices.filter(item => item.edit.checked);
  const invalid = selected.some(item => !item.valid);
  const hours = invalid ? 0 : sum(selected);
  const dayTotal = sum(target) + hours;
  const locked = week?.weekLock?.status === 'APPROVED';
  const failed = recent.isError ? recent : custom && other.isError ? other : null;
  const loading = recent.isPending || (custom && customDay !== date && validDateKey(customDay) && other.isPending);
  const problem = !selected.length ? 'Välj minst en rad.' : invalid ? 'Ange 0,01–24 timmar per rad med högst två decimaler.'
    : selected.length > 100 ? 'Välj högst 100 rader.' : dayTotal > 24 + 1e-9 ? 'Dagen får högst innehålla 24 timmar.' : '';
  const dayName = format(parseDateOnlyLocal(date), 'EEEE', { locale: sv });

  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    const dialog = node.closest('dialog');
    if (dialog) dialog.scrollTop = 0;
    node.focus({ preventScroll: true });
  }, [review]);

  const save = async () => {
    if (!review || sending.current) return;
    sending.current = true;
    setSaving(true);
    setError('');
    try {
      const pending = enqueueTimeWrite({ operation: 'COPY_DAY', payload: review });
      if (!useOfflineStore.getState().isOnline) {
        onSaved('Kopieringen är sparad på enheten och väntar på synkning.', false);
        return;
      }
      try {
        await dispatchTimeWrite(pending);
      } catch {
        const saved = useOfflineStore.getState().pendingEntries.find(row => row.localId === pending.localId);
        onSaved(saved?.syncError || 'Kontrollera kopieringen i väntande ändringar.', false);
        return;
      }
      onSaved(`${formatHours(hours)} sparat på ${label(date)}`, true);
    } catch {
      sending.current = false;
      setSaving(false);
      setError('Kunde inte spara på enheten. Kontrollera ledigt utrymme och försök igen.');
    }
  };

  return <Dialog open title={`${review ? 'Granska' : 'Fyll i'} ${label(date)}`} description={userName}
    onClose={() => { if (!sending.current) onClose(); }}
    footer={week && !locked && !failed && !loading && sourceRows.length > 0 && <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div role="status" className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        {problem ? <span className="text-rose-700">{problem}</span> : <>
          <span>{selected.length} {selected.length === 1 ? 'rad vald' : 'rader valda'}</span>
          <strong className="text-base tabular-nums">{formatHours(hours)}</strong>
        </>}
      </div>
      {review ? <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary grow" disabled={saving} onClick={() => setReview(null)}>Ändra rader</button>
        <button type="button" className="btn-primary grow" disabled={saving || Boolean(problem)} onClick={save}><Check size={17} aria-hidden="true" />{saving ? 'Sparar…' : `Spara ${formatHours(hours)}`}</button>
      </div> : <button type="button" className="btn-primary w-full" disabled={Boolean(problem)} onClick={() => setReview({
        userId, date, sourceDate, rows: selected.map(({ row, hours }) => ({ ...rowVersion(row), hours })), targetRows: target.map(rowVersion),
      })}>Granska {dayName}<ArrowRight size={17} aria-hidden="true" /></button>}
    </div>}>
    <div id="copy-day" ref={content} tabIndex={-1} className="space-y-3 outline-none">
      {week && !locked && !review && <>
        <label className="block"><span className="label">Hämta rader från</span>
          <select className="input" value={source || sourceDate} onChange={event => setSource(event.target.value)}>
            {!dates.length && <option value="">Inga senaste jobb</option>}
            {dates.map(day => <option key={day} value={day}>{sourceLabel(day)} · {formatHours(sum(available.filter(row => toDateInputValue(row.date) === day)))}</option>)}
            <option value="custom">Välj annat datum…</option>
          </select>
        </label>
        {custom && <label className="block"><span className="label">Annat datum</span><input type="date" className="input" value={customDay} onChange={event => setCustomDay(event.target.value)} /></label>}
      </>}
      {locked ? <p role="status">Veckan är godkänd. Den måste låsas upp före kopiering.</p>
        : failed ? <QueryError title="Kunde inte hämta tiden" onRetry={() => void failed.refetch()} />
        : loading ? <p role="status">{online ? 'Hämtar rapporterade dagar…' : 'Anslut till nätet för att hämta tidrader.'}</p>
        : sourceDate === date ? <p role="alert">Välj en annan dag än den du fyller i.</p>
        : !sourceRows.length ? <p role="status" className="text-sm text-graphite-600">{custom && !customDay ? 'Välj en dag med rapporterad tid.' : 'Inga jobb att kopiera. Prova ett annat datum. Frånvaro och inaktiva jobb kan inte kopieras.'}</p>
        : review ? <>
          <p className="text-sm text-graphite-600">Från {sourceLabel(sourceDate)} till {label(date)} {date.slice(0, 4)}</p>
          <ul className="divide-y divide-graphite-200">
            {selected.map(({ row, hours }) => <li key={row.id} className="flex justify-between gap-3 py-3 text-sm">
              <div><p className="font-semibold">{job(row)}</p><p className="text-xs text-graphite-600">{description(row)}</p></div>
              <strong className="shrink-0 tabular-nums">{formatHours(hours)}</strong>
            </li>)}
          </ul>
          {selected.some(({ row }) => alreadyReported(row)) && <p className="text-sm font-medium text-amber-800">Samma jobb och aktivitet finns redan på dagen. De valda raderna läggs till.</p>}
          <dl className="space-y-2 rounded-xl bg-graphite-50 p-3 text-sm tabular-nums">
            {!!target.length && <div className="flex justify-between gap-2"><dt>Redan rapporterat</dt><dd>{formatHours(sum(target))}</dd></div>}
            <div className="flex justify-between gap-2 font-semibold"><dt>Totalt {dayName}</dt><dd>{formatHours(dayTotal)}</dd></div>
            <div className="flex justify-between gap-2"><dt>Veckan efteråt</dt><dd>{formatHours((week?.summary.totalHours || 0) + hours)}</dd></div>
          </dl>
          {!online && <p role="status">Offline. Raderna sparas på enheten tills du har nät igen.</p>}
        </> : <>
          <p className="text-sm text-graphite-600">Välj jobb och ändra timmar. Frånvaro, kommentarer, klockslag, plats och bilagor följer inte med.</p>
          {!!target.length && <p className="text-sm font-medium">Dagen har redan {formatHours(sum(target))}. Nya rader läggs till.</p>}
          <ul className="divide-y divide-graphite-200">
            {choices.map(({ row, edit, valid }, index) => {
              const name = `${index + 1}, ${job(row)}, ${row.activity?.name}`;
              const change = (patch: Partial<typeof edit>) => setEdits(current => ({ ...current, [row.id]: { ...edit, ...patch } }));
              return <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-2 py-2">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 py-1 text-sm">
                  <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary-700" checked={edit.checked} aria-label={`Kopiera rad ${name}`} onChange={event => change({ checked: event.target.checked })} />
                  <span><span className="block font-semibold">{job(row)}</span><span className="block text-xs leading-5 text-graphite-600">{description(row)}</span>
                    {alreadyReported(row) && <span className="text-xs font-medium text-amber-800">Finns redan på dagen</span>}</span>
                </label>
                <input className="input text-right tabular-nums disabled:bg-graphite-50 disabled:text-graphite-500" aria-label={`Timmar för rad ${name}`} inputMode="decimal" disabled={!edit.checked} value={edit.hours}
                  aria-invalid={edit.checked && !valid} onFocus={event => event.currentTarget.select()} onChange={event => change({ hours: event.target.value })} />
              </li>;
            })}
          </ul>
        </>}
    </div>
  </Dialog>;
}
