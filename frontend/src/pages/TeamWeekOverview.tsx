import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { addDays, addWeeks, format, startOfWeek, subWeeks } from 'date-fns';
import { sv } from 'date-fns/locale';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileCheck2,
  Search,
  UserX,
} from 'lucide-react';
import { timeEntriesApi } from '../services/api';
import type { TeamWeekAttentionStatus, TeamWeekSummaryDay, TeamWeekSummaryUser } from '../types';
import { AppShell, EmptyState, PageHeader, StatusBadge, TaskSection } from '../components/ui/design';
import { formatDate, formatHours, parseDateOnlyLocal } from '../utils/format';
import { todayInStockholm, validDateKey } from '../utils/timeLinks';
import { QueryError } from '../components/ui/QueryError';
import { HelpHeading } from '../components/ui/HelpHeading';
import { IdentityMark } from '../components/ui/IdentityMark';

const weekStatusLabel: Record<string, string> = {
  DRAFT: 'Ej inskickad',
  SUBMITTED: 'Väntar attest',
  APPROVED: 'Godkänd',
  REJECTED: 'Nekad',
};

const attentionMeta: Record<TeamWeekAttentionStatus, { label: string; tone: 'green' | 'yellow' | 'red' | 'blue' | 'gray' }> = {
  OK: { label: 'I fas', tone: 'green' },
  MISSING: { label: 'Saknar tid', tone: 'red' },
  DEVIATION: { label: 'Avvikelse', tone: 'yellow' },
  PENDING: { label: 'Väntar attest', tone: 'blue' },
  APPROVED: { label: 'Godkänd', tone: 'green' },
  REJECTED: { label: 'Nekad', tone: 'red' },
};

const dayClass: Record<string, string> = {
  REPORTED: 'text-graphite-900',
  APPROVED: 'text-graphite-700',
  MISSING: 'text-rose-800',
  DEVIATION: 'text-amber-800',
  EMPTY: 'text-graphite-500',
  OFF: 'text-graphite-500',
  FUTURE: 'text-graphite-500',
};

const filterTabs = [
  { id: 'needs-action', label: 'Behöver åtgärd' },
  { id: 'missing', label: 'Ej rapporterat' },
  { id: 'pending', label: 'Väntar attest' },
  { id: 'deviation', label: 'Avvikelser' },
  { id: 'all', label: 'Alla' },
] as const;

type FilterId = typeof filterTabs[number]['id'];

// The most urgent badge is not the only filter a week can belong to.
function matchesFilter(user: TeamWeekSummaryUser, filter: FilterId) {
  if (filter === 'all') return true;
  if (user.status === 'APPROVED') return false;
  switch (filter) {
    case 'pending': return user.status === 'SUBMITTED';
    case 'missing': return user.missingDays.length > 0;
    case 'deviation': return user.status === 'REJECTED' || (user.hasDeviation ?? user.attentionStatus === 'DEVIATION');
    case 'needs-action': return user.needsAction || user.status === 'SUBMITTED' || user.status === 'REJECTED';
  }
}

function teamWeekParams(weekStart: string, userId: string, day: string | null) {
  const params = new URLSearchParams({ date: weekStart, userId });
  if (day) params.set('day', day);
  return params;
}

const isWeekend = (date: string) => [0, 6].includes(parseDateOnlyLocal(date).getDay());

export default function TeamWeekOverview() {
  const [searchParams, setSearchParams] = useSearchParams();
  const dateParam = searchParams.get('date');
  const selectedDate = parseDateOnlyLocal(dateParam && validDateKey(dateParam) ? dateParam : todayInStockholm());
  const returnUser = searchParams.get('userId');
  const returnDay = searchParams.get('day');
  const [search, setSearch] = useState('');
  // A saved day can remove the person from "Behöver åtgärd".
  const [activeFilter, setActiveFilter] = useState<FilterId>(returnUser ? 'all' : 'needs-action');
  const [expandedUsers, setExpandedUsers] = useState<Record<string, boolean>>(() => returnUser ? { [returnUser]: true } : {});
  const [showWeekend, setShowWeekend] = useState(() => !!returnDay && validDateKey(returnDay) && isWeekend(returnDay));
  const scrollToUser = useRef(returnUser);

  const weekStart = startOfWeek(selectedDate, { weekStartsOn: 1 });
  const weekStartStr = format(weekStart, 'yyyy-MM-dd');

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['team-week-summary', weekStartStr],
    queryFn: () => timeEntriesApi.getTeamWeekSummary(weekStartStr),
  });

  const sortedUsers = useMemo(() => {
    const users = data?.users || [];
    const priority: Record<string, number> = {
      MISSING: 0,
      REJECTED: 1,
      DEVIATION: 2,
      PENDING: 3,
      OK: 4,
      APPROVED: 5,
    };

    return [...users].sort((a, b) => {
      const aPriority = priority[a.attentionStatus || 'OK'] ?? 6;
      const bPriority = priority[b.attentionStatus || 'OK'] ?? 6;
      if (aPriority !== bPriority) return aPriority - bPriority;
      return a.userName.localeCompare(b.userName, 'sv');
    });
  }, [data?.users]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = !q ? sortedUsers : sortedUsers.filter(user =>
      user.userName.toLowerCase().includes(q) ||
      user.projects.some(project => `${project.projectCode} ${project.projectName}`.toLowerCase().includes(q))
    );
    return filterTabs.map(tab => ({ ...tab, users: matches.filter(user => matchesFilter(user, tab.id)) }));
  }, [search, sortedUsers]);
  const filteredUsers = groups.find(tab => tab.id === activeFilter)!.users;

  useEffect(() => {
    if (!scrollToUser.current || !filteredUsers.length) return;
    const row = document.getElementById(`team-week-${scrollToUser.current}`)?.closest('article');
    const day = row?.querySelector('.team-week-day[aria-pressed="true"]');
    (day || row)?.scrollIntoView({ block: 'center', inline: 'nearest' });
    scrollToUser.current = null;
  }, [filteredUsers]);

  const navigateWeek = (dir: 'prev' | 'next') => {
    const nextDate = dir === 'prev' ? subWeeks(weekStart, 1) : addWeeks(weekStart, 1);
    setSearchParams({ date: format(nextDate, 'yyyy-MM-dd') });
    setExpandedUsers({});
  };

  const selectRow = (userId: string, expanded: boolean, day: string | null) => {
    setExpandedUsers(prev => ({ ...prev, [userId]: expanded }));
    setSearchParams(expanded ? teamWeekParams(weekStartStr, userId, day) : { date: weekStartStr }, { replace: true });
  };

  return (
    <AppShell>
      <PageHeader
        title="Teamvecka"
        help="Här ser du teamets tid, avvikelser och attest för den valda veckan."
        action={
          <div className="flex items-center gap-2">
            <button onClick={() => navigateWeek('prev')} className="btn-secondary px-3" type="button" aria-label="Föregående vecka">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="px-1 py-1 text-center">
              <p className="text-sm font-semibold text-graphite-950">Vecka {format(weekStart, 'w', { locale: sv })}</p>
              <p className="text-xs text-graphite-500">{format(weekStart, weekStart.getFullYear() !== addDays(weekStart, 6).getFullYear() ? 'd MMM yyyy' : 'd MMM', { locale: sv })} – {format(addDays(weekStart, 6), 'd MMM yyyy', { locale: sv })}</p>
            </div>
            <button onClick={() => navigateWeek('next')} className="btn-secondary px-3" type="button" aria-label="Nästa vecka">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        }
      />

      <TaskSection className="team-week-section space-y-4">
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <HelpHeading title="Rapporteringskontroll" help="Vardagar till och med idag ska ha tid, utom för personer med undantag. En person kan visas i flera filter och räknas en gång per filter." />
            {data && !isError && <p className="text-sm text-graphite-600">Hela teamet <strong className="tabular-nums text-graphite-950">{formatHours(data.totals.totalHours)}</strong></p>}
          </div>

          <div className="relative w-full xl:w-80">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <label htmlFor="team-week-search" className="sr-only">Sök medarbetare eller projekt</label>
            <input
              id="team-week-search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Sök anställd eller projekt..."
              className="input pl-9"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center" role="group" aria-label="Filtrera teamveckan">
          {groups.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveFilter(tab.id)}
              aria-label={tab.label}
              aria-describedby={data && !isError ? `team-count-${tab.id}` : undefined}
              aria-pressed={activeFilter === tab.id}
              className={`flex min-h-11 min-w-11 items-center justify-between gap-1.5 rounded-lg border px-2 py-1 text-left text-[13px] font-medium motion-safe:transition-colors sm:px-3 ${
                activeFilter === tab.id ? 'border-primary-600 bg-primary-50 font-semibold text-primary-800' : 'border-graphite-200 text-graphite-700 hover:border-primary-300 hover:bg-primary-50'
              }`}
            >
              {tab.label}
              {data && !isError && <span id={`team-count-${tab.id}`} className={`min-w-6 rounded-full px-1.5 py-0.5 text-center text-xs font-semibold tabular-nums ${activeFilter === tab.id ? 'bg-primary-700 text-white' : 'bg-graphite-100 text-graphite-700'}`}>
                {tab.users.length}<span className="sr-only">{tab.users.length === 1 ? ' person' : ' personer'}</span>
              </span>}
            </button>
          ))}
          <button type="button" className="ml-auto min-h-11 px-2 text-xs font-medium text-graphite-600 hover:text-primary-800" aria-pressed={showWeekend} onClick={() => {
            if (showWeekend && returnUser && returnDay && isWeekend(returnDay)) selectRow(returnUser, true, null);
            setShowWeekend(value => !value);
          }}>{showWeekend ? 'Dölj helg' : 'Visa helg'}</button>
        </div>

        {isLoading ? (
          <div className="grid gap-3">
            {[1, 2, 3].map((item) => (
              <div key={item} className="h-20 animate-pulse border-y border-graphite-100 bg-graphite-50" />
            ))}
          </div>
        ) : isError ? (
          <QueryError title="Kunde inte hämta teamveckan" onRetry={() => void refetch()} />
        ) : !data?.users?.length ? (
          <EmptyState title="Inga anställda hittades" description="När aktiva användare finns i bolaget visas deras vecka här." />
        ) : !filteredUsers.length ? (
          <EmptyState title="Inga träffar" description="Testa ett annat filter eller sök på namn/projekt." />
        ) : (
          <div className={`team-week-list ${showWeekend ? 'team-week-seven' : ''}`}>
            <div className="team-week-columns" aria-hidden="true"><span>Medarbetare</span><div className="team-week-days">{Array.from({ length: showWeekend ? 7 : 5 }, (_, index) => <span key={index}>{format(addDays(weekStart, index), 'EEE d', { locale: sv })}</span>)}</div><span className="text-right">Totalt</span><span /></div>
            {filteredUsers.map((user) => (
              <TeamWeekUserRow
                key={`${weekStartStr}-${user.userId}`}
                user={user}
                expanded={expandedUsers[user.userId] ?? user.userId === returnUser}
                initialDay={user.userId === returnUser ? returnDay : null}
                onSelect={(expanded, day) => selectRow(user.userId, expanded, day)}
                weekStart={weekStartStr}
                showWeekend={showWeekend}
              />
            ))}
          </div>
        )}
      </TaskSection>
    </AppShell>
  );
}

function TeamWeekUserRow({
  user,
  expanded,
  initialDay,
  onSelect,
  weekStart,
  showWeekend,
}: {
  user: TeamWeekSummaryUser;
  expanded: boolean;
  initialDay: string | null;
  onSelect: (expanded: boolean, day: string | null) => void;
  weekStart: string;
  showWeekend: boolean;
}) {
  const [selectedDay, setSelectedDay] = useState(() => user.days.some(day => day.date === initialDay) ? initialDay : null);
  useEffect(() => {
    if (!showWeekend) setSelectedDay(day => day && isWeekend(day) ? null : day);
  }, [showWeekend]);
  const { data: weekDetails, isLoading: detailsLoading, isError: detailsFailed, refetch: refetchDetails } = useQuery({
    queryKey: ['week', weekStart, user.userId],
    queryFn: () => timeEntriesApi.getWeek(weekStart, user.userId),
    enabled: expanded,
  });
  const attention = attentionMeta[user.attentionStatus || 'OK'] || attentionMeta.OK;
  const missingDays = user.missingDays || [];
  const missingText = user.allowIncompleteWeekApproval ? 'Full vecka krävs inte' : missingDays.length
    ? missingDays.length === 1 ? '1 saknad dag' : `${missingDays.length} saknade dagar`
    : 'Inga saknade vardagar';

  // The summary contains only recent rows. Day details require the complete week.
  const weekEntries = weekDetails?.entries || [];
  const entries = selectedDay ? weekEntries.filter((entry) => formatDate(entry.date) === selectedDay) : weekEntries;
  const weekendHours = user.days.filter(day => isWeekend(day.date)).reduce((sum, day) => sum + day.hours, 0);
  const visibleDays = user.days.filter(day => showWeekend || !isWeekend(day.date));
  const selectDay = (day: string | null, open = true) => { setSelectedDay(day); onSelect(open, day); };
  const toggleAll = () => selectDay(null, !expanded);

  return (
    <article className={`team-week-person ${expanded ? 'team-week-person-open' : ''}`}>
      <div className="team-week-row">
        <button type="button" onClick={toggleAll} aria-expanded={expanded} aria-controls={`team-week-${user.userId}`} className="team-week-name" aria-label={`${expanded ? 'Dölj' : 'Visa'} vecka för ${user.userName}`}>
          <IdentityMark name={user.userName} identity={user.userId} person />
          <span className="team-week-identity min-w-0">
            <span className="team-week-label block text-sm font-semibold text-graphite-950 [overflow-wrap:anywhere]">{user.userName}</span>
            <span className="mt-1 block"><StatusBadge label={attention.label} tone={attention.tone} quiet={user.attentionStatus === 'OK' || user.attentionStatus === 'APPROVED'} /></span>
          </span>
        </button>
        <div className="team-week-days">
          {visibleDays.map((day) => <DayCell key={day.date} day={day} userName={user.userName} selected={expanded && selectedDay === day.date} onSelect={() => selectDay(day.date)} />)}
        </div>
        <div className="team-week-total"><span className="text-sm font-semibold tabular-nums text-graphite-950">{formatHours(user.totalHours)}</span>{!showWeekend && weekendHours > 0 && <span className="mt-1 block text-[11px] text-graphite-500">varav {formatHours(weekendHours)} helg</span>}</div>
        <button type="button" onClick={toggleAll} aria-expanded={expanded} aria-controls={`team-week-${user.userId}`} className="team-week-expand icon-button border-0 bg-transparent" aria-label={`${expanded ? 'Dölj' : 'Visa'} detaljer för ${user.userName}`}><ChevronDown size={16} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} /></button>
      </div>

      {expanded && (
        <div id={`team-week-${user.userId}`} className="team-week-detail space-y-4 border-t border-primary-100 bg-primary-50/40 px-4 pb-4 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-graphite-600"><p>{weekStatusLabel[user.status] || user.status} · {missingText}</p>{selectedDay && <button type="button" className="min-h-11 px-2 font-medium text-primary-800" onClick={() => selectDay(null)}>Visa hela veckan</button>}</div>
          <ActionPanel user={user} weekStart={weekStart} selectedDay={selectedDay} />

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="table-wrap overflow-x-auto" role="region" aria-label={`Projektfördelning för ${user.userName}`} tabIndex={0}>
              <p className="border-b border-graphite-200 px-3 py-3 text-xs font-semibold">Projektfördelning · hela veckan</p>
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="table-head">
                    <th className="px-3 py-2">Projekt</th>
                    <th className="px-3 py-2">Kod</th>
                    <th className="px-3 py-2 text-right">Timmar</th>
                  </tr>
                </thead>
                <tbody>
                  {(user.projects || []).length === 0 ? (
                    <tr>
                      <td colSpan={3} className="px-3 py-3 text-slate-500">Ingen projektrad för veckan.</td>
                    </tr>
                  ) : (
                    user.projects.map((project) => (
                      <tr key={`${user.userId}-${project.projectId || project.projectCode}`} className="border-t border-slate-100">
                        <td className="px-3 py-2 font-medium text-slate-900">{project.projectName}</td>
                        <td className="px-3 py-2 text-slate-600">{project.projectCode}</td>
                        <td className="px-3 py-2 text-right text-slate-800">{formatHours(project.hours)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="table-wrap overflow-x-auto" role="region" aria-label={`Tidrader för ${user.userName}`} tabIndex={0}>
              <p className="border-b border-graphite-200 px-3 py-3 text-xs font-semibold">Tidrader · {selectedDay ? formatDate(selectedDay) : 'hela veckan'}</p>
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="table-head">
                    <th className="px-3 py-2">Datum</th>
                    <th className="px-3 py-2">Projekt</th>
                    <th className="px-3 py-2">Aktivitet</th>
                    <th className="px-3 py-2 text-right">Timmar</th>
                  </tr>
                </thead>
                <tbody>
                  {detailsLoading ? (
                    <tr><td colSpan={4} className="px-3 py-4 text-graphite-500" role="status">Hämtar veckans tidrader...</td></tr>
                  ) : detailsFailed ? (
                    <tr><td colSpan={4} className="p-3"><QueryError title="Kunde inte hämta tidraderna" onRetry={() => refetchDetails()} /></td></tr>
                  ) : entries.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-3 text-slate-500">{selectedDay ? 'Inga tidrader för dagen.' : 'Inga tidrader för veckan.'}</td>
                    </tr>
                  ) : (
                    entries.map((entry) => (
                      <tr key={entry.id} className="border-t border-slate-100">
                        <td className="px-3 py-2 text-slate-700">{formatDate(entry.date)}</td>
                        <td className="px-3 py-2 font-medium text-slate-900">{entry.project?.name || (entry.activity?.category === 'ABSENCE' ? 'Frånvaro' : 'Intern tid')}</td>
                        <td className="px-3 py-2 text-slate-600">{entry.activity?.name || '-'}</td>
                        <td className="px-3 py-2 text-right text-slate-800">{formatHours(entry.hours)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function DayCell({ day, userName, selected, onSelect }: { day: TeamWeekSummaryDay; userName: string; selected: boolean; onSelect: () => void }) {
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected}
      aria-label={`${userName}, ${day.dayName} ${day.date}, ${formatHours(day.hours)}${day.warnings.length ? `, ${day.warnings.join(', ')}` : ''}`}
      title={`${day.dayName} ${day.date}: ${formatHours(day.hours)}${day.warnings.length ? ` - ${day.warnings.join(', ')}` : ''}`}
      className={`team-week-day ${selected ? 'team-week-day-selected' : ''} ${dayClass[day.status] || dayClass.EMPTY}`}
    >
      <span className="team-week-day-label">{day.dayName}</span>
      <span className="text-[13px] font-medium tabular-nums">{day.hours > 0 ? formatHours(day.hours) : day.expected ? '0 h' : '–'}</span>
      {(day.status === 'MISSING' || day.status === 'DEVIATION') && <span className="text-[10px]">{day.status === 'MISSING' ? 'Saknas' : 'Avvikelse'}</span>}
    </button>
  );
}

function ActionPanel({ user, weekStart, selectedDay }: { user: TeamWeekSummaryUser; weekStart: string; selectedDay: string | null }) {
  if (user.attentionStatus === 'APPROVED') {
    return (
      <div className="flex items-center gap-2 border-y border-graphite-200 bg-white px-4 py-3 text-sm text-graphite-600">
        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
        Veckan är godkänd och behöver ingen åtgärd.
      </div>
    );
  }

  const warnings = Array.from(new Set([
    ...(user.missingDays || []).map((date) => `Saknar tid ${formatDate(date)}`),
    ...(user.deviations || []).map((deviation) => deviation.date ? `${deviation.type} ${formatDate(deviation.date)}` : deviation.type),
  ]));
  const attention = user.status === 'REJECTED' || warnings.length > 0;

  return (
    <div className="grid gap-3 border-y border-graphite-200 bg-white px-4 py-3 lg:grid-cols-[1fr_auto] lg:items-center">
      <div>
        <div className="flex items-center gap-2">
          {user.attentionStatus === 'MISSING' ? <UserX className="h-4 w-4 text-rose-600" />
            : attention ? <AlertTriangle className="h-4 w-4 text-amber-600" /> : <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
          <p className="font-semibold text-slate-900">
            {user.status === 'REJECTED' ? 'Veckan behöver rättas' : attention ? 'Följ upp den här personen' : 'Inga avvikelser hittades'}
          </p>
        </div>
        {warnings.length > 0 && <p className="mt-1 text-sm text-slate-500">{warnings.join(' · ')}</p>}
      </div>

      <div className="flex flex-wrap gap-2">
        {user.status === 'SUBMITTED' && (
          <Link to={`/approval?${teamWeekParams(weekStart, user.userId, null)}`} className="btn-primary">
            <FileCheck2 className="h-4 w-4" />
            Attestera
          </Link>
        )}
        <Link to={`/time-entry?${new URLSearchParams({
          userId: user.userId,
          date: selectedDay || weekStart,
          return: `/team-week?${teamWeekParams(weekStart, user.userId, selectedDay)}`,
        })}`} className="btn-secondary">
          <Clock className="h-4 w-4" />
          Öppna tid
        </Link>
      </div>
    </div>
  );
}
