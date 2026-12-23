import { refreshTimeQueries } from '../utils/timeQueries';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import { sv } from 'date-fns/locale';
import { Check, ChevronDown, Copy, Loader2, PencilLine, RefreshCw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { activitiesApi, projectsApi, timeEntriesApi, usersApi } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { discardPendingEntry, freshPendingEntry, pendingTerminal, useOfflineStore } from '../stores/offlineStore';
import { enqueueTimeWrite, dispatchTimeWrite, ownsOperation, operationOf } from '../services/timeWriteQueue';
import { useHaptic } from '../hooks/useHaptic';
import { AppShell, Button, DataList, DataRow, FormField, TaskSection } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { ProjectPicker } from '../components/ProjectPicker';
import { CopyDayDialog } from '../components/CopyDayDialog';
import { timeReturnPath, todayInStockholm, validDateKey } from '../utils/timeLinks';
import { otherDayHours, validHourText } from '../utils/timeEntryHours';
import { formatHours, getDisabledReason, parseDateOnlyLocal, parseSwedishNumber, toDateInputValue } from '../utils/format';
import { referenceQueryCache } from '../utils/referenceQuery';
import type { Activity, ProjectOption, User } from '../types';

function readReferenceCache<T>(key: string): T | undefined {
  if (!key) return undefined;
  try {
    const value = localStorage.getItem(key);
    if (!value) return undefined;
    const data = JSON.parse(value);
    // These offline choices never need prices, rates or payroll costs, even
    // when a pre-upgrade cache was populated by an administrator.
    if (!Array.isArray(data)) return undefined;
    return data.map(item => {
      if (key.includes('projects')) return { id: item.id, code: item.code, name: item.name, customer: item.customer ? { id: item.customer.id, name: item.customer.name } : null };
      const { hourlyCost, rateOverride, ...safe } = item;
      return safe;
    }) as T;
  } catch {
    return undefined;
  }
}

function writeReferenceCache(key: string, value: unknown) {
  if (!key || !value) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Offline-cachen är en bekvämlighet; formuläret fungerar fortfarande online.
  }
}

export default function TimeEntry() {
  const [searchParams] = useSearchParams();
  return <TimeEntryForm key={searchParams.toString()} />;
}

function TimeEntryForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuthStore();
  const { isOnline, pendingEntries } = useOfflineStore();
  const { trigger: haptic } = useHaptic();
  const canReportForOthers = user?.role === 'ADMIN' || user?.role === 'SUPERVISOR';
  const entryId = searchParams.get('id');
  const returnTo = timeReturnPath(searchParams.get('return'));
  const returnLabel = returnTo?.startsWith('/projects/') ? 'Tillbaka till projektet'
    : returnTo?.startsWith('/approval') ? 'Tillbaka till attest'
    : returnTo?.startsWith('/team-week') ? 'Tillbaka till teamveckan' : 'Tillbaka till veckan';
  const isEditMode = Boolean(entryId);

  useEffect(() => {
    // Opening a day far down the team list should still reveal the person and date.
    if (returnTo?.startsWith('/team-week')) document.getElementById('main-content')?.scrollIntoView({ block: 'start' });
  }, [returnTo]);

  const requestedDate = searchParams.get('date') || todayInStockholm();
  const [date, setDate] = useState(validDateKey(requestedDate) ? requestedDate : '');
  const [copyOpen, setCopyOpen] = useState(false);
  const copyTrigger = useRef<HTMLButtonElement>(null);
  const closeCopy = () => {
    setCopyOpen(false);
    window.requestAnimationFrame(() => copyTrigger.current?.focus({ preventScroll: true }));
  };
  const [projectId, setProjectId] = useState('');
  const requestedProject = !entryId && !searchParams.get('pending') ? searchParams.get('projectId') : null;
  const initialProject = useRef(requestedProject);
  const [activityId, setActivityId] = useState('');
  const [selectedUserId, setSelectedUserId] = useState(canReportForOthers ? searchParams.get('userId') || '' : '');
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const [billable, setBillable] = useState(true);
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [saved, setSaved] = useState(false);
  const hydratedId = useRef<string | null>(null);
  const [baseRevision, setBaseRevision] = useState<number>();
  const [operationKey, setOperationKey] = useState<string | null>(searchParams.get('pending'));
  const activeWrite = useRef<ReturnType<typeof enqueueTimeWrite> | null>(null);
  const abandonedAttempts = useRef(new Set<string>());
  const pending = pendingEntries.find(row => ownsOperation(row) && (row.localId === operationKey || (entryId && row.write && 'id' in row.write && row.write.id === entryId)));
  const unresolvedOperation = Boolean(operationKey && !pending);
  const pendingCreateInLockedWeek = Boolean(pending && pending.syncErrorCode === 'WEEK_APPROVED' && operationOf(pending).operation === 'CREATE');
  const restoredCreate = useRef<string | null>(null);
  useEffect(() => {
    if (pending?.write?.operation !== 'CREATE' || restoredCreate.current === pending.localId) return;
    restoredCreate.current = pending.localId;
    const draft = pending.write.payload;
    setDate(draft.date); setProjectId(draft.projectId || ''); setActivityId(draft.activityId);
    setSelectedUserId(draft.userId || user?.id || ''); setHours(String(draft.hours).replace('.', ','));
    setNote(draft.note || ''); setBillable(draft.billable); setStartTime(draft.startTime || ''); setEndTime(draft.endTime || '');
  }, [pending, user?.id]);
  const loadEntry = (entry: NonNullable<typeof existingEntry>) => {
    hydratedId.current = entry.id;
    setBaseRevision(entry.revision);
    setDate(toDateInputValue(entry.date)); setProjectId(entry.projectId || '');
    setActivityId(entry.activityId); setSelectedUserId(entry.userId);
    setHours(String(entry.hours).replace('.', ',')); setNote(entry.note || '');
    setBillable(entry.billable); setStartTime(entry.startTime || ''); setEndTime(entry.endTime || '');
  };
  const [recentProjectIds, setRecentProjectIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('tidapp-recent-projects') || '[]');
    } catch {
      return [];
    }
  });
  const weekReturnUrl = useMemo(() => {
    const params = new URLSearchParams({ date });
    if (selectedUserId) params.set('userId', selectedUserId);
    return `/week?${params.toString()}`;
  }, [date, selectedUserId]);
  const defaultReturnUrl = returnTo || weekReturnUrl;
  const projectsCacheKey = user?.id ? `tidapp-reference-projects:${user.id}` : '';
  const activitiesCacheKey = user?.id ? `tidapp-reference-activities:${user.id}` : '';
  const usersCacheKey = user?.id ? `tidapp-reference-users:${user.id}` : '';

  const {
    data: projects,
    isError: projectsFailed,
    isFetching: projectsFetching,
    refetch: refetchProjects,
  } = useQuery<ProjectOption[]>({
    queryKey: ['projects', 'options', 'active', user?.id],
    queryFn: projectsApi.options,
    ...referenceQueryCache(() => readReferenceCache<ProjectOption[]>(projectsCacheKey)),
  });
  useEffect(() => {
    const requested = initialProject.current;
    if (!requested || projectsFetching || projectsFailed || !projects) return;
    initialProject.current = null;
    if (projects.some(project => project.id === requested)) setProjectId(current => current || requested);
  }, [projects, projectsFetching, projectsFailed]);
  const {
    data: activities,
    isError: activitiesFailed,
    isFetching: activitiesFetching,
    refetch: refetchActivities,
  } = useQuery<Activity[]>({
    queryKey: ['activities', 'active', user?.id],
    queryFn: () => activitiesApi.list(true),
    ...referenceQueryCache(() => readReferenceCache<Activity[]>(activitiesCacheKey)),
  });
  const { data: users, isFetching: usersFetching, isError: usersFailed, refetch: refetchUsers } = useQuery<User[]>({
    queryKey: ['users', user?.id],
    queryFn: usersApi.list,
    enabled: canReportForOthers,
    ...referenceQueryCache(() => readReferenceCache<User[]>(usersCacheKey)),
  });
  const otherPeople = users?.filter(person => person.id !== user?.id && person.role !== 'ACCOUNTANT' && person.name?.trim());
  const reportingForOther = canReportForOthers && !!selectedUserId && selectedUserId !== user?.id;
  // Never let a missing <option> make the browser display "Jag själv" for someone else's ID.
  const recipient = reportingForOther ? otherPeople?.find(person => person.id === selectedUserId) : user;
  const effectiveListUserId = canReportForOthers ? recipient?.id : undefined;
  const missingRecipient = reportingForOther && !recipient;
  const yesterdayDate = parseDateOnlyLocal(todayInStockholm());
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = toDateInputValue(yesterdayDate);
  const selectedDateLabel = date ? format(parseDateOnlyLocal(date), 'EEEE d MMMM', { locale: sv }) : 'Välj datum';
  const {
    data: existingEntry,
    isLoading: isLoadingEntry,
    isError: isExistingEntryError,
    error: existingEntryError,
    refetch: refetchExistingEntry,
  } = useQuery({
    queryKey: ['timeEntry', entryId],
    queryFn: () => timeEntriesApi.get(entryId || ''),
    enabled: isEditMode,
  });
  const canLoadDay = (!isEditMode || !!baseRevision) && validDateKey(date) && (!canReportForOthers || Boolean(effectiveListUserId));
  const { data: dailyEntries, isError: dayFailed, isFetching: fetchingDay, refetch: refetchDay } = useQuery({
    queryKey: ['timeEntries', 'day', date, effectiveListUserId],
    queryFn: () => timeEntriesApi.list({
      from: date,
      to: date,
      userId: effectiveListUserId,
    }),
    enabled: canLoadDay,
    staleTime: 0,
  });

  useEffect(() => {
    // Restore the saved draft after reload, including a rejected update.
    if (pending?.write?.operation === 'UPDATE') {
      if (hydratedId.current === `pending-${pending.localId}`) return;
      hydratedId.current = `pending-${pending.localId}`;
      const draft = pending.write.payload;
      setOperationKey(pending.localId); setBaseRevision(pending.write.revision);
      setDate(draft.date || (existingEntry ? toDateInputValue(existingEntry.date) : ''));
      setProjectId(draft.projectId || ''); setActivityId(draft.activityId || existingEntry?.activityId || '');
      setSelectedUserId(draft.userId || existingEntry?.userId || '');
      setHours(String(draft.hours ?? existingEntry?.hours ?? '').replace('.', ','));
      setNote(draft.note || ''); setBillable(draft.billable ?? existingEntry?.billable ?? false);
      setStartTime(draft.startTime || ''); setEndTime(draft.endTime || '');
      return;
    }
    if (!existingEntry || hydratedId.current === existingEntry.id) return;
    loadEntry(existingEntry);
  }, [existingEntry, pending]);

  useEffect(() => writeReferenceCache(projectsCacheKey, projects), [projects, projectsCacheKey]);
  useEffect(() => writeReferenceCache(activitiesCacheKey, activities?.map(({ rateOverride, ...activity }) => activity)), [activities, activitiesCacheKey]);
  useEffect(() => writeReferenceCache(usersCacheKey, users?.map(({ hourlyCost, ...person }) => person)), [users, usersCacheKey]);

  useEffect(() => {
    if (pending) return;
    const activity = activities?.find((item) => item.id === activityId);
    if (!activity) return;
    if (isEditMode && existingEntry?.activityId === activityId) return;
    setBillable(activity.billableDefault);
  }, [activityId, activities, isEditMode, existingEntry?.activityId, pending]);

  const groupedActivities = useMemo(() => {
    return activities?.reduce((acc, activity) => {
      if (!acc[activity.category]) acc[activity.category] = [];
      acc[activity.category].push(activity);
      return acc;
    }, {} as Record<string, typeof activities>);
  }, [activities]);

  const invalidate = () => {
    void refreshTimeQueries(queryClient);
  };

  const rememberProject = (id: string) => {
    if (!id) return;
    const next = [id, ...recentProjectIds.filter((recentId) => recentId !== id)].slice(0, 4);
    setRecentProjectIds(next);
    localStorage.setItem('tidapp-recent-projects', JSON.stringify(next));
  };

  const saveMutation = useMutation({
    // The local journal must be written even while React Query is offline.
    // dispatchTimeWrite below still waits for connectivity.
    networkMode: 'always',
    mutationFn: async (data: any) => {
      const row = pending || activeWrite.current || enqueueTimeWrite(isEditMode
        ? { operation: 'UPDATE', id: entryId!, revision: baseRevision!, payload: data }
        : { operation: 'CREATE', payload: data });
      activeWrite.current = row;
      setOperationKey(row.localId);
      return isOnline ? dispatchTimeWrite(row) : null;
    },
    onSuccess: (ack) => {
      haptic('success');
      toast.success(ack ? (isEditMode ? 'Tidrad uppdaterad' : 'Tid sparad') : 'Sparad på enheten – väntar på synkning');
      rememberProject(projectId);
      invalidate();
      if (!ack) return navigate(defaultReturnUrl);
      activeWrite.current = null;
      setOperationKey(null);
      if (isEditMode || returnTo) return navigate(defaultReturnUrl);
      setSaved(true); setTimeout(() => setSaved(false), 1800);
      setHours(''); setNote(''); setStartTime(''); setEndTime('');
    },
    onError: (error: Error) => { haptic('error'); toast.error(error.message); },
  });

  useEffect(() => {
    // A background replay can confirm an earlier timed-out foreground save.
    if (!operationKey || pending || abandonedAttempts.current.has(operationKey)) return;
    const terminal = pendingTerminal(operationKey);
    if (terminal === 'acked') {
      activeWrite.current = null; setOperationKey(null);
      setHours(''); setNote(''); setStartTime(''); setEndTime('');
      toast.success('Servern har bekräftat sparandet');
      if (isEditMode) navigate(defaultReturnUrl);
    } else if (terminal === 'reconciled') {
      toast('Sparförsöket har avstämts manuellt. Ingen ny tidrad skickades.');
      navigate(defaultReturnUrl);
    } else if (terminal === 'discarded') {
      activeWrite.current = null; setOperationKey(null);
      toast.error('Sparandet avslutades utan en lokal serverkvittens. Kontrollera uppgifterna innan du sparar igen.');
    } else {
      // The list is only a projection. Missing storage is not a receipt or a
      // safe reason to allocate a new CREATE key for the same filled form.
      try { freshPendingEntry(operationKey); } catch { /* keep form blocked */ }
    }
  }, [operationKey, pending, isEditMode, navigate, defaultReturnUrl]);

  const categoryLabels: Record<string, string> = {
    WORK: 'Arbete',
    TRAVEL: 'Resa',
    MEETING: 'Möte',
    INTERNAL: 'Internt',
    CHANGE_ORDER: 'ÄTA',
    ABSENCE: 'Frånvaro',
  };

  const hoursNumber = parseSwedishNumber(hours);
  const validHourFormat = validHourText(hours);
  const unchangedHours = !!existingEntry && hours.trim().replace(',', '.') === String(existingEntry.hours);
  const unchangedDay = unchangedHours && existingEntry.userId === recipient?.id && toDateInputValue(existingEntry.date) === date;
  const needsDayCheck = canLoadDay && !pending && !unchangedDay;
  const dayUnavailable = needsDayCheck && isOnline && (dayFailed || !dailyEntries);
  const otherHours = recipient && validDateKey(date)
    ? otherDayHours(dailyEntries || [], pendingEntries.filter(row => ownsOperation(row) && row !== pending), recipient.id, date, entryId)
    : 0;
  const hoursError = !hours || pending ? null
    : !Number.isFinite(hoursNumber) || hoursNumber <= 0 ? 'Ange antal timmar större än 0.'
    : !unchangedHours && !validHourFormat ? 'Ange timmar med högst två decimaler, till exempel 7,25.'
    : hoursNumber > 24 ? 'En tidrad kan högst vara 24 timmar.'
    : !unchangedDay && otherHours + hoursNumber > 24 + 1e-9
      ? `Övriga rader är ${formatHours(otherHours)}. Dagen får innehålla högst 24 timmar per person.` : null;
  const selectedActivity = activities?.find((item) => item.id === activityId);
  const projectRequired = !selectedActivity || !['ABSENCE', 'INTERNAL'].includes(selectedActivity.category);
  const disabledReason = getDisabledReason([
    [unresolvedOperation, 'Det tidigare sparförsöket saknar en lokal kvittens. Kontrollera det först.'],
    [!recipient, 'Kontrollera vem tiden gäller innan du sparar.'],
    [!validDateKey(date), 'Ange ett giltigt datum'],
    [!activityId, 'Välj aktivitet'],
    [projectRequired && !projectId, 'Välj projekt'],
    [!hours, 'Ange antal timmar större än 0'],
    [!!hoursError, 'Kontrollera antalet timmar.'],
    [dayUnavailable, dayFailed ? 'Hämta dagens tid igen innan du sparar.' : 'Kontrollerar dagens timmar…'],
  ]);
  const isSaving = saveMutation.isPending;
  const canEditEntry = existingEntry?.status !== 'APPROVED';
  const recentProjects = projects
    ?.filter((project) => recentProjectIds.includes(project.id))
    .sort((a, b) => recentProjectIds.indexOf(a.id) - recentProjectIds.indexOf(b.id));
  const commonActivities = activities?.slice(0, 4) || [];
  const selectedProject = projects?.find((project) => project.id === projectId);
  const dailyTotal = dailyEntries?.reduce((sum, entry) => sum + entry.hours, 0) || 0;

  const adjustHours = (delta: number) => {
    const current = Number.isFinite(hoursNumber) ? hoursNumber : 0;
    const next = validHourFormat ? (Math.round(current * 100) + delta * 100) / 100 : current + delta;
    setHours(String(Math.max(next, 0)).replace('.', ','));
  };

  const copyUser = reportingForOther && !recipient?.active ? null : recipient;
  const pendingCopy = pendingEntries.some(row => ownsOperation(row) && row.write?.operation === 'COPY_DAY'
    && row.write.payload.date === date && row.write.payload.userId === copyUser?.id);
  const copyBlocked = unresolvedOperation ? 'Kontrollera det tidigare sparförsöket först.' : !validDateKey(date) ? 'Välj datum för att kopiera.' : pendingCopy ? 'En kopiering till den här dagen väntar på besked.'
    : !isOnline ? 'Anslut till nätet för att hämta rader att kopiera.'
    : !projects || !activities || !copyUser ? 'Kopiering kräver tillgängliga projekt, aktiviteter och en vald person.' : null;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (disabledReason || !recipient) return;

    const entryData = {
      date,
      projectId: projectId || null,
      activityId,
      userId: recipient.id,
      hours: hoursNumber,
      billable,
      startTime: startTime || null,
      endTime: endTime || null,
      note: note || null,
    };

    haptic('medium');
    if (isSaving || pending) return;
    saveMutation.mutate(entryData);
  };

  if (isEditMode && isLoadingEntry && !pending) {
    return <div className="task-section flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-graphite-500" /></div>;
  }

  if (isEditMode && isExistingEntryError && !existingEntry && !pending) {
    return (
      <AppShell>
        <QueryError
          title="Kunde inte hämta tidraden"
          description={existingEntryError instanceof Error ? existingEntryError.message : 'Försök igen innan du ändrar något.'}
          onRetry={() => void refetchExistingEntry()}
        />
      </AppShell>
    );
  }

  if (isEditMode && existingEntry && !canEditEntry && !pending) {
    return <div className="task-section text-sm text-graphite-600">Godkända tidrader kan inte ändras.</div>;
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-x-3 border-b border-graphite-200 pb-2">
          <h1 className="page-title">{isEditMode ? 'Redigera tidrad' : 'Rapportera tid'}</h1>
          {!isEditMode && <Link to={defaultReturnUrl} className="text-link inline-flex min-h-11 items-center">{returnLabel}</Link>}
        </header>

        {copyOpen && copyUser && projects && activities && <CopyDayDialog
          userId={copyUser.id} userName={copyUser.name} date={date} projectId={projectId}
          projects={projects} activities={activities} onClose={closeCopy}
          onSaved={(message, confirmed) => {
            closeCopy();
            if (!confirmed) { toast(message); return; }
            haptic('success');
            toast.success(message);
            invalidate();
            if (!hours && !note && !startTime && !endTime && !activityId) navigate(defaultReturnUrl);
          }}
        />}

        {unresolvedOperation && <p role="alert" className="text-sm text-amber-800">Det tidigare sparförsöket saknar en lokal kvittens. Ändra inte webbläsarens lagring. Kontrollera tiden mot servern innan du rapporterar den på nytt.</p>}
        {pending && <TaskSection title="Sparandet ligger kvar på enheten">
          <p role="status" className="text-sm">{pending.syncError || 'Väntar på kvittens från servern. Skicka inte en ny kopia.'}</p>
          <div className="mt-3 flex flex-wrap gap-3">
            {pending.retryable !== false && pending.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW' && <Button type="button" disabled={!isOnline || isSaving} onClick={() => saveMutation.mutate({})}>Kontrollera sparandet</Button>}
            {pendingCreateInLockedWeek && <Button type="button" disabled={!isOnline || isSaving} onClick={() => saveMutation.mutate({})}>Kontrollera veckan och försök spara</Button>}
            {!pendingCreateInLockedWeek && pending.retryable === false && (pending.mayHaveCommitted || pending.syncErrorCode === 'DISCARD_REQUIRES_REVIEW') && pending.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW' && <Button type="button" disabled={!isOnline || isSaving} onClick={() => saveMutation.mutate({})}>Kontrollera samma sparförsök</Button>}
            {pending.retryable === false && !pending.mayHaveCommitted && !pendingCreateInLockedWeek && pending.syncErrorCode !== 'LEGACY_SYNC_REQUIRES_REVIEW' && <Button type="button" onClick={async () => {
              if (isEditMode) {
                const result = await refetchExistingEntry();
                if (!result.data || result.isError) return toast.error('Kunde inte hämta den senaste versionen. Dina uppgifter finns kvar.');
                if (result.data.status === 'APPROVED') return toast.error('Veckan är fortfarande godkänd. Be en attestant låsa upp den. Dina sparade uppgifter ligger kvar.');
                // Keep the user's draft; explicitly adopt only the new revision.
                setBaseRevision(result.data.revision);
                hydratedId.current = result.data.id;
              }
              if (pending.syncErrorCode === 'DAY_HOURS_LIMIT') {
                void queryClient.invalidateQueries({ queryKey: ['timeEntries', 'day', date] });
              }
              abandonedAttempts.current.add(pending.localId);
              try { await discardPendingEntry(pending.localId, ownsOperation); }
              catch (error) { abandonedAttempts.current.delete(pending.localId); return toast.error((error as Error).message); }
              activeWrite.current = null;
              setOperationKey(null);
            }}>{pending.syncErrorCode === 'WEEK_APPROVED' ? 'Kontrollera om veckan är upplåst' : 'Behåll mina uppgifter och hämta senaste version'}</Button>}
          </div>
        </TaskSection>}
        <form onSubmit={handleSubmit} className={!pending && (!disabledReason || saved) ? "pb-16 lg:pb-4" : "pb-4"}><fieldset disabled={Boolean(pending) || unresolvedOperation || isSaving} className="min-w-0">
          <TaskSection className="time-entry-section space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {canReportForOthers && (
                <FormField label="Anställd" controlId="time-entry-user">
                  <select id="time-entry-user" value={reportingForOther ? selectedUserId : ''} onChange={(event) => setSelectedUserId(event.target.value)}
                    aria-invalid={missingRecipient && !usersFetching} aria-describedby={missingRecipient ? 'recipient-status' : undefined} className="input">
                    {missingRecipient && <option value={selectedUserId} disabled>{usersFetching ? 'Hämtar anställd…' : 'Namnet kan inte visas'}</option>}
                    <option value="">Jag själv</option>
                    {otherPeople?.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
                  </select>
                  {missingRecipient && <div id="recipient-status" role="status" className="mt-1 text-sm text-amber-800">
                    {usersFetching ? 'Kontrollerar vem tiden gäller…'
                      : !isOnline ? 'Anslut för att hämta den valda personen.'
                      : usersFailed ? 'Personallistan kunde inte hämtas. Dina uppgifter finns kvar.'
                      : 'Den valda personen finns inte i listan. Kontrollera ditt val.'}
                  </div>}
                  {!missingRecipient && usersFailed && <p role="status" className="mt-1 text-sm text-amber-800">
                    {users ? 'Visar senast hämtade personallista.' : 'Personallistan kunde inte hämtas. Du kan rapportera egen tid.'}
                  </p>}
                  {isOnline && !usersFetching && (missingRecipient || usersFailed) && <button type="button" className="text-link inline-flex min-h-11 items-center gap-1.5"
                    onClick={() => void refetchUsers()}><RefreshCw size={16} aria-hidden="true" />Hämta personallistan igen</button>}
                </FormField>
              )}
              <FormField label="Datum" controlId="time-entry-date">
                <div className={isEditMode ? '' : 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2'}>
                  <input id="time-entry-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} className="input min-w-0" required />
                  {!isEditMode && <>
                    <button type="button" onClick={() => setDate(todayInStockholm())} className="btn-secondary !px-2">Idag</button>
                    <button type="button" onClick={() => setDate(yesterday)} className="btn-secondary !px-2">Igår</button>
                  </>}
                </div>
                {!isEditMode && <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <p className="text-xs text-graphite-600">{selectedDateLabel}{dailyEntries && ` · ${formatHours(dailyTotal)} rapporterat`}</p>
                  <button type="button" ref={copyTrigger} onClick={() => setCopyOpen(true)} disabled={Boolean(copyBlocked)} aria-haspopup="dialog" className="text-link inline-flex min-h-11 min-w-11 items-center gap-1.5 disabled:text-graphite-500">
                    <Copy className="h-4 w-4" aria-hidden="true" /> Kopiera från dag
                  </button>
                  {copyBlocked && !missingRecipient && <p className="w-full text-xs text-graphite-600">{copyBlocked}</p>}
                </div>}
                {isEditMode && <p className="mt-1 text-xs font-medium text-graphite-500">{selectedDateLabel}</p>}
                {dayUnavailable && dayFailed && <div className="flex flex-wrap items-center gap-x-3 text-sm">
                  <p role="alert" className="text-rose-800">Dagens timmar kunde inte kontrolleras.</p>
                  <button type="button" className="text-link min-h-11" disabled={fetchingDay} onClick={() => void refetchDay()}>Hämta dagens tid igen</button>
                </div>}
                {needsDayCheck && !isOnline && <p className="text-xs text-amber-800">Dagens timmar kontrolleras när du synkar.</p>}
              </FormField>
              <div>
                <FormField label="Projekt" controlId="time-entry-project">
                  <ProjectPicker id="time-entry-project" projects={projects || []} value={projectId} onChange={setProjectId} required={projectRequired} />
                  {requestedProject && !projectId && projects && !projectsFetching && !projectsFailed && !projects.some(item => item.id === requestedProject) &&
                    <p role="alert" className="mt-1 text-sm text-amber-800">Projektet är arkiverat eller inte tillgängligt. Välj ett aktivt projekt.</p>}
                </FormField>
                <div className="flex flex-wrap items-center justify-between gap-x-2" aria-live="polite">
                  <div className="min-w-0 text-xs font-medium">
                    {!isOnline && Boolean(projects?.length) && <p className="mt-1 text-amber-800">Offline – visar senast sparade projekt.</p>}
                    {!isOnline && !projects?.length && <p className="mt-1 text-amber-800">Offline – inga sparade projekt finns på enheten.</p>}
                    {isOnline && projectsFailed && <p role="alert" className="mt-1 text-rose-700">Projektlistan kunde inte uppdateras. Den sparade listan kan vara gammal.</p>}
                    {isOnline && !projectsFailed && !projectsFetching && projects?.length === 0 && <p className="mt-1 text-amber-800">Inga aktiva projekt hittades.</p>}
                    {!projectRequired && <p className="mt-1 text-graphite-500">Projekt är valfritt för intern tid och frånvaro.</p>}
                  </div>
                  {isOnline && (projectsFailed || projects?.length === 0) && <button
                    type="button"
                    onClick={() => void refetchProjects()}
                    disabled={projectsFetching}
                    className="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-md px-2 text-sm font-semibold text-primary-800 transition hover:bg-primary-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:cursor-not-allowed disabled:text-graphite-400"
                  >
                    <RefreshCw className={`h-4 w-4 ${projectsFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                    {projectsFetching ? 'Uppdaterar projekt' : 'Uppdatera projekt'}
                  </button>}
                </div>
              </div>
              <FormField label="Aktivitet" group>
                {activitiesFailed && !activities?.length ? (
                  <QueryError title="Aktiviteterna kunde inte hämtas" description="Tid kan inte sparas förrän aktivitetslistan är tillgänglig." onRetry={() => void refetchActivities()} />
                ) : (
                  <>
                {!!commonActivities.length && (
                  <div className="mb-2 grid grid-cols-2 gap-1.5">
                    {commonActivities.map((activity) => (
                      <button
                        key={activity.id}
                        type="button"
                        onClick={() => setActivityId(activity.id)}
                        aria-pressed={activityId === activity.id}
                        className={`choice-tile !py-1.5 px-3 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600 ${
                          activityId === activity.id
                            ? 'choice-tile-selected text-primary-800'
                            : 'text-graphite-700'
                        }`}
                      >
                        {activity.name}
                      </button>
                    ))}
                  </div>
                )}
                <label htmlFor="time-entry-activity" className="sr-only">Alla aktiviteter</label>
                <select id="time-entry-activity" value={activityId} onChange={(event) => setActivityId(event.target.value)} className="input" disabled={activitiesFetching && !activities?.length}>
                  <option value="">Välj aktivitet...</option>
                  {groupedActivities && Object.entries(groupedActivities).map(([category, items]) => (
                    <optgroup key={category} label={categoryLabels[category] || category}>
                      {items?.map((activity) => <option key={activity.id} value={activity.id}>{activity.name}</option>)}
                    </optgroup>
                  ))}
                </select>
                  </>
                )}
                {activitiesFailed && Boolean(activities?.length) && (
                  <p role="alert" className="mt-2 text-sm text-amber-800">Aktivitetslistan kunde inte uppdateras. Den sparade listan kan vara gammal.</p>
                )}
              </FormField>
            </div>

            <FormField label="Antal timmar" group>
              <div className="grid grid-cols-[1fr_auto_auto] gap-2 sm:gap-3">
                <input aria-label="Antal timmar" aria-invalid={!!hoursError} aria-describedby={hoursError ? 'hours-error' : undefined}
                  className="input min-h-[48px] text-lg font-semibold sm:text-xl aria-invalid:border-rose-600" inputMode="decimal" value={hours}
                  onChange={(event) => setHours(event.target.value)} placeholder="Timmar" />
                <button type="button" className="btn-secondary shrink-0 px-3" onClick={() => adjustHours(-0.5)}>-0,5</button>
                <button type="button" className="btn-secondary shrink-0 px-3" onClick={() => adjustHours(0.5)}>+0,5</button>
              </div>
              {hoursError && <p id="hours-error" role="alert" className="mt-2 text-sm text-rose-800">{hoursError}</p>}
              <div className="mt-2 grid grid-cols-4 gap-2">
                {[2, 4, 7.5, 8].map((preset) => (
                  <button key={preset} type="button" onClick={() => setHours(String(preset).replace('.', ','))}
                    aria-pressed={validHourFormat && hoursNumber === preset}
                    className="choice-tile hour-preset py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600">
                    {validHourFormat && hoursNumber === preset && <Check size={15} aria-hidden="true" />}
                    {String(preset).replace('.', ',')} h
                  </button>
                ))}
              </div>
            </FormField>

            {!isEditMode && !!recentProjects?.length && (
              <FormField label="Senaste projekt" group>
                <div className="grid grid-cols-2 gap-1.5">
                  {recentProjects.map((project) => (
                    <button key={project.id} type="button" onClick={() => setProjectId(project.id)}
                      aria-pressed={projectId === project.id}
                      className={`choice-tile min-w-0 !py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600 ${projectId === project.id ? 'choice-tile-selected' : 'text-graphite-700'}`}>
                      <span className="block break-words text-xs font-medium leading-tight text-graphite-600">{project.code}</span>
                      <span className="block break-words text-sm leading-tight">{project.name}</span>
                    </button>
                  ))}
                </div>
              </FormField>
            )}

            <FormField label="Kommentar" controlId="time-entry-note">
              <textarea id="time-entry-note" value={note} onChange={(event) => setNote(event.target.value)} className="input" rows={3} placeholder="Kort kommentar, valfritt" />
            </FormField>

            <details className="rounded-lg border border-graphite-200 bg-graphite-50/80 px-3.5">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between font-semibold text-graphite-800">
                Fler val
                <ChevronDown className="h-4 w-4 text-graphite-500" />
              </summary>
              <div className="mb-3.5 mt-1 grid grid-cols-1 gap-3 md:grid-cols-2">
                <FormField label="Starttid" controlId="time-entry-start"><input id="time-entry-start" type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} className="input" /></FormField>
                <FormField label="Sluttid" controlId="time-entry-end"><input id="time-entry-end" type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} className="input" /></FormField>
              </div>
              {!(isOnline && (projectsFailed || projects?.length === 0)) && <button type="button" onClick={() => void refetchProjects()}
                disabled={!isOnline || projectsFetching}
                className="text-link inline-flex min-h-11 min-w-11 items-center gap-2 disabled:text-graphite-400 disabled:cursor-not-allowed">
                <RefreshCw className={`h-4 w-4 ${projectsFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                {projectsFetching ? 'Uppdaterar projekt' : 'Uppdatera projekt'}
              </button>}
            </details>

            <div className="rounded-lg border border-graphite-200 bg-graphite-50 p-3 text-sm text-graphite-700">
              {reportingForOther ? <strong className="block text-graphite-950 [overflow-wrap:anywhere]">{recipient ? `Tid för ${recipient.name} · ${selectedDateLabel}` : 'Kontrollera vald anställd'}</strong>
                : <span className="font-semibold text-graphite-950">Nästa steg: </span>}
              {selectedProject ? `${selectedProject.code} · ${selectedProject.name}` : projectRequired || projectId ? 'välj projekt' : 'utan projekt'} · {hours ? `${hours} h` : 'ange timmar'} · {selectedActivity?.name || 'välj aktivitet'}
            </div>

            <Button type="submit" className={!pending && (!disabledReason || saved) ? "mobile-sticky-submit max-[359px]:!static [@media(max-height:779px)]:!static" : "w-full"} isLoading={isSaving} variant={saved ? 'success' : 'primary'} disabledReason={disabledReason}>
              {saved ? <><Check className="h-5 w-5" /> Sparad!</> : <>{isEditMode ? <PencilLine className="h-5 w-5" /> : <Save className="h-5 w-5" />}{isEditMode ? 'Uppdatera tidrad' : 'Spara tidrad'}</>}
            </Button>
          </TaskSection>
        </fieldset></form>

        {!isEditMode && !!dailyEntries?.length && (
          <TaskSection title="Redan rapporterat den här dagen">
            <DataList>
              {dailyEntries.map((entry) => (
                <Link
                  key={entry.id}
                  to={`/time-entry?id=${entry.id}&return=${encodeURIComponent(defaultReturnUrl)}`}
                  className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400"
                >
                  <DataRow>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-graphite-950">
                        {entry.project?.code ? `${entry.project.code} · ${entry.project.name}` : 'Intern tid'}
                      </p>
                      <p className="text-xs font-medium text-graphite-500">
                        {entry.activity?.name}{entry.note ? ` · ${entry.note}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-bold tabular-nums text-primary-800">{formatHours(entry.hours)}</span>
                  </DataRow>
                </Link>
              ))}
            </DataList>
          </TaskSection>
        )}
      </div>
    </AppShell>
  );
}
