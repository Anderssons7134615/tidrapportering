import { ownsOperation, saveTimeWrite } from '../services/timeWriteQueue';
import { useAuthStore } from '../stores/authStore';
import { useOfflineStore } from '../stores/offlineStore';
import { refreshTimeQueries } from '../utils/timeQueries';
import { missingReportingDays, otherWeekUserId, reportDayUrl, todayInStockholm, validDateKey } from '../utils/timeLinks';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { addDays, addWeeks, format, startOfWeek, subWeeks } from 'date-fns';
import { sv } from 'date-fns/locale';
import { AnimatePresence, motion, PanInfo, useMotionValue, useTransform } from 'framer-motion';
import { CalendarRange, CheckCircle, ChevronLeft, ChevronRight, PencilLine, Trash2, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { timeEntriesApi, weekLocksApi } from '../services/api';
import { WeekViewSkeleton } from '../components/ui/Skeleton';
import { useHaptic } from '../hooks/useHaptic';
import type { TimeEntry } from '../types';
import { AppShell, Button, ConfirmDialog, Dialog, FormField, StatusBadge } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { formatHours, parseDateOnlyLocal, parseSwedishNumber, toDateInputValue } from '../utils/format';
import { validHourText } from '../utils/timeEntryHours';

function SwipeableEntry({
  entry,
  onDelete,
  isDeleting,
  editUrl,
  canDelete,
}: {
  entry: TimeEntry;
  onDelete: () => void;
  isDeleting: boolean;
  editUrl: string;
  canDelete: boolean;
}) {
  const x = useMotionValue(0);
  const deleteOpacity = useTransform(x, [-80, -40, 0], [1, 0.5, 0]);
  const { trigger: haptic } = useHaptic();
  const canModify = entry.status !== 'APPROVED' && canDelete;
  const [revealed, setRevealed] = useState(false);
  const isAbsence = entry.activity?.category === 'ABSENCE' || ['SEM', 'SJUK', 'VAB'].includes(entry.activity?.code || '');

  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (canModify && info.offset.x < -40) {
      haptic('medium');
      setRevealed(true);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-lg">
      {canModify && <motion.div
        aria-hidden="true"
        className="absolute inset-0 flex items-center justify-end rounded-lg bg-red-500 pr-2"
        style={{ opacity: deleteOpacity }}
      >
        <button type="button" tabIndex={-1} onClick={onDelete} className="btn-danger min-h-11 px-3" disabled={isDeleting}>
          <Trash2 className="h-4 w-4" />
          Ta bort
        </button>
      </motion.div>}

      <motion.div
        drag={canModify && !revealed ? 'x' : false}
        animate={{ x: revealed ? -88 : 0 }}
        dragConstraints={{ left: -88, right: 0 }}
        dragElastic={0.1}
        onDragEnd={handleDragEnd}
        style={{ x }}
        className="relative rounded-md border border-graphite-200 bg-white p-3"
        onClick={() => {
          if (revealed) setRevealed(false);
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-slate-900">
                {isAbsence
                  ? entry.activity?.name || 'Frånvaro'
                  : entry.project?.code
                    ? `${entry.project.code} • ${entry.project.name}`
                    : 'Intern tid'}
              </span>
            </div>

            <p className="mt-1 text-xs text-slate-500">
              {isAbsence ? 'Frånvaro' : entry.activity?.name}
              {entry.project?.site ? ` • ${entry.project.site}` : ''}
            </p>

            {(entry.startTime || entry.endTime || entry.note) && (
              <p className="mt-1 text-xs text-slate-500">
                {entry.startTime || entry.endTime ? `${entry.startTime || '--:--'}-${entry.endTime || '--:--'}` : ''}
                {entry.note ? `${entry.startTime || entry.endTime ? ' • ' : ''}${entry.note}` : ''}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="font-medium tabular-nums text-slate-900">{formatHours(entry.hours)}</span>
            {canModify && (
              <>
                <Link
                  to={editUrl}
                  onClick={(event) => event.stopPropagation()}
                  className="icon-button min-h-11 min-w-11 border-0 p-1 text-graphite-600 hover:bg-primary-50 hover:text-primary-700"
                  title="Redigera"
                  aria-label="Redigera tidrad"
                >
                  <PencilLine aria-hidden="true" className="h-4 w-4" />
                </Link>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    haptic('medium');
                    onDelete();
                  }}
                  className="icon-button min-h-11 min-w-11 border-0 p-1 text-rose-700 hover:bg-rose-50"
                  disabled={isDeleting}
                  aria-label="Ta bort tidrad"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </>
            )}
            {entry.status === 'APPROVED' && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                <CheckCircle aria-hidden="true" className="h-4 w-4" />
                Godkänd
              </span>
            )}
            {entry.status === 'REJECTED' && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700">
                <XCircle aria-hidden="true" className="h-4 w-4" />
                Nekad
              </span>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

export default function WeekView() {
  const [params] = useSearchParams();
  const user = useAuthStore(state => state.user);
  // An open confirmation must never carry over to another person or week.
  return <WeekContent key={`${user?.id}:${user?.role}:${params}`} />;
}

function WeekContent() {
  const user = useAuthStore(state => state.user);
  const { isOnline, pendingEntries, journalError } = useOfflineStore();
  const hasPendingWrites = pendingEntries.some(row => ownsOperation(row));
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { trigger: haptic } = useHaptic();
  const [pendingDelete, setPendingDelete] = useState<TimeEntry | null>(null);
  const [vacationDialogOpen, setVacationDialogOpen] = useState(false);
  const [vacationHours, setVacationHours] = useState('8');

  const dateParam = searchParams.get('date');
  const userIdParam = otherWeekUserId(user, searchParams);
  const today = todayInStockholm();
  const selectedDate = parseDateOnlyLocal(dateParam && validDateKey(dateParam) ? dateParam : today);

  const weekStart = startOfWeek(selectedDate, { weekStartsOn: 1 });
  const weekStartStr = format(weekStart, 'yyyy-MM-dd');

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['week', weekStartStr, userIdParam],
    queryFn: () => timeEntriesApi.getWeek(weekStartStr, userIdParam || undefined),
  });
  const weekUser = userIdParam ? data?.weekUser : user;
  const myWeekLink = userIdParam && <Link to={`/week?date=${weekStartStr}`} className="text-link inline-flex min-h-11 items-center">Visa min vecka</Link>;

  const submitMutation = useMutation({
    mutationFn: () => {
      if (!useOfflineStore.getState().refresh()) throw new Error('Lokala tidsändringar kunde inte kontrolleras. Veckan skickades inte in.');
      if (useOfflineStore.getState().pendingEntries.some(row => ownsOperation(row))) {
        throw new Error('Synka dina väntande tidsändringar innan du skickar in veckan.');
      }
      return weekLocksApi.submit(weekStartStr);
    },
    onSuccess: () => {
      toast.success('Veckan är inskickad för attest');
      void refreshTimeQueries(queryClient);
    },
    onError: (error: Error) => {
      toast.error(error.message);
      void refetch();
    },
  });

  const deleteMutation = useMutation({
    networkMode: 'always', // Persist the confirmed operation locally before connectivity returns.
    mutationFn: (entry: TimeEntry) => saveTimeWrite({ operation: 'DELETE', id: entry.id, revision: entry.revision }),
    onSuccess: (ack) => {
      setPendingDelete(null);
      haptic('light');
      toast.success(ack ? 'Tidrad borttagen' : 'Radering sparad på enheten – väntar på synkning');
      void refreshTimeQueries(queryClient);
    },
    onError: (error: Error) => {
      haptic('error');
      toast.error(error.message);
    },
  });

  const vacationMutation = useMutation({
    networkMode: 'always', // Persist the confirmed operation locally before connectivity returns.
    mutationFn: ({ hoursPerDay, userId }: { hoursPerDay: number; userId: string }) => saveTimeWrite({ operation: 'WEEK_VACATION', payload: {
      weekStart: weekStartStr,
      hoursPerDay,
      userId,
    } }),
    onSuccess: (result) => {
      setVacationDialogOpen(false);
      haptic('light');
      toast.success(result ? `Semester rapporterad: ${result.totalHours?.toLocaleString('sv-SE')} h` : 'Semester sparad på enheten – väntar på synkning');
      void refreshTimeQueries(queryClient);
    },
    onError: (error: Error) => {
      haptic('error');
      toast.error(error.message);
    },
  });

  const navigateWeek = (direction: 'prev' | 'next') => {
    haptic('light');
    const newDate = direction === 'prev' ? subWeeks(weekStart, 1) : addWeeks(weekStart, 1);
    const params = new URLSearchParams({ date: format(newDate, 'yyyy-MM-dd') });
    if (userIdParam) params.set('userId', userIdParam);
    setSearchParams(params);
  };

  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const isLocked = data?.weekLock?.status === 'APPROVED';
  const isRejected = data?.weekLock?.status === 'REJECTED';
  const reportedDays = new Set(data?.entries.filter(entry => entry.hours > 0).map(entry => toDateInputValue(entry.date)));
  const missingDays = missingReportingDays(weekStartStr, reportedDays);
  const weekdayKeys = new Set(weekDays.slice(0, 5).map((day) => format(day, 'yyyy-MM-dd')));
  const hasWeekdayEntries = Boolean(data?.entries.some((entry) => weekdayKeys.has(toDateInputValue(entry.date))));
  const vacationDateKeys = new Set(
    data?.entries
      .filter((entry) => entry.activity?.code === 'SEM')
      .map((entry) => toDateInputValue(entry.date)) || []
  );
  const hasFullWeekVacation = weekDays.slice(0, 5).every((day) => vacationDateKeys.has(format(day, 'yyyy-MM-dd')));
  const parsedVacationHours = parseSwedishNumber(vacationHours);
  const vacationHoursValid = validHourText(vacationHours) && parsedVacationHours > 0 && parsedVacationHours <= 24;
  const vacationTotalHours = vacationHoursValid ? parsedVacationHours * 5 : 0;
  const vacationDisabledReason = isLocked
      ? 'Veckan är godkänd och måste låsas upp först.'
      : hasWeekdayEntries
        ? 'Veckan har redan rapporterad tid på en vardag.'
        : null;

  const getDayReportUrl = (day: Date) => reportDayUrl(toDateInputValue(day), weekStartStr, userIdParam);

  const getWeekReturnUrl = () => {
    const params = new URLSearchParams({ date: weekStartStr });
    if (userIdParam) params.set('userId', userIdParam);
    return `/week?${params.toString()}`;
  };

  const getEntryEditUrl = (entryId: string) => {
    const params = new URLSearchParams({ id: entryId, return: getWeekReturnUrl() });
    return `/time-entry?${params.toString()}`;
  };

  const getEntriesForDay = (day: Date) => {
    const dateStr = format(day, 'yyyy-MM-dd');
    return data?.entries.filter((entry) => toDateInputValue(entry.date) === dateStr) || [];
  };

  const getStatusBadge = () => {
    if (!data?.weekLock) return null;

    switch (data.weekLock.status) {
      case 'DRAFT':
        return <span className="badge-gray">Upplåst</span>;
      case 'SUBMITTED':
        return <span className="badge-yellow">Inskickad</span>;
      case 'APPROVED':
        return <span className="badge-green">Godkänd</span>;
      case 'REJECTED':
        return <span className="badge-red">Nekad</span>;
      default:
        return null;
    }
  };

  if (isLoading) {
    return <WeekViewSkeleton />;
  }

  if (isError) {
    return (
      <AppShell>
        <QueryError title="Kunde inte hämta veckan" onRetry={() => void refetch()} />
        {myWeekLink}
      </AppShell>
    );
  }

  if (!weekUser?.name?.trim() || weekUser.id !== (userIdParam || user?.id) ||
      (data?.weekLock?.userId && data.weekLock.userId !== weekUser.id) ||
      data?.entries.some(entry => entry.userId !== weekUser.id)) {
    return <AppShell>
      <QueryError title="Kunde inte bekräfta vems vecka det är" description="Hämta veckan igen innan du ändrar någon tid." onRetry={() => void refetch()} />
      {myWeekLink}
    </AppShell>;
  }

  const weekNumber = format(weekStart, 'w', { locale: sv });
  const deleteDescription = pendingDelete ? [
    weekUser.name,
    format(parseDateOnlyLocal(pendingDelete.date), 'EEEE d MMMM yyyy', { locale: sv }),
    formatHours(pendingDelete.hours),
    pendingDelete.project && `${pendingDelete.project.code} · ${pendingDelete.project.name}`,
    pendingDelete.activity?.name,
  ].filter(Boolean).join(' · ') : undefined;

  return (
    <AppShell>
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => navigateWeek('prev')}
          className="icon-button shrink-0"
          aria-label="Föregående vecka"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 text-center">
          <h1 className="page-title [overflow-wrap:anywhere]">{userIdParam ? `${weekUser.name} · vecka ${weekNumber}` : `Vecka ${weekNumber}`}</h1>
          <p className="text-sm text-slate-500">
            {format(weekStart, 'd MMM', { locale: sv })} - {format(addDays(weekStart, 6), 'd MMM yyyy', { locale: sv })}
          </p>
          {myWeekLink}
        </div>
        <button
          onClick={() => navigateWeek('next')}
          className="icon-button shrink-0"
          aria-label="Nästa vecka"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      <section className="review-summary">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm text-slate-500">Summering</span>
          {getStatusBadge()}
        </div>
        <div className="grid grid-cols-1 gap-4">
          <div>
            <p className="text-xl font-semibold tabular-nums">{formatHours(data?.summary.totalHours)}</p>
            <p className="text-sm text-slate-500">Total tid</p>
          </div>
        </div>

        {!isLocked && missingDays.length > 0 && (
          <div className="mt-3">
            <p className="text-sm font-medium">{weekDays.slice(0, 5).filter(day => reportedDays.has(toDateInputValue(day))).length} av 5 vardagar har tid.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {missingDays.map(day => <Link key={day.date} to={reportDayUrl(day.date, weekStartStr, userIdParam)} className="btn-secondary">Fyll i {day.label}</Link>)}
            </div>
          </div>
        )}

        {isRejected && data?.weekLock?.comment && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
            <p className="text-sm font-medium text-red-700">Kommentar:</p>
            <p className="text-sm text-red-600">{data.weekLock.comment}</p>
          </div>
        )}

        {!userIdParam && ['DRAFT', 'REJECTED'].includes(data?.weekLock?.status || '') && (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-graphite-600">Kontrollera veckans tid och skicka in den igen när den stämmer.</p>
            <Button type="button" variant="primary" isLoading={submitMutation.isPending}
              disabledReason={journalError || (!isOnline ? 'Anslut till nätet för att skicka in veckan.' : hasPendingWrites ? 'Synka dina väntande tidsändringar först.' : null)}
              onClick={() => submitMutation.mutate()}>
              Skicka in veckan igen
            </Button>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-3 border-t border-graphite-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-graphite-950">Semester hela veckan</p>
            <p className="mt-0.5 text-sm text-graphite-600">
              {hasFullWeekVacation ? 'Semester är rapporterad måndag till fredag.' : 'Fyll måndag till fredag på en gång.'}
            </p>
          </div>
          {hasFullWeekVacation ? (
            <div className="self-start sm:self-auto">
              <StatusBadge label="Rapporterad" tone="green" />
            </div>
          ) : (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setVacationHours('8');
                setVacationDialogOpen(true);
              }}
              disabledReason={vacationDisabledReason}
              className="w-full sm:w-auto"
            >
              <CalendarRange aria-hidden="true" className="h-4 w-4" />
              Rapportera hel vecka
            </Button>
          )}
        </div>
      </section>

      <div
        className="work-panel overflow-hidden divide-y divide-graphite-100"
      >
        {weekDays.map((day) => {
          const entries = getEntriesForDay(day);
          const dayTotal = entries.reduce((sum, entry) => sum + entry.hours, 0);
          const isToday = today === toDateInputValue(day);
          const isWeekend = day.getDay() === 0 || day.getDay() === 6;
          const dayReportUrl = getDayReportUrl(day);

          return (
            <motion.div
              key={day.toISOString()}
              className={`px-3 py-4 ${isToday ? 'bg-primary-50/40 ring-1 ring-inset ring-primary-200' : ''} ${isWeekend ? 'bg-graphite-50' : ''}`}
            >
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <span className="font-medium">{format(day, 'EEEE', { locale: sv })}</span>
                  <span className="ml-2 text-slate-500">{format(day, 'd/M')}</span>
                </div>
                <div className="flex items-center gap-2">
                  {!isLocked && <Link to={dayReportUrl} className="inline-flex min-h-11 items-center text-xs font-semibold text-primary-700 hover:text-primary-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">Rapportera</Link>}
                  <span className="font-semibold tabular-nums">{formatHours(dayTotal)}</span>
                </div>
              </div>

              {entries.length === 0 ? (
                <p className="text-sm italic text-slate-500">Ingen tid rapporterad</p>
              ) : (
                <div className="space-y-2">
                  <AnimatePresence>
                    {entries.map((entry) => (
                      <motion.div
                        key={entry.id}
                        exit={{ opacity: 0, x: -200, height: 0 }}
                        transition={{ duration: 0.2 }}
                      >
                        <SwipeableEntry
                          entry={entry}
                          onDelete={() => setPendingDelete(entry)}
                          isDeleting={deleteMutation.isPending}
                          editUrl={getEntryEditUrl(entry.id)}
                          canDelete={!isLocked}
                        />
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </motion.div>
          );
        })}
      </div>

      {!isLocked && (
        <Link
          to={getDayReportUrl(weekStart)}
          className="block border-y border-dashed border-graphite-300 bg-white py-3 text-center font-semibold text-graphite-600 transition-colors hover:border-primary-600 hover:text-primary-700"
        >
          + Lägg till tid
        </Link>
      )}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete)}
        title="Ta bort tidrad?"
        description={deleteDescription}
        confirmLabel="Ta bort"
        isLoading={deleteMutation.isPending}
      />
      <Dialog
        open={vacationDialogOpen}
        onClose={() => {
          if (!vacationMutation.isPending) setVacationDialogOpen(false);
        }}
        title="Rapportera semester hela veckan?"
        description={`${weekUser.name} · ${format(weekStart, 'd MMMM', { locale: sv })} till ${format(addDays(weekStart, 4), 'd MMMM yyyy', { locale: sv })}. Helgen lämnas tom.`}
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => setVacationDialogOpen(false)}
              className="btn-secondary"
              disabled={vacationMutation.isPending}
            >
              Avbryt
            </button>
            <Button
              type="button"
              onClick={() => vacationHoursValid && !vacationDisabledReason && vacationMutation.mutate({ hoursPerDay: parsedVacationHours, userId: weekUser.id })}
              disabled={!vacationHoursValid || !!vacationDisabledReason}
              isLoading={vacationMutation.isPending}
              className="w-full sm:w-auto"
            >
              {vacationHoursValid ? `Rapportera ${formatHours(vacationTotalHours)}` : 'Rapportera semester'}
            </Button>
          </div>
        }
      >
        <FormField label="Timmar per arbetsdag" controlId="vacation-hours-per-day">
          <input
            id="vacation-hours-per-day"
            aria-describedby="vacation-hours-feedback"
            aria-invalid={!vacationHoursValid}
            type="text"
            autoFocus
            inputMode="decimal"
            value={vacationHours}
            onChange={(event) => setVacationHours(event.target.value)}
            className="input aria-invalid:border-rose-600"
          />
        </FormField>
        <p id="vacation-hours-feedback" aria-live="polite"
          className={vacationHoursValid ? 'mt-4 border-y border-graphite-200 bg-graphite-50 px-3 py-3 text-sm text-graphite-700' : 'mt-2 text-sm text-rose-800'}>
          {vacationHoursValid
            ? `Måndag till fredag blir det totalt ${vacationTotalHours.toLocaleString('sv-SE')} timmar.`
            : 'Ange 0,01–24 timmar per arbetsdag med högst två decimaler, till exempel 7,25.'}
        </p>
      </Dialog>
    </AppShell>
  );
}
