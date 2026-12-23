import { useOfflineStore } from '../stores/offlineStore';
import { ownsOperation, saveTimeWrite } from '../services/timeWriteQueue';
import { refreshTimeQueries } from '../utils/timeQueries';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { addDays, format } from 'date-fns';
import { sv } from 'date-fns/locale';
import { CheckCircle, ChevronDown, Loader2, PencilLine, Plus, Trash2, Unlock, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { timeEntriesApi, weekLocksApi } from '../services/api';
import { ApprovalSkeleton } from '../components/ui/Skeleton';
import { useAuthStore } from '../stores/authStore';
import type { TimeEntry, WeekLock } from '../types';
import { AppShell, ConfirmDialog, DataList, DataRow, DataTable, EmptyState, PageHeader, StatusBadge, TaskSection } from '../components/ui/design';
import { QueryError } from '../components/ui/QueryError';
import { HelpHeading } from '../components/ui/HelpHeading';
import { IdentityMark } from '../components/ui/IdentityMark';
import { formatHours, parseDateOnlyLocal, toDateInputValue } from '../utils/format';

const weekdayLabels = ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];

type ApprovalBlock = { label: string; reason: string };
type Decision = { kind: 'approve' | 'reject'; lock: WeekLock; entries: TimeEntry[] };

function approvalParams(lock: WeekLock) {
  return new URLSearchParams({ date: toDateInputValue(lock.weekStartDate), userId: lock.userId });
}

function missingProject(entry: TimeEntry) {
  return !entry.projectId && entry.activity?.category !== 'ABSENCE' && entry.activity?.category !== 'INTERNAL';
}

export default function Approval() {
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const [params, setParams] = useSearchParams();
  const [rejectComment, setRejectComment] = useState('');
  const [decision, setDecision] = useState<Decision | null>(null);
  const approvalCandidate = decision?.kind === 'approve' ? decision.lock : null;
  const [unlockCandidate, setUnlockCandidate] = useState<WeekLock | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<TimeEntry | null>(null);

  const { data: weekLocks, isLoading, isError: isWeekLocksError, error: weekLocksError, refetch: refetchWeekLocks } = useQuery({
    queryKey: ['weekLocks'],
    queryFn: () => weekLocksApi.list(),
  });

  // A link may select a submitted week only from this reviewer's own list.
  const selectedDate = params.get('date');
  const selectedUser = params.get('userId');
  const expandedLock = weekLocks?.find(lock => lock.status === 'SUBMITTED' &&
    lock.userId === selectedUser && toDateInputValue(lock.weekStartDate) === selectedDate);
  const expandedId = expandedLock?.id;
  useEffect(() => {
    if (!expandedId) return;
    const controls = document.querySelectorAll<HTMLElement>('[data-week-review][aria-expanded="true"]');
    for (const control of controls) {
      if (!control.getClientRects().length) continue;
      const bounds = control.getBoundingClientRect();
      if (bounds.top < 76 || bounds.bottom > window.innerHeight - 100) control.scrollIntoView({ block: 'start' });
    }
  }, [expandedId]);

  const {
    data: weekDetails,
    isLoading: isLoadingDetails,
    isFetching: isFetchingDetails,
    isError: isWeekDetailsError,
    error: weekDetailsError,
    refetch: refetchWeekDetails,
  } = useQuery({
    queryKey: ['weekDetails', expandedId],
    queryFn: () => {
      if (!expandedLock) return null;
      return timeEntriesApi.getWeek(toDateInputValue(expandedLock.weekStartDate), expandedLock.userId);
    },
    enabled: Boolean(expandedLock),
    staleTime: 0,
  });

  const invalidateApprovalData = () => {
    void refreshTimeQueries(queryClient);
  };

  const decisionMutation = useMutation({
    mutationFn: ({ lock, kind, entries, comment }: Decision & { comment: string }) => {
      if (!useOfflineStore.getState().refresh()) throw new Error('Lokala tidsändringar kunde inte kontrolleras. Attesteringen stoppades.');
      if (useOfflineStore.getState().pendingEntries.some(ownsOperation)) throw new Error('Synka sparade tidsändringar före beslut.');
      const reviewed = entries.map(({ id, revision }) => ({ id, revision }));
      return kind === 'approve' ? weekLocksApi.approve(lock.id, reviewed) : weekLocksApi.reject(lock.id, comment, reviewed);
    },
    onSuccess: (_, { kind }) => {
      toast.success(kind === 'approve' ? 'Vecka godkänd' : 'Vecka nekad');
      setDecision(null);
      setRejectComment('');
      setParams({}, { replace: true });
      invalidateApprovalData();
    },
    onError: (error: Error & { status?: number }) => {
      toast.error(error.message);
      if (error.status === 409 || error.status === 428) {
        setDecision(null);
        invalidateApprovalData();
      }
    },
  });

  const unlockMutation = useMutation({
    mutationFn: (id: string) => weekLocksApi.unlock(id),
    onSuccess: () => {
      toast.success('Vecka upplåst');
      setUnlockCandidate(null);
      invalidateApprovalData();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteEntryMutation = useMutation({
    mutationFn: (entry: TimeEntry) => saveTimeWrite({ operation: 'DELETE', id: entry.id, revision: entry.revision }),
    onSuccess: (ack) => {
      toast.success(ack ? 'Tidrad borttagen' : 'Radering sparad på enheten – väntar på synkning');
      setDeleteCandidate(null);
      invalidateApprovalData();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const pendingTimeChanges = useOfflineStore(state => state.pendingEntries).some(ownsOperation);
  const journalError = useOfflineStore(state => state.journalError);
  const pendingLocks = useMemo(() => weekLocks?.filter(lock => lock.status === 'SUBMITTED') || [], [weekLocks]);
  const processedLocks = weekLocks?.filter((lock) => lock.status !== 'SUBMITTED') || [];
  const pendingHours = pendingLocks.reduce((sum, lock) => sum + (lock.totalHours || 0), 0);
  const approvalIsOwnWeek = approvalCandidate?.userId === user?.id;
  const selfApproval = expandedLock?.userId === user?.id && user?.role === 'ADMIN';
  const staleDetails = expandedLock && weekDetails && (
    weekDetails.entries.some(entry => !entry.id || !Number.isInteger(entry.revision) || entry.revision < 1) ||
    weekDetails.weekLock === null ||
    (weekDetails.weekLock && (weekDetails.weekLock.id !== expandedId || weekDetails.weekLock.status !== 'SUBMITTED')) ||
    (expandedLock.entryCount != null && expandedLock.entryCount !== weekDetails.entries.length) ||
    (expandedLock.totalHours != null && weekDetails.summary && Math.abs(weekDetails.summary.totalHours - expandedLock.totalHours) > 1e-9)
  );
  const staleReason = 'Veckan har ändrats. Hämta den igen och kontrollera tidraderna.';
  const decisionBlock: ApprovalBlock | null =
    journalError ? { label: 'Kontrollera sparandet', reason: journalError }
    : pendingTimeChanges ? { label: 'Synka först', reason: 'Synka sparade tidsändringar och kontrollera veckan före beslut.' }
    : !weekDetails || isWeekDetailsError || isFetchingDetails ? { label: 'Granska först', reason: 'Hämta och granska tidraderna innan du tar beslut.' }
    : staleDetails ? { label: 'Läs in igen', reason: staleReason }
    : !weekDetails.entries.length ? { label: 'Inga tidrader', reason: 'Veckan behöver innehålla tidrader för att kunna granskas.' }
    : null;
  const approvalBlock = decisionBlock || (
    expandedLock?.userId === user?.id && !selfApproval ? { label: 'Egen vecka', reason: 'Endast admin kan attestera sin egen vecka.' }
    : expandedLock?.isCompleteForApproval === false ? { label: 'Ej komplett', reason: 'Veckan saknar tid måndag till fredag.' }
    : null
  );
  // A background refresh must never substitute new rows into an open confirmation.
  const currentDecision = decision && decision.lock.id === expandedId && decision.entries === weekDetails?.entries &&
    !(decision.kind === 'approve' ? approvalBlock : decisionBlock);
  useEffect(() => {
    if (decision && !currentDecision) setDecision(null);
  }, [decision, currentDecision]);

  const beginDecision = (kind: Decision['kind']) => {
    if (!expandedLock || !weekDetails || decisionMutation.isPending || (kind === 'approve' ? approvalBlock : decisionBlock)) return;
    setDecision({ kind, lock: expandedLock, entries: weekDetails.entries });
  };
  const submitDecision = () => {
    if (!decision || !currentDecision || decisionMutation.isPending) return;
    if (decision.kind === 'reject' && !rejectComment.trim()) return;
    decisionMutation.mutate({ ...decision, comment: rejectComment.trim() });
  };

  const rows = useMemo(() => {
    return pendingLocks.map((lock) => {
      const weekStart = parseDateOnlyLocal(lock.weekStartDate);
      const detailsLoaded = expandedId === lock.id && Boolean(weekDetails);
      const details = detailsLoaded ? weekDetails?.entries || [] : [];
      const dayHours = Array.from({ length: 7 }, (_, index) => {
        const day = addDays(weekStart, index);
        const key = format(day, 'yyyy-MM-dd');
        const entries = details.filter((entry) => toDateInputValue(entry.date) === key);
        return {
          date: day,
          hours: detailsLoaded ? entries.reduce((sum, entry) => sum + entry.hours, 0) : null,
          missing: index < 5 && !lock.allowIncompleteWeekApproval && detailsLoaded && entries.length === 0,
        };
      });
      return { lock, weekStart, dayHours, detailsLoaded, deviations: getLockDeviations(lock, details, detailsLoaded) };
    });
  }, [pendingLocks, expandedId, weekDetails]);

  const toggleLock = (lock: WeekLock) => {
    setDecision(null);
    setRejectComment('');
    setParams(expandedId === lock.id ? {} : approvalParams(lock), { replace: true });
  };

  const detailsPanel = (lock: WeekLock, layout: 'mobile' | 'desktop') => renderWeekDetails({
    lock,
    layout,
    entries: weekDetails?.entries || [],
    isLoading: isLoadingDetails,
    isError: isWeekDetailsError || Boolean(staleDetails),
    error: staleDetails ? new Error(staleReason) : weekDetailsError,
    onRetry: () => { void refetchWeekLocks(); void refetchWeekDetails(); },
    rejecting: Boolean(currentDecision && decision?.kind === 'reject'),
    rejectComment,
    setRejectComment,
    onStartReject: () => beginDecision('reject'),
    onCancelReject: () => { setDecision(null); setRejectComment(''); },
    onReject: submitDecision,
    decisionPending: decisionMutation.isPending,
    canReject: !decisionBlock,
    deleteEntryMutation,
    onDeleteEntry: setDeleteCandidate,
    approvalBlock,
    selfApproval,
    onApprove: () => beginDecision('approve'),
  });

  if (isLoading) return <ApprovalSkeleton />;
  if (isWeekLocksError) {
    return (
      <AppShell>
      {pendingTimeChanges && <p role="status" className="mb-4 text-sm text-amber-800">Sparade tidsändringar väntar på kvittens. Synka och kontrollera veckan innan du attesterar.</p>}
      {journalError && <p role="alert" className="mb-4 text-sm text-amber-800">{journalError}</p>}
        <PageHeader title="Attestering" description="Veckor behöver kunna hämtas innan du kan granska eller attestera." />
        <QueryError
          title="Veckorna kunde inte hämtas"
          description={weekLocksError instanceof Error ? weekLocksError.message : 'Kontrollera anslutningen och försök igen. Inget har ändrats.'}
          onRetry={() => void refetchWeekLocks()}
        />
      </AppShell>
    );
  }

  return (
    <AppShell>
      {pendingTimeChanges && <p role="status" className="mb-4 text-sm text-amber-800">Sparade tidsändringar väntar på kvittens. Synka och kontrollera veckan innan du attesterar.</p>}
      {journalError && <p role="alert" className="mb-4 text-sm text-amber-800">{journalError}</p>}
      <PageHeader
        title="Attestering"
        help="Granska veckor per anställd, hitta avvikelser och godkänn när allt stämmer."
      />
      {selectedDate && selectedUser && !expandedLock && (
        <p role="status" className="text-sm text-amber-800">Den valda veckan finns inte bland veckorna som väntar på attest.</p>
      )}

      <TaskSection
        className="approval-review"
        title={<HelpHeading title="Veckor att granska" help="Öppna en rad för att läsa och rätta dess tidrader innan beslut." />}
        action={<p className="text-sm tabular-nums text-graphite-700">
          {pendingLocks.length} {pendingLocks.length === 1 ? 'vecka' : 'veckor'} · <strong className="text-graphite-950">{formatHours(pendingHours)}</strong>
        </p>}
      >

        {!pendingLocks.length ? (
          <EmptyState title="Inga veckor att attestera" description="När medarbetare rapporterar tid dyker veckorna upp här." />
        ) : (
          <>
          <div className="md:hidden">
            <DataList>
              {rows.map(({ lock, weekStart, detailsLoaded, deviations }) => (
                <DataRow key={lock.id} className="flex-wrap items-start">
                  <button type="button" className="approval-person flex min-h-11 w-full min-w-0 items-center gap-2.5 text-left"
                    onClick={() => toggleLock(lock)} aria-expanded={expandedId === lock.id} data-week-review
                    aria-controls={`approval-mobile-${lock.id}`}
                    aria-label={`${expandedId === lock.id ? 'Stäng' : 'Granska'} ${lock.user?.name}, vecka ${format(weekStart, 'w', { locale: sv })}, ${formatHours(lock.totalHours)}`}>
                    <IdentityMark name={lock.user?.name || '?'} identity={lock.userId} person />
                    <span className="min-w-0 flex-1">
                      <span className="approval-name block font-semibold text-graphite-950 [overflow-wrap:anywhere]">{lock.user?.name}</span>
                      <span className="mt-1 block text-xs text-graphite-600">Vecka {format(weekStart, 'w', { locale: sv })} · {format(weekStart, 'd/M')} – {format(addDays(weekStart, 6), 'd/M')}</span>
                    </span>
                    <strong className="tabular-nums">{formatHours(lock.totalHours)}</strong>
                    <ChevronDown aria-hidden="true" size={16} className={expandedId === lock.id ? 'rotate-180' : ''} />
                  </button>
                  {lock.allowIncompleteWeekApproval && <p className="text-sm text-graphite-600">Full vecka krävs inte</p>}
                  {(deviations.length > 0 || detailsLoaded) && <p className="text-sm font-medium text-graphite-700">
                    {deviations.length ? deviations.join(' · ') : 'Inga avvikelser'}
                  </p>}
                  {expandedId === lock.id && (
                    <div id={`approval-mobile-${lock.id}`} className="min-w-0 basis-full border-t border-graphite-200 pt-4">
                      {detailsPanel(lock, 'mobile')}
                    </div>
                  )}
                </DataRow>
              ))}
            </DataList>
          </div>
          <div className="hidden md:block">
          <DataTable label="Veckor som väntar på attest">
            <table className="min-w-[960px] w-full text-sm">
              <thead className="table-head">
                <tr>
                  <th className="px-3 py-2">Anställd</th>
                  <th className="px-3 py-2">Vecka</th>
                  {weekdayLabels.map((day) => <th key={day} className="px-3 py-2 text-center">{day}</th>)}
                  <th className="px-3 py-2 text-right">Totalt</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Avvikelser</th>
                  <th className="px-3 py-2 text-right">Åtgärd</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ lock, weekStart, dayHours, detailsLoaded, deviations }) => (
                  <Fragment key={lock.id}>
                    <tr className="approval-row border-b border-graphite-100 align-middle">
                      <td className="px-3 py-3">
                        <button type="button" onClick={() => toggleLock(lock)} data-week-review aria-expanded={expandedId === lock.id}
                          aria-controls={`approval-details-${lock.id}`} className="approval-person flex min-h-11 items-center gap-2 text-left font-semibold text-graphite-950">
                          <IdentityMark name={lock.user?.name || '?'} identity={lock.userId} person />
                          <span className="approval-name">{lock.user?.name}</span>
                          <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 motion-safe:transition-transform ${expandedId === lock.id ? 'rotate-180' : ''}`} />
                        </button>
                        <p className="text-xs text-graphite-500">{lock.user?.email}</p>
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-medium text-graphite-950">v{format(weekStart, 'w', { locale: sv })}</p>
                        <p className="text-xs text-graphite-500">{format(weekStart, 'd/M')} - {format(addDays(weekStart, 6), 'd/M')}</p>
                      </td>
                      {dayHours.map((day) => (
                        <td key={toDateInputValue(day.date)} className="px-2 py-3 text-center">
                          <div className={`border-y px-2 py-1.5 ${day.missing ? 'border-amber-200 bg-amber-50 text-amber-800' : !day.hours ? 'border-graphite-100 text-graphite-500' : day.hours > 10 ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-graphite-100 text-graphite-900'}`}>
                            <p className="font-semibold">{day.missing ? 'Saknas' : day.hours == null ? '–' : formatHours(day.hours)}</p>
                          </div>
                        </td>
                      ))}
                      <td className="px-3 py-3 text-right font-semibold text-graphite-950">{formatHours(lock.totalHours)}</td>
                      <td className="px-3 py-3"><StatusBadge label="Väntar" tone="yellow" /></td>
                      <td className="px-3 py-3">
                        {lock.allowIncompleteWeekApproval && <p className="mb-1 text-xs text-graphite-600">Full vecka krävs inte</p>}
                        {deviations.length ? (
                          <div className="flex flex-wrap gap-1">
                            {deviations.slice(0, 2).map((deviation) => <StatusBadge key={deviation} label={deviation} tone="red" />)}
                          </div>
                        ) : detailsLoaded ? (
                          <StatusBadge label="OK" tone="green" />
                        ) : (
                          <StatusBadge label="Granska" tone="slate" />
                        )}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <div className="flex flex-col items-end gap-1">
                          <button
                            onClick={() => beginDecision('approve')}
                            disabled={Boolean(decision) || decisionMutation.isPending || !detailsLoaded || Boolean(approvalBlock)}
                            className="btn-success disabled:cursor-not-allowed disabled:opacity-50"
                            title={!detailsLoaded ? 'Öppna veckan och granska tidraderna innan du godkänner' : approvalBlock?.reason || (selfApproval ? 'Godkänn din egen vecka. Självattesten loggas.' : 'Godkänn vecka')}
                          >
                            <CheckCircle className="h-4 w-4" />
                            {!detailsLoaded ? 'Granska först' : approvalBlock?.label || (selfApproval ? 'Godkänn egen' : 'Godkänn')}
                          </button>
                          {detailsLoaded && approvalBlock && <span className="max-w-40 text-xs leading-4 text-graphite-600">{approvalBlock.reason}</span>}
                        </div>
                      </td>
                    </tr>
                    {expandedId === lock.id && (
                      <tr className="border-b border-graphite-200 bg-graphite-50">
                        <td id={`approval-details-${lock.id}`} colSpan={13} className="px-3 py-4">
                          {detailsPanel(lock, 'desktop')}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </DataTable>
          </div>
          </>
        )}
      </TaskSection>

      {processedLocks.length > 0 && (
        <TaskSection title="Senaste historik">
          <DataList>
            {processedLocks.slice(0, 12).map((lock) => (
              <DataRow key={lock.id} className="min-h-0 flex-wrap">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-graphite-950">{lock.user?.name}</p>
                    <p className="text-sm text-graphite-500">Vecka {format(parseDateOnlyLocal(lock.weekStartDate), 'w', { locale: sv })} · {formatHours(lock.totalHours)}{lock.reviewedAt ? ` · Granskad ${format(parseDateOnlyLocal(lock.reviewedAt), 'd/M')}` : ''}</p>
                    {lock.comment && <p className="mt-1 text-sm text-graphite-600">{lock.comment}</p>}
                  </div>
                  <StatusBadge label={lock.status === 'APPROVED' ? 'Godkänd' : lock.status === 'DRAFT' ? 'Upplåst' : 'Nekad'} tone={lock.status === 'APPROVED' ? 'green' : lock.status === 'DRAFT' ? 'gray' : 'red'} />
                </div>
                {lock.status !== 'DRAFT' && <button type="button" onClick={() => setUnlockCandidate(lock)} disabled={unlockMutation.isPending} className="btn-secondary">
                  <Unlock className="h-4 w-4" />
                  Öppna vecka
                </button>}
              </DataRow>
            ))}
          </DataList>
        </TaskSection>
      )}
      <ConfirmDialog
        open={Boolean(approvalCandidate && currentDecision)}
        onClose={() => setDecision(null)}
        onConfirm={submitDecision}
        title={approvalIsOwnWeek ? 'Attestera din egen vecka' : 'Godkänn vecka'}
        description={approvalCandidate ? approvalIsOwnWeek
          ? `Du attesterar din egen vecka med ${formatHours(approvalCandidate.totalHours)} rapporterad tid. Självattesten sparas i auditloggen.`
          : `Godkänn ${approvalCandidate.user?.name || 'den här personen'}s vecka med ${formatHours(approvalCandidate.totalHours)} rapporterad tid?`
          : undefined}
        confirmLabel={approvalIsOwnWeek ? 'Attestera egen vecka' : 'Godkänn vecka'}
        confirmVariant="success"
        consequence="Godkännandet loggas. Veckan kan öppnas igen om tiden behöver rättas."
        isLoading={decisionMutation.isPending}
      />
      <ConfirmDialog
        open={Boolean(unlockCandidate)}
        onClose={() => setUnlockCandidate(null)}
        onConfirm={() => unlockCandidate && unlockMutation.mutate(unlockCandidate.id)}
        title="Öppna vecka för ändring"
        description={unlockCandidate ? `Öppna vecka ${format(parseDateOnlyLocal(unlockCandidate.weekStartDate), 'w', { locale: sv })} för ${unlockCandidate.user?.name || 'medarbetaren'}? Godkännande eller nekande tas bort och tidraderna blir utkast igen.` : undefined}
        confirmLabel="Öppna vecka"
        confirmVariant="primary"
        isLoading={unlockMutation.isPending}
      />
      <ConfirmDialog
        open={Boolean(deleteCandidate)}
        onClose={() => setDeleteCandidate(null)}
        onConfirm={() => deleteCandidate && deleteEntryMutation.mutate(deleteCandidate)}
        title="Ta bort tidraden?"
        description={deleteCandidate ? `${format(parseDateOnlyLocal(deleteCandidate.date), 'd MMMM', { locale: sv })} · ${deleteCandidate.project?.name || 'Intern tid'} · ${formatHours(deleteCandidate.hours)}` : undefined}
        confirmLabel="Ta bort tidrad"
        consequence="Tidraden tas bort ur den inskickade veckan. Kontrollera därefter att veckans summa fortfarande är korrekt."
        isLoading={deleteEntryMutation.isPending}
      />
    </AppShell>
  );
}

function renderWeekDetails({
  lock,
  layout,
  entries,
  isLoading,
  isError,
  error,
  onRetry,
  rejecting,
  rejectComment,
  setRejectComment,
  onStartReject,
  onCancelReject,
  onReject,
  decisionPending,
  canReject,
  deleteEntryMutation,
  onDeleteEntry,
  approvalBlock,
  selfApproval,
  onApprove,
}: {
  lock: WeekLock;
  layout: 'mobile' | 'desktop';
  entries: TimeEntry[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  rejecting: boolean;
  rejectComment: string;
  setRejectComment: (value: string) => void;
  onStartReject: () => void;
  onCancelReject: () => void;
  onReject: () => void;
  decisionPending: boolean;
  canReject: boolean;
  deleteEntryMutation: any;
  onDeleteEntry: (entry: TimeEntry) => void;
  approvalBlock: ApprovalBlock | null;
  selfApproval: boolean;
  onApprove: () => void;
}) {
  if (isLoading) return <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-graphite-500" /></div>;
  if (isError) {
    return (
      <QueryError
        title="Tidraderna kunde inte hämtas"
        description={error instanceof Error ? error.message : 'Kontrollera anslutningen och försök igen. Veckan kan inte attesteras förrän tidraderna visas.'}
        onRetry={onRetry}
      />
    );
  }

  const back = `/approval?${approvalParams(lock)}`;
  const commentId = `reject-comment-${layout}-${lock.id}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading title={`Tidrader för ${lock.user?.name}`} help="Rätta datum, projekt eller timmar. Du kan också ta bort felaktiga rader." />
        <Link to={`/time-entry?${new URLSearchParams({ date: toDateInputValue(lock.weekStartDate), userId: lock.userId, return: back })}`} className="btn-secondary inline-flex">
          <Plus className="h-4 w-4" />
          Lägg till tid
        </Link>
      </div>

      {!entries.length ? (
        <EmptyState title="Inga tidrader för veckan" />
      ) : (
        <DataList>
          {entries.map((entry) => (
            <DataRow key={entry.id} className="grid min-h-0 grid-cols-1 text-sm lg:grid-cols-[1fr_auto] lg:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-graphite-950">{format(parseDateOnlyLocal(entry.date), 'EEE d/M', { locale: sv })}</span>
                  {missingProject(entry) && <StatusBadge label="Saknar projekt" tone="yellow" />}
                  {!entry.activityId && <StatusBadge label="Saknar aktivitet" tone="red" />}
                </div>
                <p className="mt-1 truncate font-semibold text-graphite-950">{entry.project?.name || (entry.activity?.category === 'ABSENCE' ? 'Frånvaro' : 'Intern tid')}</p>
                <p className="text-sm text-graphite-500">{entry.activity?.name || 'Aktivitet saknas'} · {entry.note || 'Ingen kommentar'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-2 font-semibold text-graphite-950">{formatHours(entry.hours)}</span>
                <Link to={`/time-entry?${new URLSearchParams({ id: entry.id, return: back })}`} className="btn-secondary inline-flex">
                  <PencilLine className="h-4 w-4" />
                  Ändra
                </Link>
                <button type="button" onClick={() => onDeleteEntry(entry)} disabled={deleteEntryMutation.isPending}
                  className="btn-secondary inline-flex !text-rose-700 hover:!border-rose-200 hover:!bg-rose-50">
                  <Trash2 className="h-4 w-4" />
                  <span className="max-[375px]:sr-only">Ta bort</span>
                </button>
              </div>
            </DataRow>
          ))}
        </DataList>
      )}

      {rejecting ? (
        <div className="border-y border-rose-200 bg-rose-50 p-3">
          <label htmlFor={commentId} className="label">Anledning till nekande</label>
          <textarea id={commentId} value={rejectComment} onChange={(event) => setRejectComment(event.target.value)} placeholder="Beskriv vad som behöver rättas" className="input" rows={2} />
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={onCancelReject} disabled={decisionPending} className="btn-secondary flex-1">Avbryt</button>
            <button type="button" onClick={onReject} disabled={!canReject || !rejectComment.trim() || decisionPending} className="btn-danger flex-1">
              <XCircle className="h-4 w-4" />
              Neka vecka
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onApprove} disabled={decisionPending || Boolean(approvalBlock)} className="btn-success"
            title={approvalBlock?.reason || (selfApproval ? 'Godkänn din egen vecka. Självattesten loggas.' : 'Godkänn vecka')}>
            <CheckCircle className="h-4 w-4" />
            {approvalBlock?.label || (selfApproval ? 'Godkänn egen vecka' : 'Godkänn vecka')}
          </button>
          <button type="button" onClick={onStartReject} disabled={decisionPending || !canReject} className="btn-secondary">
            <XCircle className="h-4 w-4" />
            Neka eller skicka tillbaka
          </button>
        </div>
      )}
      {approvalBlock && <p className="mt-2 text-sm leading-5 text-graphite-600">{approvalBlock.reason}</p>}
    </div>
  );
}

function getLockDeviations(lock: WeekLock, entries: TimeEntry[], hasDetails: boolean) {
  const deviations: string[] = [];
  if (!lock.allowIncompleteWeekApproval && (lock.missingRequiredWeekdays?.length || 0) > 0) deviations.push('Vecka ej komplett');
  if ((lock.totalHours || 0) === 0) deviations.push('Saknar tid');
  if ((lock.totalHours || 0) > 50) deviations.push('Hög vecka');
  if (!hasDetails) return deviations;

  if (!entries.length) return [...deviations, 'Inga tidrader att granska'];
  const dayTotals = new Map<string, number>();
  entries.forEach((entry) => {
    const key = toDateInputValue(entry.date);
    dayTotals.set(key, (dayTotals.get(key) || 0) + entry.hours);
    if (!entry.activityId) deviations.push('Saknar aktivitet');
    if (missingProject(entry)) deviations.push('Saknar projekt');
  });
  if (Array.from(dayTotals.values()).some((hours) => hours > 10)) deviations.push('Över 10 h/dag');
  if (Array.from(new Set(deviations)).length !== deviations.length) return Array.from(new Set(deviations));
  return deviations;
}
