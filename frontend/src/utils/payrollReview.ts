import { addDays, startOfISOWeek } from 'date-fns';
import type { User } from '../types';
import { parseDateOnlyLocal, toDateInputValue } from './format.ts';
import { todayInStockholm } from './timeLinks.ts';

type Day = { userId: string; date: string; hours: number };
export type UnapprovedDay = Day & { status: string };

function openTime() {
  return { submitted: 0, rejected: 0, draft: 0, other: 0 };
}

export type OpenTime = ReturnType<typeof openTime>;
export type ReviewWeek = { start: string; open: OpenTime; missingDays: number };

function addTime(open: OpenTime, { status, hours }: UnapprovedDay) {
  if (status === 'SUBMITTED') open.submitted += hours;
  else if (status === 'REJECTED') open.rejected += hours;
  else if (status === 'DRAFT') open.draft += hours;
  else open.other += hours;
}

// Only completed weekdays inside the selected period, including partial weeks.
function elapsedWeeks(from: string, to: string, today: string) {
  const weeks = new Map<string, string[]>();
  const monday = startOfISOWeek(parseDateOnlyLocal(from));
  for (let week = monday; toDateInputValue(week) <= to && toDateInputValue(week) < today; week = addDays(week, 7)) {
    const days = Array.from({ length: 5 }, (_, i) => toDateInputValue(addDays(week, i)))
      .filter(date => date >= from && date <= to && date < today);
    if (days.length) weeks.set(toDateInputValue(week), days);
  }
  return weeks;
}

function personTime() {
  return {
    approved: 0, reported: 0, open: openTime(),
    days: new Set<string>(), weeks: new Map<string, ReviewWeek>(),
  };
}

export function payrollReview({
  users, approved, unapproved, from, to, selectedUserId, today = todayInStockholm(),
}: {
  users: User[]; approved: Day[]; unapproved?: UnapprovedDay[];
  from: string; to: string; selectedUserId: string; today?: string;
}) {
  const times = new Map<string, ReturnType<typeof personTime>>();
  function record(day: Day) {
    const time = times.get(day.userId) ?? personTime();
    time.reported += day.hours;
    if (day.hours > 0) time.days.add(day.date.slice(0, 10));
    times.set(day.userId, time);
    return time;
  }
  for (const day of approved) record(day).approved += day.hours;
  for (const day of unapproved ?? []) {
    const time = record(day);
    const start = toDateInputValue(startOfISOWeek(parseDateOnlyLocal(day.date)));
    const week = time.weeks.get(start) ?? { start, open: openTime(), missingDays: 0 };
    addTime(time.open, day);
    addTime(week.open, day);
    time.weeks.set(start, week);
  }

  // An absent comparison means approved-only access, never zero outstanding time.
  const elapsed = unapproved ? elapsedWeeks(from, to, today) : new Map<string, string[]>();
  return users
    .filter(user => selectedUserId ? user.id === selectedUserId
      : (user.active && user.role !== 'ACCOUNTANT') || times.has(user.id))
    .map(user => {
      const { reported, approved, open, weeks, days } = times.get(user.id) ?? personTime();
      const checkDays = user.active && !user.allowIncompleteWeekApproval && user.role !== 'ACCOUNTANT';
      let missingDays = 0;
      if (checkDays || !reported) {
        for (const [start, dates] of elapsed) {
          const missing = checkDays ? dates.filter(date => !days.has(date)).length : 0;
          if (!missing && reported) continue;
          missingDays += missing;
          weeks.set(start, { start, open: weeks.get(start)?.open ?? openTime(), missingDays: missing });
        }
      }
      if (unapproved && !reported && !weeks.size) {
        const start = toDateInputValue(startOfISOWeek(parseDateOnlyLocal(from)));
        weeks.set(start, { start, open: openTime(), missingDays: 0 });
      }
      return {
        user, reported, approved, open, missingDays,
        weeks: Array.from(weeks.values()).sort((a, b) => a.start.localeCompare(b.start)),
        needsReview: !reported || weeks.size > 0,
      };
    })
    .sort((a, b) => Number(b.needsReview) - Number(a.needsReview) || a.user.name.localeCompare(b.user.name, 'sv'));
}

export type PayrollReviewRow = ReturnType<typeof payrollReview>[number];
