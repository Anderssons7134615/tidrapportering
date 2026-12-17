import { useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { AlertCircle, ArrowRight, CheckCircle2, ChevronDown } from 'lucide-react';
import { formatHours, parseDateOnlyLocal } from '../utils/format';
import { IdentityMark } from './ui/IdentityMark';
import { HelpHeading } from './ui/HelpHeading';
import type { OpenTime, PayrollReviewRow, ReviewWeek } from '../utils/payrollReview';

function reasons(open: OpenTime, missingDays: number) {
  return [
    open.submitted > 0 && `${formatHours(open.submitted)} väntar på attest`,
    open.rejected > 0 && `${formatHours(open.rejected)} behöver rättas`,
    open.draft > 0 && `${formatHours(open.draft)} i utkast`,
    open.other > 0 && `${formatHours(open.other)} ej attesterat`,
    missingDays > 0 && `${missingDays} ${missingDays === 1 ? 'vardag' : 'vardagar'} utan tid`,
  ].filter(Boolean).join(' · ');
}

function weekLink(row: PayrollReviewRow, week: ReviewWeek) {
  return `/week?${new URLSearchParams({ date: week.start, userId: row.user.id })}`;
}

const actionStyle = 'payroll-action flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded py-1 text-left hover:bg-graphite-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600';
const linkStyle = 'inline-flex items-center gap-1 font-semibold text-primary-800 underline underline-offset-4';

function ReviewRow({ row, compare }: { row: PayrollReviewRow; compare: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { user, approved, reported, weeks, open, missingDays, needsReview } = row;
  const message = !compare ? (approved ? 'Attesterad tid finns' : 'Saknar attesterad tid')
    : !reported ? 'Ingen tid rapporterad'
      : needsReview ? reasons(open, missingDays) : 'All rapporterad tid attesterad';
  const tone = !reported || open.rejected ? 'text-rose-800'
    : needsReview ? 'text-amber-900' : compare ? 'text-emerald-800' : 'text-graphite-700';
  const status = (
    <span className={`inline-flex items-start gap-2 font-medium ${tone}`}>
      {needsReview ? <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        : compare && <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />}
      {message}
    </span>
  );
  return (
    <tbody className="block border-b border-graphite-200 bg-white lg:table-row-group">
      <tr className="payroll-person grid grid-cols-2 items-center gap-2 px-3 py-3 lg:table-row">
        <th scope="row" className="col-span-2 text-left font-semibold text-graphite-950 [overflow-wrap:anywhere] lg:px-3 lg:py-3">
          <span className="flex items-center gap-2.5">
            <IdentityMark name={user.name} identity={user.id} person />
            <span>
              {user.name}
              {!user.active && <span className="block text-xs font-normal text-graphite-600">Inaktiv</span>}
              {compare && user.active && user.allowIncompleteWeekApproval &&
                <span className="block text-xs font-normal text-graphite-600">Full vecka krävs inte</span>}
            </span>
          </span>
        </th>
        {compare && <td className="tabular-nums lg:px-3 lg:text-right">
          <span className="block text-xs text-graphite-600 lg:hidden">Rapporterat</span>
          {formatHours(reported)}
        </td>}
        <td className="font-semibold tabular-nums lg:px-3 lg:text-right">
          <span className="block text-xs font-normal text-graphite-600 lg:hidden">Attesterat</span>
          {formatHours(approved)}
        </td>
        <td className="col-span-2 lg:pl-5 lg:pr-3">
          {!weeks.length ? status : weeks.length === 1 ? (
            <Link to={weekLink(row, weeks[0])} className={actionStyle}>
              {status}
              <span className={linkStyle}>
                <span className="sr-only">Öppna {user.name}, </span>
                Vecka {format(parseDateOnlyLocal(weeks[0].start), 'I')}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </span>
            </Link>
          ) : (
            <button type="button" className={actionStyle} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {status}
              <span className={linkStyle}>
                <span className="sr-only">{expanded ? 'Dölj' : 'Visa'} för {user.name}, </span>
                {weeks.length} veckor
                <ChevronDown className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
              </span>
            </button>
          )}
        </td>
      </tr>
      {expanded && weeks.length > 1 && (
        <tr className="block bg-graphite-50 lg:table-row">
          <td colSpan={4} className="block divide-y divide-graphite-200 px-3 lg:table-cell">
            {weeks.map(week => (
              <Link key={week.start} to={weekLink(row, week)} className={`${actionStyle} hover:bg-white`}>
                <span className={linkStyle}>
                  <span className="sr-only">Öppna {user.name}, </span>
                  Vecka {format(parseDateOnlyLocal(week.start), 'I, R')}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
                <span>{reported ? reasons(week.open, week.missingDays) : 'Ingen tid rapporterad'}</span>
              </Link>
            ))}
          </td>
        </tr>
      )}
    </tbody>
  );
}

export function PayrollReview({ rows, compare, search, matches }: {
  rows: PayrollReviewRow[]; compare: boolean; search: string; matches: Set<string>;
}) {
  const term = search.trim().toLowerCase();
  const visible = term ? rows.filter(({ user }) =>
    matches.has(user.id) || [user.name, user.email].some(value => value?.toLowerCase().includes(term))) : rows;
  const count = rows.filter(row => row.needsReview).length;
  return (
    <section aria-labelledby="payroll-review-heading" className="space-y-3 text-sm text-graphite-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading id="payroll-review-heading" className="text-xl font-semibold tracking-tight text-graphite-950"
          title="Lönekontroll" help={compare ? 'Kontrollen jämför registrerad och attesterad tid. Passerade vardagar utan tid visas för den som ska rapportera hela veckor.' : undefined} />
        {rows.length > 0 && (
          <span className={`font-semibold ${count ? 'text-amber-900' : 'text-graphite-700'}`}>
            {count} av {rows.length} {compare ? 'att följa upp' : 'saknar attesterad tid'}
          </span>
        )}
      </div>
      {!compare && <p>Din ekonomibehörighet visar bara attesterad tid.</p>}
      {term && <p role="status" className="font-medium">Visar {visible.length} av {rows.length}. Sökningen påverkar inte summeringen eller exporten.</p>}
      {visible.length ? (
        <table className="block w-full border-t border-graphite-200 text-left lg:table lg:table-fixed" aria-label="Lönekontroll per medarbetare">
          <thead className="sr-only border-b border-graphite-200 bg-graphite-50 text-xs font-semibold text-graphite-600 lg:not-sr-only">
            <tr>
              <th className="w-1/4 px-3 py-3" scope="col">Medarbetare</th>
              {compare && <th className="w-32 px-3 text-right" scope="col">Rapporterat</th>}
              <th className="w-28 px-3 text-right" scope="col">Attesterat</th>
              <th className="pl-5 pr-3" scope="col">Status</th>
            </tr>
          </thead>
          {visible.map(row => <ReviewRow key={row.user.id} row={row} compare={compare} />)}
        </table>
      ) : <p>{term ? 'Ingen medarbetare matchar sökningen.' : 'Inga medarbetare i urvalet.'}</p>}
    </section>
  );
}
