import type { DashboardActionItem } from '../types';
import { reportDayUrl, type missingReportingDays } from './timeLinks.ts';

const stockholmWeekday = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Stockholm',
  weekday: 'short',
});

export function isFridayInStockholm(now: Date = new Date()) {
  return stockholmWeekday.format(now) === 'Fri';
}

export function getDashboardApprovalReminderCount(pendingCount: number, isManager: boolean, now: Date = new Date()) {
  return isManager && isFridayInStockholm(now) ? pendingCount : 0;
}

export function getDashboardPrimaryAction({
  isManager,
  pendingCount,
  now = new Date(),
}: {
  isManager: boolean;
  pendingCount: number;
  now?: Date;
}) {
  const approvalReminderCount = getDashboardApprovalReminderCount(pendingCount, isManager, now);

  if (!isManager) return { to: '/time-entry', label: 'Rapportera tid', approvalReminderCount };
  if (approvalReminderCount) return { to: '/approval', label: 'Öppna attest', approvalReminderCount };
  return { to: '/projects', label: 'Öppna projekt', approvalReminderCount };
}

export function buildDashboardActionRows({
  isManager,
  missingWeekdays,
  pendingWeeks,
  approvalReminderCount,
}: {
  isManager: boolean;
  missingWeekdays: ReturnType<typeof missingReportingDays>;
  pendingWeeks: string[];
  approvalReminderCount: number;
}): DashboardActionItem[] {
  if (isManager) {
    const rows: DashboardActionItem[] = [];
    if (approvalReminderCount) {
      rows.push({
        id: 'pending-approvals',
        title: 'Veckor väntar på attest',
        description: 'Fredagens attestkontroll är redo.',
        tone: 'yellow',
        to: '/approval',
      });
    }
    return [...rows, {
      id: 'manager-projects',
      title: 'Mina projekt',
      description: 'Öppna, redigera och arkivera projekt.',
      tone: 'gray',
      to: '/projects',
    }];
  }

  const rows: DashboardActionItem[] = [];
  for (const day of missingWeekdays) {
    rows.push({
      id: `employee-missing-${day.date}`,
      title: `Fyll i ${day.label}`,
      description: 'Ingen tid rapporterad.',
      tone: 'yellow',
      to: reportDayUrl(day.date, day.weekStart),
    });
  }
  if (pendingWeeks.length) {
    rows.push({
      id: 'employee-pending-week',
      title: `${pendingWeeks.length} äldre ${pendingWeeks.length === 1 ? 'vecka är' : 'veckor är'} inte inskickad`,
      description: 'Kontrollera och skicka in när tiden är komplett.',
      tone: 'yellow',
      to: '/week',
    });
  }

  return rows.length ? rows : [{
    id: 'employee-week-ok',
    title: 'Veckan är under kontroll',
    description: 'Alla vardagar hittills har rapporterad tid.',
    tone: 'green',
    to: '/week',
  }];
}
