import { parseDateOnlyLocal, toDateInputValue } from './format.ts';
import type { User } from '../types';

const stockholmDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function todayInStockholm(now = new Date()) {
  return stockholmDate.format(now);
}

export function validDateKey(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateInputValue(value) === value;
}

export function otherWeekUserId(user: User | null, params: URLSearchParams) {
  if (user?.role !== 'ADMIN' && user?.role !== 'SUPERVISOR') return null;
  const id = params.get('userId');
  return id && id !== user.id ? id : null;
}

export function missingReportingDays(weekStart: string, reported: Set<string>, now = new Date()) {
  const today = todayInStockholm(now);
  const days = [];
  const day = parseDateOnlyLocal(weekStart);
  for (let index = 0; index < 5; index++) {
    const date = toDateInputValue(day);
    if (date > today) break;
    if (!reported.has(date)) {
      days.push({ date, weekStart, label: day.toLocaleDateString('sv-SE', { weekday: 'long', month: 'short', day: 'numeric' }) });
    }
    day.setDate(day.getDate() + 1);
  }
  return days;
}

export function reportDayUrl(date: string, weekStart: string, userId?: string | null) {
  const back = new URLSearchParams({ date: weekStart });
  if (userId) back.set('userId', userId);
  const params = new URLSearchParams({ date, return: `/week?${back}` });
  if (userId) params.set('userId', userId);
  return `/time-entry?${params}`;
}

export function timeReturnPath(value: string | null) {
  if (!value) return null;
  const path = value.split('?')[0];
  return /^\/(?:week|team-week|approval|projects\/[\w-]+)$/.test(path) ? value : null;
}
