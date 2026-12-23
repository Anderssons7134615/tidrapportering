import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';

let writes, dom, vite, Users, Team, TimeEntry, WeekView, Approval, Reports, DashboardDetail, Layout, auth, offline, projectsApi, refreshTimeQueries, formatHours;
let render, cleanup, fireEvent, waitFor, within, act, QueryClient, QueryClientProvider, createMemoryRouter, RouterProvider;
const clients = [], originalFetch = globalThis.fetch;
const user = { id: 'u1', name: 'Testperson', companyId: 'c1', companyName: 'Testbolag', role: 'ADMIN', active: true };
const project = { id: 'p1', code: '0042', name: 'Montageprojekt', active: true, customer: { id: 'c1', name: 'Testkund' } };
const activity = { id: 'a1', name: 'Montage', active: true, category: 'WORK', billableDefault: true };
const timeKeys = [['timeEntries', 'day', '2026-10-05'], ['timeEntry', 'e1'], ['week', '2026-10-05'], ['week', '2026-10-12'], ['weekLocks'], ['weekDetails', 'w1'], ['team-week-summary', '2026-10-05'], ['report', 'payroll', '2026-10']];
const projectKeys = [['project', 'p1', 'summary'], ['projects', 'options', 'active', 'u1'], ['project-control'], ['project-portfolio'], ['dashboard', 'details']];

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, HTMLDialogElement: dom.window.HTMLDialogElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle, localStorage: dom.window.localStorage, FormData: dom.window.FormData });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  // JSDOM has no Web Locks. Model the browser's exclusive per-key lock for UI
  // recovery tests; the independent journal tests cover no-lock interleavings.
  const lockTails = new Map();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request(name, callback) {
    const tail = (lockTails.get(name) || Promise.resolve()).catch(() => {}).then(() => callback({ name }));
    lockTails.set(name, tail);
    return tail.finally(() => { if (lockTails.get(name) === tail) lockTails.delete(name); });
  } } });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLElement.prototype.scrollIntoView = function () {};
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  ({ render, cleanup, fireEvent, waitFor, within, act } = await import('@testing-library/react'));
  ({ QueryClient, QueryClientProvider } = await import('@tanstack/react-query'));
  ({ createMemoryRouter, RouterProvider } = await import('react-router-dom'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ default: Users } = await vite.ssrLoadModule('/src/pages/Users.tsx'));
  ({ default: Team } = await vite.ssrLoadModule('/src/pages/TeamWeekOverview.tsx'));
  ({ default: TimeEntry } = await vite.ssrLoadModule('/src/pages/TimeEntry.tsx'));
  ({ default: WeekView } = await vite.ssrLoadModule('/src/pages/WeekView.tsx'));
  ({ default: Approval } = await vite.ssrLoadModule('/src/pages/Approval.tsx'));
  ({ default: Reports } = await vite.ssrLoadModule('/src/pages/Reports.tsx'));
  ({ default: DashboardDetail } = await vite.ssrLoadModule('/src/pages/DashboardDetail.tsx'));
  ({ projectsApi } = await vite.ssrLoadModule('/src/services/api.ts'));
  ({ default: Layout } = await vite.ssrLoadModule('/src/components/Layout.tsx'));
  auth = await vite.ssrLoadModule('/src/stores/authStore.ts');
  offline = await vite.ssrLoadModule('/src/stores/offlineStore.ts');
  writes = await vite.ssrLoadModule('/src/services/timeWriteQueue.ts');
  ({ refreshTimeQueries } = await vite.ssrLoadModule('/src/utils/timeQueries.ts'));
  ({ formatHours } = await vite.ssrLoadModule('/src/utils/format.ts'));
});
afterEach(() => { cleanup(); clients.splice(0).forEach(client => client.clear()); globalThis.fetch = originalFetch; localStorage.clear(); offline.useOfflineStore.setState({ pendingEntries: [], isOnline: false, journalError: undefined }); });
after(async () => { await vite?.close(); dom?.window.close(); });

// Read the actual independent storage records, not Zustand's in-memory view.
function persistedEntries() {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  return keys.filter(key => key.startsWith('tidapp-offline:v4:row:')).map(key => {
    const id = key.slice('tidapp-offline:v4:row:'.length);
    if (localStorage.getItem('tidapp-offline:v4:terminal:' + id)) return null;
    const row = JSON.parse(localStorage.getItem(key)).entry;
    const meta = localStorage.getItem('tidapp-offline:v4:meta:' + id);
    if (meta) {
      for (const field of ['retryAt', 'attempts', 'retryable', 'mayHaveCommitted', 'syncError', 'syncErrorCode']) delete row[field];
      Object.assign(row, JSON.parse(meta));
    }
    if (localStorage.getItem('tidapp-offline:v4:uncertain:' + id) || keys.some(k => k.startsWith('tidapp-offline:v4:active:' + id + ':'))) row.mayHaveCommitted = true;
    return row;
  }).filter(Boolean).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function client() {
  const instance = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
  clients.push(instance); return instance;
}
function setup(Component, { path = '/team-week?date=2026-10-05', routePath = '*', handler, shell = false, cache = client(), actor = user } = {}) {
  auth.useAuthStore.setState({ token: 'synthetic-test', user: actor });
  cache.setQueryData(['auth', 'me'], actor);
  globalThis.fetch = async (url, options = {}) => {
    const response = await handler?.(new URL(url, 'http://localhost'), options);
    assert.notEqual(response, undefined, `Unexpected test request: ${url}`);
    return response instanceof Response ? response : Response.json(response);
  };
  const router = createMemoryRouter([{ element: shell ? React.createElement(Layout) : undefined, children: [{ path: routePath, element: React.createElement(Component) }] }], { initialEntries: [path] });
  const view = render(React.createElement(QueryClientProvider, { client: cache }, React.createElement(RouterProvider, { router })));
  return { view, router, cache };
}
function team(week = '2026-10-05') {
  const days = [8, 7.25, 8, 8, 8, 2, 0].map((hours, index) => { const date = new Date(`${week}T12:00:00`); date.setDate(date.getDate() + index); return { date: date.toISOString().slice(0, 10), dayName: ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'][index], hours, expected: index < 5, status: hours ? 'REPORTED' : 'OFF', warnings: [] }; });
  return { weekStart: week, totals: { totalHours: 41.25 }, users: [{ userId: 'u1', userName: user.name, status: 'SUBMITTED', attentionStatus: 'PENDING', needsAction: false, totalHours: 41.25, days, missingDays: [], deviations: [], projects: [{ projectId: 'p1', projectName: project.name, projectCode: project.code, hours: 41.25 }], entries: days.filter(day => day.hours).map((day, i) => ({ id: `e${i}`, revision: 1, date: day.date, hours: day.hours, project, activity })) }] };
}

test('quarter hours remain exact in shared labels', () => {
  assert.equal(formatHours(7.25), '7,25 h');
  assert.equal(formatHours(0.25), '0,25 h');
  assert.equal(formatHours(8), '8 h');
});

const reportPath = '/reports?from=2025-12-29&to=2026-01-06';
const payrollPerson = { id: 'u2', name: 'Kim', email: 'kim@example.test', role: 'EMPLOYEE', active: true };
const approvedTime = { id: 'e1', userId: 'u2', user: payrollPerson, date: '2025-12-29', hours: 7.25, activity };
const pendingTime = { userId: 'u2', date: '2026-01-05', hours: 3.5, status: 'SUBMITTED' };

test('payroll highlights partial approval, keeps export totals approved-only and links to the correct ISO week', async () => {
  const { view, router } = setup(Reports, {
    path: reportPath, actor: { ...user, role: 'SUPERVISOR' },
    handler: url => url.pathname === '/api/users' ? [user, { ...payrollPerson, allowIncompleteWeekApproval: true }]
      : { entries: [approvedTime], unapprovedDays: [pendingTime] },
  });
  const review = within(await view.findByRole('region', { name: 'Lönekontroll' }));
  const row = within(review.getByRole('row', { name: /Kim/ }));
  assert.ok(row.getByText('10,75 h'));
  assert.ok(row.getByText('7,25 h'));
  const link = row.getByRole('link', { name: /3,5 h väntar på attest.*Kim.*Vecka 2/ });
  assert.equal(link.getAttribute('href'), '/week?date=2026-01-05&userId=u2');
  const exports = within(view.getByRole('region', { name: 'Exportera granskat urval' }));
  assert.ok(exports.getByText('7,25 h attesterat'));
  assert.ok(exports.getByText('3,5 h saknar attest och ingår inte i filerna.'));
  assert.equal(exports.getByRole('button', { name: 'Löne-Excel' }).disabled, false);
  assert.equal(view.queryAllByText('Klar').length, 0);
  fireEvent.change(view.getByRole('textbox', { name: /Filtrera visning/ }), { target: { value: 'Testperson' } });
  assert.equal(review.queryAllByRole('row', { name: /Kim/ }).length, 0);
  assert.ok(review.getByText('Ingen tid rapporterad'));
  assert.ok(exports.getByText('7,25 h attesterat'));
  assert.equal(router.state.location.search, reportPath.slice(8));
});

test('payroll search keeps detail rows and absence notes with the matching people without changing the export', async () => {
  const absence = { id: 'sem', code: 'SEM', name: 'Semester', category: 'ABSENCE' };
  const entries = [
    { ...approvedTime, note: 'Montage hos kund' },
    { ...approvedTime, id: 'e2', activity: absence, note: 'Kims ledighet', hours: 2 },
    { ...approvedTime, id: 'e3', user, userId: user.id, activity: { ...absence, name: 'Sjuk', code: 'SJ' }, note: 'Annan frånvaro', hours: 1 },
  ];
  const { view, router } = setup(Reports, {
    path: reportPath, handler: url => url.pathname === '/api/users' ? [user, payrollPerson] : { entries, unapprovedDays: [] },
  });
  const table = () => within(view.getByRole('region', { name: 'Detaljrader för lön och revisor' }));
  const exports = await view.findByRole('region', { name: 'Exportera granskat urval' });
  const original = exports.textContent;
  const search = view.getByRole('textbox', { name: /Filtrera visning/ });
  assert.equal(table().getAllByRole('row').length, 4);
  assert.equal(view.getAllByText(/Annan frånvaro/).length, 2);
  for (const term of ['kim', '  sEm  ']) {
    fireEvent.change(search, { target: { value: term } });
    assert.equal(table().getAllByRole('row').length, 3);
    assert.ok(table().getByText('Montage hos kund'));
    assert.equal(view.getAllByText(/Kims ledighet/).length, 2);
    assert.equal(view.queryAllByText(/Annan frånvaro/).length, 0);
    assert.equal(exports.textContent, original);
  }
  fireEvent.change(search, { target: { value: 'ingen medarbetare' } });
  assert.equal(view.queryAllByText(/Kims ledighet|Annan frånvaro|Montage hos kund/).length, 0);
  assert.equal(view.queryAllByRole('region', { name: 'Detaljrader för lön och revisor' }).length, 0);
  assert.equal(exports.textContent, original);
  assert.equal(router.state.location.search, reportPath.slice(8));
  fireEvent.click(view.getByRole('button', { name: 'Rensa sökning' }));
  assert.equal(document.activeElement === search, true);
  assert.equal(table().getAllByRole('row').length, 4);
  const backup = view.getByRole('button', { name: 'Ladda ner backup' });
  fireEvent.change(view.getByLabelText('Backup från'), { target: { value: '2026-10-21' } });
  fireEvent.change(view.getByLabelText('Backup till'), { target: { value: '2026-10-20' } });
  assert.equal(backup.disabled, true);
  assert.match(document.getElementById(backup.getAttribute('aria-describedby')).textContent, /startdatum/);
  fireEvent.change(view.getByLabelText('Backup till'), { target: { value: '2026-10-21' } });
  assert.equal(backup.disabled, false);
  assert.equal(exports.textContent, original);
});

test('a selected person without any time can open either missing week and return to the same selection', async () => {
  const queries = [];
  const { view, router } = setup(Reports, {
    path: reportPath,
    handler: url => {
      if (url.pathname === '/api/users') return [user, payrollPerson];
      queries.push(url.searchParams.get('userId'));
      return { entries: [], unapprovedDays: [] };
    },
  });
  await view.findByRole('region', { name: 'Lönekontroll' });
  fireEvent.change(view.getByRole('combobox', { name: 'Anställd' }), { target: { value: 'u2' } });
  const button = await view.findByRole('button', { name: /Ingen tid rapporterad.*Kim.*2 veckor/ });
  assert.equal(queries.at(-1), 'u2');
  assert.equal(view.queryAllByRole('row', { name: /Testperson/ }).length, 0);
  fireEvent.click(button);
  const links = within(view.getByRole('region', { name: 'Lönekontroll' })).getAllByRole('link');
  assert.match(links[0].textContent, /Vecka 1, 2026/);
  assert.deepEqual(links.map(link => link.getAttribute('href')), ['/week?date=2025-12-29&userId=u2', '/week?date=2026-01-05&userId=u2']);
  fireEvent.click(links[0]);
  assert.equal(router.state.location.pathname, '/week');
  await act(async () => { await router.navigate(-1); });
  assert.equal(router.state.location.pathname + router.state.location.search, reportPath + '&userId=u2');
  assert.equal(view.getByRole('combobox', { name: 'Anställd' }).value, 'u2');
});

test('payroll disambiguates names and refuses a mismatched selection instead of exporting the wrong person', async () => {
  const second = { ...payrollPerson, id: 'u3', email: 'kim2@example.test' };
  const { view } = setup(Reports, {
    path: reportPath,
    handler: url => url.pathname === '/api/users' ? [payrollPerson, second] : { entries: [approvedTime], unapprovedDays: [] },
  });
  const review = within(await view.findByRole('region', { name: 'Lönekontroll' }));
  assert.ok(review.getByText('Kim (kim@example.test)'));
  assert.ok(review.getByText('Kim (kim2@example.test)'));
  const options = view.getAllByRole('option');
  assert.deepEqual(options.map(option => option.textContent), ['Alla anställda', 'Kim (kim@example.test)', 'Kim (kim2@example.test)']);
  fireEvent.change(view.getByRole('combobox', { name: 'Anställd' }), { target: { value: 'u3' } });
  assert.ok(await view.findByRole('alert'));
  assert.equal(view.queryAllByRole('button', { name: 'CSV' }).length, 0);
});

test('accounting only sees approved hours and never gets a link or an assertion about reporting', async () => {
  const { view } = setup(Reports, {
    path: reportPath, actor: { ...user, role: 'ACCOUNTANT' },
    handler: url => url.pathname === '/api/users' ? [user, payrollPerson] : { entries: [approvedTime], unapprovedDays: [pendingTime] },
  });
  const review = within(await view.findByRole('region', { name: 'Lönekontroll' }));
  assert.ok(review.getByText('Saknar attesterad tid'));
  assert.ok(review.getByText('7,25 h'));
  assert.equal(review.queryAllByText(/Rapporterat|väntar på attest|Ingen tid rapporterad|10,75 h|All rapporterad tid/).length, 0);
  assert.equal(review.queryAllByRole('link').length, 0);
  assert.equal(review.queryAllByRole('button').length, 0);
  assert.equal(view.queryAllByText(/saknar attest och ingår inte/).length, 0);
});

test('a manager cannot mistake missing review data for a fully approved period or export before retrying', async () => {
  let valid = false;
  const { view } = setup(Reports, {
    path: '/reports?from=2025-12-29&to=2025-12-29',
    handler: url => url.pathname === '/api/users' ? [payrollPerson] : { entries: [approvedTime], unapprovedDays: valid ? [] : undefined },
  });
  assert.ok(await view.findByRole('alert'));
  assert.equal(view.queryAllByRole('button', { name: 'Löne-Excel' }).length, 0);
  valid = true;
  fireEvent.click(view.getByRole('button', { name: 'Försök igen' }));
  assert.ok(await view.findByText('All rapporterad tid attesterad'));
  assert.equal(view.getByRole('button', { name: 'Löne-Excel' }).disabled, false);
});

test('time changes invalidate cached payroll, review details and every week; failed sync leaves project data fresh', async () => {
  for (const projectDataChanged of [true, false]) {
    const cache = client();
    [...timeKeys, ...projectKeys, ['users']].forEach(key => cache.setQueryData(key, { saved: true }));
    await refreshTimeQueries(cache, { projectDataChanged });
    timeKeys.forEach(key => assert.equal(cache.getQueryState(key).isInvalidated, true, JSON.stringify(key)));
    projectKeys.forEach(key => assert.equal(cache.getQueryState(key).isInvalidated, projectDataChanged, JSON.stringify(key)));
    assert.equal(cache.getQueryState(['users']).isInvalidated, false);
  }
});

test('team filters and counts overlap while each person only appears once per list', async () => {
  const summary = team();
  const base = summary.users[0];
  const missing = { date: '2026-10-06', type: 'Saknar tid' };
  const high = { date: '2026-10-05', type: 'Mer än 10 h' };
  summary.users = [
    { ...base, userName: 'Ada', attentionStatus: 'DEVIATION', deviations: [high] },
    { ...base, userId: 'u2', userName: 'Bo', attentionStatus: 'MISSING', missingDays: [missing.date], deviations: [missing, high], hasDeviation: true },
    { ...base, userId: 'u3', userName: 'Cia', status: 'REJECTED', attentionStatus: 'REJECTED' },
    { ...base, userId: 'u4', userName: 'Dan', status: 'APPROVED', attentionStatus: 'APPROVED', deviations: [high] },
    { ...base, userId: 'u5', userName: 'Eva', attentionStatus: 'MISSING', missingDays: [missing.date], deviations: [missing] },
  ];
  summary.totals.pendingUsers = 0;
  const { view } = setup(Team, { handler: url => url.pathname.includes('/week-summary/') ? summary : { entries: [] } });
  await view.findByRole('button', { name: 'Visa vecka för Ada' });
  const check = (filter, names) => {
    const tab = view.getByRole('button', { name: filter });
    fireEvent.click(tab);
    assert.ok(tab.textContent.includes(String(names.length)));
    assert.deepEqual(view.getAllByRole('button', { name: /^Visa vecka för/ }).map(button => button.getAttribute('aria-label').replace('Visa vecka för ', '')).sort(), names);
  };
  check('Behöver åtgärd', ['Ada', 'Bo', 'Cia', 'Eva']);
  check('Väntar attest', ['Ada', 'Bo', 'Eva']);
  check('Ej rapporterat', ['Bo', 'Eva']);
  check('Avvikelser', ['Ada', 'Bo', 'Cia']);
  check('Alla', ['Ada', 'Bo', 'Cia', 'Dan', 'Eva']);
  fireEvent.change(view.getByRole('textbox', { name: /Sök medarbetare/ }), { target: { value: 'Bo' } });
  check('Väntar attest', ['Bo']);
  fireEvent.click(view.getByRole('button', { name: 'Visa vecka för Bo' }));
  const warnings = view.getByText(/Saknar tid 2026-10-06/);
  assert.equal(warnings.textContent.match(/Saknar tid/g).length, 1);
  assert.match(warnings.textContent, /Mer än 10 h/);
  assert.equal(view.getByRole('link', { name: 'Attestera' }).getAttribute('href'), '/approval?date=2026-10-05&userId=u2');
});

test('team day selection keeps full totals, quarter hours and hidden weekend visible', async () => {
  const { view } = setup(Team, { handler: url => url.pathname.includes('/week-summary/') ? team() : { entries: team().users[0].entries } });
  const tuesday = await view.findByRole('button', { name: /Testperson, Tis 2026-10-06, 7,25 h/ });
  assert.ok(view.getByText('varav 2 h helg'));
  assert.equal(view.queryByRole('button', { name: /Testperson, Lör/ }), null);
  fireEvent.click(tuesday);
  const region = view.getByRole('region', { name: 'Tidrader för Testperson' });
  await within(region).findByRole('cell', { name: '7,25 h', exact: true });
  assert.equal(within(region).getAllByRole('row').length, 2);
  assert.ok(within(region).getByText('7,25 h'));
  assert.ok(view.getByText('Projektfördelning · hela veckan'));
  fireEvent.click(view.getByRole('button', { name: 'Visa hela veckan' }));
  assert.equal(within(region).getAllByRole('row').length, 7);
  fireEvent.click(view.getByRole('button', { name: 'Visa helg' }));
  assert.ok(view.getByRole('button', { name: /Testperson, Lör 2026-10-10, 2 h/ }));
  assert.equal(view.queryByText('varav 2 h helg'), null);
  fireEvent.click(view.getByRole('button', { name: /Testperson, Lör 2026-10-10/ }));
  assert.equal(within(region).getAllByRole('row').length, 2);
  fireEvent.click(view.getByRole('button', { name: 'Dölj helg' }));
  assert.equal(within(region).getAllByRole('row').length, 7);
  assert.equal(view.queryByRole('button', { name: 'Visa hela veckan' }), null);
});

test('team reporting opens the selected day for that person and restores the row on return', async () => {
  const summary = team('2026-12-28');
  const person = summary.users[0];
  person.userId = 'u2';
  person.userName = 'Sara Lind';
  person.status = 'DRAFT';
  person.needsAction = true;
  person.missingDays = ['2026-12-29'];
  Object.assign(person.days[1], { hours: 0, status: 'MISSING' });
  const handler = url => url.pathname.includes('/week-summary/') ? summary : { entries: [] };
  const { view, router } = setup(Team, { path: '/team-week?date=2026-12-28', handler });
  const report = page => new URL(page.getByRole('link', { name: 'Öppna tid' }).getAttribute('href'), 'http://localhost').searchParams;
  fireEvent.click(await view.findByRole('button', { name: /Sara Lind, Tis 2026-12-29/ }));
  assert.equal(report(view).get('userId'), 'u2');
  assert.equal(report(view).get('date'), '2026-12-29');
  assert.equal(router.state.location.pathname + router.state.location.search, report(view).get('return'));
  fireEvent.click(view.getByRole('button', { name: 'Visa helg' }));
  fireEvent.click(view.getByRole('button', { name: /Sara Lind, Lör 2027-01-02/ }));
  assert.equal(report(view).get('date'), '2027-01-02');
  const back = report(view).get('return');
  cleanup();

  // After saving, the employee may no longer be in "Behöver åtgärd".
  person.needsAction = false;
  const returned = setup(Team, { path: back, handler });
  assert.equal((await returned.view.findByRole('button', { name: /Sara Lind, Lör 2027-01-02/ })).getAttribute('aria-pressed'), 'true');
  assert.equal(report(returned.view).get('date'), '2027-01-02');
  fireEvent.click(returned.view.getByRole('button', { name: 'Dölj helg' }));
  assert.equal(report(returned.view).get('date'), '2026-12-28');
  fireEvent.click(returned.view.getByRole('button', { name: /Sara Lind, Tis 2026-12-29/ }));
  fireEvent.click(returned.view.getByRole('button', { name: 'Visa hela veckan' }));
  assert.equal(report(returned.view).get('date'), '2026-12-28');
});

test('team day details load all rows beyond the eight-row summary and recover from a failed request', async () => {
  const summary = team();
  const fullEntries = [...summary.users[0].entries, ...Array.from({ length: 4 }, (_, i) => ({ ...summary.users[0].entries[2], id: `extra-${i}`, hours: 1 }))];
  summary.users[0].entries = fullEntries.slice(-8);
  let fail = true, detailRequests = 0;
  const { view } = setup(Team, { handler: url => {
    if (url.pathname.includes('/week-summary/')) return summary;
    assert.equal(url.pathname, '/api/time-entries/week/2026-10-05');
    assert.equal(url.searchParams.get('userId'), 'u1');
    detailRequests++;
    return fail ? Response.json({ error: 'Testat nätfel' }, { status: 503 }) : { entries: fullEntries };
  } });
  const monday = await view.findByRole('button', { name: /Testperson, Mån 2026-10-05/ });
  assert.equal(detailRequests, 0, 'details are loaded only when opened');
  fireEvent.click(monday);
  const region = view.getByRole('region', { name: 'Tidrader för Testperson' });
  await within(region).findByRole('alert');
  assert.equal(within(region).queryByText('Inga tidrader för dagen.'), null);
  fail = false;
  fireEvent.click(within(region).getByRole('button', { name: 'Försök igen' }));
  await within(region).findByRole('cell', { name: '2026-10-05', exact: true });
  assert.equal(within(region).getAllByRole('row').length, 2);
  fireEvent.click(view.getByRole('button', { name: 'Visa hela veckan' }));
  assert.equal(within(region).getAllByRole('row').length, fullEntries.length + 1);
  assert.equal(detailRequests, 2);
});

test('dashboard drilldowns preserve quarter hours in totals, people, days, entries and approvals', async () => {
  const cases = [
    ['weekly-hours', { kind: 'weekly-user-summary', users: [{ userId: 'u1', userName: user.name, totalHours: 7.25, days: [{ date: '2026-10-05', hours: 7.25 }] }] }, 3],
    ['monthly-hours', { kind: 'entries', entries: [{ ...team().users[0].entries[1], user }] }, 2],
    ['pending-approval', { kind: 'pending-approvals', approvals: [{ id: 'w1', weekStartDate: '2026-10-05', totalHours: 7.25, user }] }, 1],
  ];
  for (const [metric, data, expectedCount] of cases) {
    const { view } = setup(DashboardDetail, { path: `/overview/details/${metric}`, routePath: '/overview/details/:metric', handler: url => {
      assert.equal(url.pathname, '/api/dashboard/drilldown'); assert.equal(url.searchParams.get('metric'), metric);
      return { ...data, totalHours: 7.25, period: { start: '2026-10-05', end: '2026-10-11' } };
    } });
    await waitFor(() => assert.equal(view.getAllByText(/7,25 h/).length, expectedCount));
    assert.equal(view.queryByText(/7,3 h/), null);
    cleanup();
  }
});

test('project choices fall back only for an older API and discard unrelated project fields', async () => {
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(url);
    if (url.endsWith('/projects/options')) return Response.json({ error: 'Not found' }, { status: 404 });
    assert.equal(url, '/api/projects?active=true');
    return Response.json([{ ...project, defaultRate: 900, metrics: { totalHours: 500 }, customer: { ...project.customer, email: 'private@test.example' } }]);
  };
  assert.deepEqual(await projectsApi.options(), [{ id: project.id, code: project.code, name: project.name, customer: project.customer }]);
  assert.equal(requested.length, 2);
  for (const status of [403, 503]) {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json({ error: 'Test error' }, { status }); };
    await assert.rejects(projectsApi.options(), error => error.status === status);
    assert.equal(calls, 1, 'authorization and service failures must not trigger fallback');
  }
});

test('team date uses URL including browser history and shows both years at year boundary', async () => {
  const requested = [];
  const { view, router } = setup(Team, { path: '/team-week?date=2026-12-28', handler: url => { const week = url.pathname.split('/').at(-1); requested.push(week); return team(week); } });
  await view.findByText(/28 dec\. 2026 – 3 jan\. 2027/);
  fireEvent.click(view.getByRole('button', { name: 'Nästa vecka' }));
  await waitFor(() => assert.ok(requested.includes('2027-01-04')));
  await act(async () => { await router.navigate(-1); });
  await view.findByText(/28 dec\. 2026 – 3 jan\. 2027/);
  assert.match(router.state.location.search, /2026-12-28/);
});

test('existing offline v2 rows and inventory retry payload survive shell mount and rehydration', async () => {
  const pendingEntries = ['u1', 'other-user'].map((ownerUserId, i) => ({ localId: `local-${i}`, ownerUserId, date: '2026-10-05', hours: 7.25, projectId: 'p1', activityId: 'a1', note: 'Sparad utan nät', billable: true, createdAt: '2026-10-05T15:00:00.000Z' }));
  localStorage.setItem('tidapp-offline', JSON.stringify({ version: 2, state: { pendingEntries, isOnline: false } }));
  const stock = JSON.stringify({ itemId: 'stock1', input: { kind: 'ISSUE', quantity: 2, projectId: 'p1', idempotencyKey: 'synthetic-stable-id' } });
  localStorage.setItem('tidapp-inventory-pending:u1', stock);
  offline.useOfflineStore.getState().refresh();
  offline.useOfflineStore.setState({ isOnline: false });
  const { view } = setup(() => React.createElement('h1', null, 'Testvy'), { shell: true });
  assert.ok(view.getAllByLabelText('Offline, 1 ändring väntar på synkning').length);
  fireEvent.click(view.getByRole('button', { name: 'Meny', exact: true }));
  fireEvent.keyDown(document, { key: 'Escape' });
  cleanup();
  offline.useOfflineStore.getState().refresh();
  assert.deepEqual(offline.useOfflineStore.getState().pendingEntries, pendingEntries);
  assert.deepEqual(JSON.parse(localStorage.getItem('tidapp-offline')).state.pendingEntries, pendingEntries);
  assert.deepEqual(persistedEntries(), pendingEntries);
  assert.equal(localStorage.getItem('tidapp-inventory-pending:u1'), stock);
});

test('partial offline response removes only confirmed own rows and refreshes review and payroll', async () => {
  const pendingEntries = ['created', 'rejected', 'missing', 'another-owner'].map(localId => ({ localId, ownerUserId: localId === 'another-owner' ? 'u2' : user.id, date: '2026-10-05', hours: 7.25, projectId: 'p1', activityId: 'a1', billable: true, createdAt: '2026-10-05T15:00:00Z' }));
  localStorage.setItem('tidapp-offline', JSON.stringify({ version: 2, state: { pendingEntries } }));
  offline.useOfflineStore.getState().refresh();
  offline.useOfflineStore.setState({ isOnline: true });
  const sent = [];
  const cache = client();
  [...timeKeys, ...projectKeys].forEach(key => cache.setQueryData(key, {}));
  setup(() => React.createElement('h1', null, 'Synktest'), { shell: true, cache, handler: (url, options) => {
    assert.equal(url.pathname, '/api/time-entries/operations'); const body = JSON.parse(options.body); sent.push(body.requestKey);
    if (body.requestKey === 'created') return { requestKey: body.requestKey, operation: body.operation, outcome: 'CREATED', resultIds: ['server-created'] };
    if (body.requestKey === 'rejected') return Response.json({ code: 'WEEK_APPROVED', error: 'Veckan är attesterad' }, { status: 409 });
    return {};

  } });
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 3), { timeout: 4000 });
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.find(entry => entry.localId === 'missing').syncErrorCode, 'SYNC_RESPONSE_INCOMPLETE'), { timeout: 5000 });
  assert.deepEqual(sent, ['created', 'rejected', 'missing']);
  const remaining = offline.useOfflineStore.getState().pendingEntries;
  assert.equal(remaining.find(entry => entry.localId === 'rejected').syncErrorCode, 'WEEK_APPROVED');
  assert.equal(remaining.find(entry => entry.localId === 'missing').syncErrorCode, 'SYNC_RESPONSE_INCOMPLETE');
  assert.deepEqual(remaining.find(entry => entry.localId === 'another-owner'), pendingEntries[3]);
  [...timeKeys, ...projectKeys].forEach(key => assert.equal(cache.getQueryState(key).isInvalidated, true, JSON.stringify(key)));
});

test('time form reads old cached projects during options failure and preserves unsynced time', async () => {
  offline.useOfflineStore.setState({ isOnline: false, pendingEntries: [] });
  localStorage.setItem('tidapp-reference-projects:u1', JSON.stringify([{ ...project, metrics: { totalHours: 200 }, defaultRate: 500 }]));
  localStorage.setItem('tidapp-reference-activities:u1', JSON.stringify([activity]));
  const requested = [];
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-05', handler: url => {
    requested.push(url.pathname);
    if (url.pathname === '/api/projects/options') return Response.json({ error: 'Tillfälligt nätfel' }, { status: 503 });
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const picker = await view.findByRole('combobox', { name: 'Projekt' });
  fireEvent.focus(picker); fireEvent.change(picker, { target: { value: 'Montageprojekt' } });
  fireEvent.click(await view.findByRole('option', { name: /0042 · Montageprojekt/ }));
  fireEvent.click(view.getByRole('button', { name: 'Montage', exact: true }));
  const preset = view.getByRole('button', { name: '7,5 h', exact: true });
  assert.equal(preset.getAttribute('aria-pressed'), 'false');
  fireEvent.click(preset);
  assert.equal(preset.getAttribute('aria-pressed'), 'true');
  assert.equal(view.getByRole('textbox', { name: 'Antal timmar' }).value, '7,5');
  fireEvent.change(view.getByRole('textbox', { name: 'Antal timmar' }), { target: { value: '7,25' } });
  assert.equal(preset.getAttribute('aria-pressed'), 'false');
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  try {
    fireEvent.click(view.getByRole('button', { name: 'Spara tidrad' }));
    await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1));
    assert.equal(persistedEntries().length, 1);
  } finally { onlineManager.setOnline(true); }
  const saved = offline.useOfflineStore.getState().pendingEntries[0];
  assert.equal(saved.hours, 7.25); assert.equal(saved.ownerUserId, 'u1'); assert.equal(saved.projectId, 'p1');
  assert.ok(requested.includes('/api/projects/options'));
  assert.equal(requested.includes('/api/projects'), false);
});

const colleague = { ...user, id: 'u2', name: 'Sara Lind', role: 'EMPLOYEE' };

function setupReportingForOther(getPeople, { online = true, editing = false, getDay = () => [] } = {}) {
  const sent = [], days = [];
  offline.useOfflineStore.setState({ isOnline: online, pendingEntries: [] });
  const result = setup(TimeEntry, { path: editing ? '/time-entry?id=e1' : '/time-entry?date=2026-10-06&userId=u2', handler: (url, options) => {
    if (url.pathname === '/api/users') return getPeople();
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [{ ...activity, category: 'INTERNAL', name: 'Internt arbete' }];
    if (url.pathname === '/api/time-entries') { days.push(url.searchParams.get('userId')); return getDay(); }
    if (url.pathname === '/api/time-entries/e1') return { id: 'e1', userId: 'u2', revision: 1, date: '2026-10-06', hours: 2, activityId: activity.id, status: 'DRAFT' };
    if (url.pathname === '/api/time-entries/operations') {
      const body = JSON.parse(options.body);
      sent.push(body);
      return { requestKey: body.requestKey, operation: body.operation, outcome: 'CREATED', resultIds: ['new-entry'] };
    }
  } });
  return { ...result, sent, days };
}

test('time recipient cannot silently become self while loading or after failure, retry keeps the filled form', async () => {
  let fail;
  const response = new Promise(resolve => { fail = resolve; });
  let attempts = 0;
  const { view, sent, days } = setupReportingForOther(() => ++attempts === 1 ? response : [user, colleague]);
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  fireEvent.click(view.getByRole('button', { name: '2 h' }));
  const select = view.getByLabelText('Anställd');
  const save = view.getByRole('button', { name: 'Spara tidrad' });
  assert.equal(select.value, colleague.id);
  assert.match(select.selectedOptions[0].textContent, /Hämtar/);
  assert.equal(save.disabled, true);
  await act(async () => { fail(Response.json({ error: 'Nätfel' }, { status: 503 })); });
  const retry = await view.findByRole('button', { name: 'Hämta personallistan igen' });
  assert.equal(select.value, colleague.id);
  assert.notEqual(select.selectedOptions[0].textContent, 'Jag själv');
  assert.equal(save.disabled, true);
  assert.equal(view.getByRole('button', { name: 'Kopiera från dag' }).disabled, true);
  await act(async () => { fireEvent.submit(save.form); });
  assert.equal(sent.length, 0);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  assert.deepEqual(days, []);
  fireEvent.click(retry);
  await waitFor(() => assert.equal(select.selectedOptions[0].textContent, colleague.name));
  assert.deepEqual(days, [colleague.id]);
  assert.equal(view.getByLabelText('Antal timmar').value, '2');
  await waitFor(() => assert.equal(save.disabled, false));
  fireEvent.click(save);
  await waitFor(() => assert.equal(sent.length, 1));
  assert.equal(sent[0].payload.userId, colleague.id);
  assert.equal(sent[0].payload.hours, 2);
});

test('unknown recipient blocks offline writes until the user deliberately chooses self', async () => {
  const { view } = setupReportingForOther(() => [user, { ...colleague, role: 'ACCOUNTANT' }], { online: false });
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  fireEvent.click(view.getByRole('button', { name: '2 h' }));
  const save = view.getByRole('button', { name: 'Spara tidrad' });
  assert.equal(save.disabled, true);
  await act(async () => { fireEvent.submit(save.form); });
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  fireEvent.change(view.getByLabelText('Anställd'), { target: { value: '' } });
  fireEvent.click(save);
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries[0]?.write.payload.userId, user.id));
});

test('cached names stay paired with the right offline recipient if a directory refresh fails', async () => {
  localStorage.setItem('tidapp-reference-users:u1', JSON.stringify([user, colleague]));
  const { view } = setupReportingForOther(() => Response.json({ error: 'Nätfel' }, { status: 503 }), { online: false });
  await view.findByText('Visar senast hämtade personallista.');
  assert.equal(view.getByLabelText('Anställd').selectedOptions[0].textContent, colleague.name);
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  fireEvent.click(view.getByRole('button', { name: '2 h' }));
  fireEvent.click(view.getByRole('button', { name: 'Spara tidrad' }));
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries[0]?.write.payload.userId, colleague.id));
});

test('a failed daily check keeps the form and can be retried before an online save', async () => {
  let fail, attempts = 0;
  const first = new Promise(resolve => { fail = resolve; });
  const day = { id: 'existing', date: '2026-10-06', userId: colleague.id, hours: 20, activity, project };
  const { view, sent } = setupReportingForOther(() => [user, colleague], { getDay: () => ++attempts === 1 ? first : [day] });
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  const hours = view.getByLabelText('Antal timmar');
  fireEvent.change(hours, { target: { value: '8' } });
  const save = view.getByRole('button', { name: 'Spara tidrad' });
  await waitFor(() => assert.equal(attempts, 1));
  assert.equal(save.disabled, true);
  await act(async () => { fail(Response.json({ error: 'Nätfel' }, { status: 503 })); });
  const retry = await view.findByRole('button', { name: 'Hämta dagens tid igen' });
  assert.equal(save.disabled, true);
  fireEvent.submit(save.form);
  assert.equal(sent.length, 0);
  fireEvent.click(retry);
  await view.findByText(/Övriga rader är 20 h/);
  assert.equal(hours.value, '8');
  assert.equal(save.disabled, true);
  fireEvent.change(hours, { target: { value: '4' } });
  assert.equal(save.disabled, false);
});

test('an offline day without server data can still be queued for validation on sync', async () => {
  const { view } = setupReportingForOther(() => [user, colleague], { online: false, getDay: () => Response.error() });
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  fireEvent.click(view.getByRole('button', { name: '2 h' }));
  await view.findByText(/Dagens timmar kontrolleras när du synkar/);
  fireEvent.click(view.getByRole('button', { name: 'Spara tidrad' }));
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries[0]?.hours, 2));
});

test('new entries show hour errors by the input, count local hours and never queue an invalid save', async () => {
  const { view, cache } = setupReportingForOther(() => [user, colleague], { online: false });
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  const hours = view.getByRole('textbox', { name: 'Antal timmar' });
  const save = view.getByRole('button', { name: 'Spara tidrad' });
  await waitFor(() => assert.equal(view.getByLabelText('Anställd').selectedOptions[0].textContent, colleague.name));
  const day = { id: 'existing', date: '2026-10-06', userId: colleague.id, hours: 15, activity, project };
  await act(async () => { cache.setQueryData(['timeEntries', 'day', day.date, colleague.id], [day]); });
  for (const value of ['1,234', '1.234', '1e1', '7,500']) {
    fireEvent.change(hours, { target: { value } });
    assert.equal(hours.getAttribute('aria-invalid'), 'true');
    assert.match(document.getElementById(hours.getAttribute('aria-describedby')).textContent, /högst två decimaler/);
    assert.equal(save.disabled, true);
    fireEvent.submit(save.form);
  }
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  fireEvent.change(hours, { target: { value: '9,01' } });
  await view.findByText(/Övriga rader är 15 h/);
  assert.equal(save.disabled, true);
  fireEvent.change(hours, { target: { value: '9' } });
  assert.equal(save.disabled, false);
  await act(async () => { writes.enqueueTimeWrite({ operation: 'CREATE', payload: { ...day, hours: 1.75, activityId: activity.id, billable: false } }); });
  await view.findByText(/Övriga rader är 16,75 h/);
  assert.equal(save.disabled, true);
  fireEvent.change(hours, { target: { value: '6,75' } });
  fireEvent.click(view.getByRole('button', { name: '+0,5' }));
  assert.equal(hours.value, '7,25');
  assert.equal(save.disabled, false);
  fireEvent.click(save);
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 2));
  assert.equal(offline.useOfflineStore.getState().pendingEntries[1].write.payload.hours, 7.25);
});

test('an edit excludes its own row, checks a changed day and keeps historical hours on a note edit', async () => {
  const old = { id: 'e1', revision: 1, userId: user.id, date: '2026-10-05', projectId: project.id, activityId: activity.id, hours: 1.234, billable: true, status: 'SUBMITTED' };
  const { view } = setup(TimeEntry, { path: '/time-entry?id=e1', handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries/e1') return old;
    if (url.pathname === '/api/time-entries') {
      const date = url.searchParams.get('from');
      return date === old.date ? [old, { ...old, id: 'other', hours: 23 }] : [{ ...old, id: 'target', date, hours: 24 }];
    }
  } });
  const hours = await view.findByRole('textbox', { name: 'Antal timmar' });
  const save = view.getByRole('button', { name: 'Uppdatera tidrad' });
  await waitFor(() => assert.equal(hours.value, '1,234'));
  assert.equal(save.disabled, false);
  fireEvent.change(hours, { target: { value: '1,01' } });
  await view.findByText(/Övriga rader är 23 h/);
  assert.equal(save.disabled, true);
  fireEvent.change(hours, { target: { value: '1' } });
  assert.equal(save.disabled, false);
  fireEvent.change(view.getByLabelText('Datum'), { target: { value: '2026-10-06' } });
  await view.findByText(/Övriga rader är 24 h/);
  assert.equal(save.disabled, true);
});

test('a late day-limit rejection refreshes the day and lets the user correct the same draft', async () => {
  offline.useOfflineStore.setState({ isOnline: true });
  let posted = 0;
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-06', handler: url => {
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [{ ...activity, category: 'INTERNAL', name: 'Internt arbete' }];
    if (url.pathname === '/api/time-entries') return posted ? [{ id: 'outside', userId: 'u1', date: '2026-10-06', hours: 20, activity, project }] : [];
    if (url.pathname === '/api/time-entries/operations') {
      posted++;
      if (posted === 1) throw new Error('Tillfälligt nätfel');
      return Response.json({ code: 'DAY_HOURS_LIMIT', error: 'Högst 24 timmar.' }, { status: 400 });
    }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Internt arbete' }));
  fireEvent.click(view.getByRole('button', { name: '7,5 h' }));
  fireEvent.click(view.getByRole('button', { name: 'Spara tidrad' }));
  const retry = await view.findByRole('button', { name: 'Kontrollera sparandet' });
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, true));
  fireEvent.click(retry);
  const recover = await view.findByRole('button', { name: 'Behåll mina uppgifter och hämta senaste version' });
  assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, false);
  fireEvent.click(recover);
  await view.findByText(/Övriga rader är 20 h/);
  assert.equal(view.getByLabelText('Antal timmar').value, '7,5');
  fireEvent.click(view.getByRole('button', { name: '4 h' }));
  assert.equal(view.getByRole('button', { name: 'Spara tidrad' }).disabled, false);
  assert.equal(posted, 2);
});

test('a missing name also blocks edits, including after a directory refresh', async () => {
  let people = [user, colleague];
  const { view, cache, sent } = setupReportingForOther(() => people, { editing: true });
  const select = await view.findByLabelText('Anställd');
  const save = view.getByRole('button', { name: 'Uppdatera tidrad' });
  await waitFor(() => assert.equal(select.selectedOptions[0].textContent, colleague.name));
  assert.equal(save.disabled, false);
  people = [user];
  await act(() => cache.invalidateQueries({ queryKey: ['users'] }));
  await waitFor(() => assert.equal(save.disabled, true));
  assert.equal(select.value, colleague.id);
  await act(async () => { fireEvent.submit(save.form); });
  assert.equal(sent.length, 0);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('approval opens only a matching submitted person and week and distinguishes sync from self approval', async () => {
  const pending = { localId: 'offline', ownerUserId: user.id, ownerCompanyId: user.companyId };
  offline.useOfflineStore.setState({ pendingEntries: [pending] });
  const lock = { id: 'w1', userId: 'u2', user: colleague, status: 'SUBMITTED', weekStartDate: '2026-10-05', totalHours: 8, isCompleteForApproval: true };
  const requests = [];
  const row = { ...approvedTime, userId: 'u2', revision: 1, date: lock.weekStartDate, activityId: 'sem', projectId: null, activity: { id: 'sem', category: 'ABSENCE', name: 'Semester' }, hours: 8 };
  const { view, router } = setup(Approval, { path: '/approval?date=2026-10-05&userId=u2', actor: { ...user, role: 'SUPERVISOR' }, handler: (url, options) => {
    if (url.pathname === '/api/week-locks') return [
      { ...lock, id: 'w2', weekStartDate: '2026-10-12' }, lock,
      { ...lock, id: 'mine', userId: user.id, user },
    ];
    requests.push([url.pathname, url.searchParams.get('userId'), options.method || 'GET']);
    return { entries: [row], summary: { totalHours: 8 } };
  } });
  await view.findAllByText('Semester', { exact: false });
  assert.deepEqual(requests, [['/api/time-entries/week/2026-10-05', 'u2', 'GET']]);
  assert.equal(view.getAllByRole('button', { name: 'Synka först' }).length, 3);
  assert.ok(view.getAllByRole('button', { name: 'Synka först' }).every(button => button.disabled));
  assert.ok(view.getAllByRole('button', { name: 'Neka eller skicka tillbaka' }).every(button => button.disabled));
  assert.equal(view.queryByText('Saknar projekt'), null);
  assert.equal(view.queryByText('Intern tid'), null);
  assert.equal(view.queryByText('Egen vecka'), null);
  assert.equal(view.queryByText(/Endast admin kan/), null);
  const ids = [...document.querySelectorAll('[id]')].map(element => element.id);
  assert.equal(new Set(ids).size, ids.length);
  const edit = new URL(view.getAllByRole('link', { name: 'Ändra' })[0].href);
  assert.equal(edit.searchParams.get('return'), '/approval?date=2026-10-05&userId=u2');
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [{ ...pending, ownerCompanyId: 'other' }] }); });
  fireEvent.click(await view.findByRole('button', { name: 'Godkänn' }));
  assert.ok(view.getByRole('dialog', { name: 'Godkänn vecka' }));
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [pending] }); });
  await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
  assert.equal(requests.length, 1);
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [] }); });
  fireEvent.click(view.getByRole('button', { name: user.name }));
  assert.ok((await view.findAllByRole('button', { name: 'Egen vecka' })).every(button => button.disabled));
  await act(async () => { await router.navigate('/approval?date=2026-10-05&userId=unknown'); });
  await view.findByText(/Den valda veckan finns inte bland/);
  assert.ok(requests.every(request => request[1] !== 'unknown' && request[2] === 'GET'));
});

test('empty approval details cannot be confirmed even when the list says complete', async () => {
  const lock = { id: 'w1', userId: 'u2', user: colleague, status: 'SUBMITTED', weekStartDate: '2026-10-05', totalHours: 8, isCompleteForApproval: true };
  const { view } = setup(Approval, { path: '/approval', handler: url => url.pathname === '/api/week-locks' ? [lock] : { entries: [] } });
  fireEvent.click(await view.findByRole('button', { name: colleague.name }));
  await view.findAllByText('Inga tidrader för veckan');
  const blocked = view.getAllByRole('button', { name: 'Inga tidrader' });
  assert.equal(blocked.length, 3);
  assert.ok(blocked.every(button => button.disabled));
});

test('a changed week requires a fresh list and details before approval', async () => {
  const lock = { id: 'w1', userId: 'u2', user: colleague, status: 'SUBMITTED', weekStartDate: '2026-10-05', entryCount: 1, totalHours: 8, isCompleteForApproval: true };
  let actual = 7.25, loads = 0;
  const { view } = setup(Approval, { path: '/approval?date=2026-10-05&userId=u2', handler: url => {
    if (url.pathname === '/api/week-locks') { loads++; return [lock]; }
    return { weekLock: lock, entries: [{ ...team().users[0].entries[0], hours: actual }], summary: { totalHours: actual } };
  } });
  const region = within(await view.findByRole('region', { name: 'Veckor som väntar på attest' }));
  await region.findByRole('alert');
  assert.equal(region.getByRole('button', { name: 'Läs in igen' }).disabled, true);
  assert.equal(view.queryByRole('button', { name: 'Godkänn vecka' }), null);
  actual = 8;
  fireEvent.click(region.getByRole('button', { name: 'Försök igen' }));
  await waitFor(() => assert.equal(region.getByRole('button', { name: 'Godkänn' }).disabled, false));
  assert.equal(loads, 2);
  assert.equal(region.getAllByText('Saknas').length, 4, 'only weekdays without time are marked as missing');
});

test('a changed revision closes confirmation and rejection requires the actual reviewed rows without pending time', async () => {
  const lock = { id: 'w1', userId: 'u2', user: colleague, status: 'SUBMITTED', weekStartDate: '2026-10-05', totalHours: 8, isCompleteForApproval: true };
  let version = 1;
  const decisions = [];
  const row = () => ({ ...team().users[0].entries[0], userId: 'u2', revision: version, note: 'Kommentar ' + version });
  const { view, cache } = setup(Approval, { path: '/approval?date=2026-10-05&userId=u2', handler: (url, opts) => {
    if (url.pathname === '/api/week-locks') return [lock];
    if (url.pathname === '/api/time-entries/week/2026-10-05') return { weekLock: lock, entries: [row()], summary: { totalHours: 8 } };
    if (opts.method === 'POST') {
      decisions.push([url.pathname, JSON.parse(opts.body)]);
      version++;
      return Response.json({ error: 'Granska igen', code: 'WEEK_REVIEW_CHANGED' }, { status: 409 });
    }
  } });
  const region = within(await view.findByRole('region', { name: 'Veckor som väntar på attest' }));
  fireEvent.click(await region.findByRole('button', { name: 'Godkänn' }));
  assert.ok(view.getByRole('dialog', { name: 'Godkänn vecka' }));
  version++;
  await act(async () => { cache.setQueryData(['weekDetails', lock.id], old => ({ ...old, entries: [row()] })); });
  await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
  fireEvent.click(region.getByRole('button', { name: 'Neka eller skicka tillbaka' }));
  fireEvent.change(region.getByLabelText('Anledning till nekande'), { target: { value: 'Rätta projektet' } });
  const pending = { localId: 'offline', ownerUserId: user.id, ownerCompanyId: user.companyId };
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [pending] }); });
  assert.equal(region.queryAllByRole('button', { name: 'Neka vecka' }).length, 0);
  assert.equal(region.getByRole('button', { name: 'Neka eller skicka tillbaka' }).disabled, true);
  assert.equal(decisions.length, 0);
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [] }); });
  fireEvent.click(region.getByRole('button', { name: 'Neka eller skicka tillbaka' }));
  fireEvent.change(region.getByLabelText('Anledning till nekande'), { target: { value: 'Rätta projektet' } });
  fireEvent.click(region.getByRole('button', { name: 'Neka vecka' }));
  await region.findByText(/Kommentar 3/);
  assert.deepEqual(decisions, [['/api/week-locks/w1/reject', { comment: 'Rätta projektet', reviewedEntries: [{ id: 'e0', revision: 2 }] }]]);
  assert.equal(region.queryAllByRole('button', { name: 'Neka vecka' }).length, 0);
});

test('confirming an approval invalidates a previously cached payroll report and week', async () => {
  let approved = false;
  const lock = { id: 'w1', userId: 'u2', user: { id: 'u2', name: 'Annan person' }, status: 'SUBMITTED', weekStartDate: '2026-10-05', totalHours: 40, isCompleteForApproval: true };
  const { view, cache } = setup(Approval, { path: '/approval', handler: (url, options) => {
    if (url.pathname === '/api/week-locks') return [{ ...lock, status: approved ? 'APPROVED' : 'SUBMITTED' }];
    if (url.pathname === '/api/time-entries/week/2026-10-05') return { entries: team().users[0].entries, summary: { totalHours: 40 } };
    if (url.pathname === '/api/week-locks/w1/approve') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { reviewedEntries: team().users[0].entries.map(({ id, revision }) => ({ id, revision })) });
      approved = true;
      return { ...lock, status: 'APPROVED' };
    }
  } });
  cache.setQueryData(['report', 'payroll', '2026-10'], { previous: true });
  cache.setQueryData(['week', '2026-10-05'], { weekLock: lock });
  fireEvent.click(await view.findByRole('button', { name: 'Annan person' }));
  const table = view.getByRole('region', { name: 'Veckor som väntar på attest' });
  await waitFor(() => assert.equal(within(table).getAllByRole('button', { name: 'Godkänn', exact: true })[0].disabled, false));
  fireEvent.click(within(table).getAllByRole('button', { name: 'Godkänn', exact: true })[0]);
  const dialog = view.getByRole('dialog', { name: 'Godkänn vecka' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Godkänn vecka' }));
  await waitFor(() => assert.equal(approved, true));
  assert.equal(cache.getQueryState(['report', 'payroll', '2026-10']).isInvalidated, true);
  assert.equal(cache.getQueryState(['week', '2026-10-05']).isInvalidated, true);
});


test('journal is durable before network and reload retries the identical key after a lost response', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: true });
  const operation = { operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: 'p1', activityId: 'a1', hours: 8, billable: true } };
  const sent = [];
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body); sent.push(request);
    const persisted = persistedEntries();
    assert.equal(persisted[0].localId, request.requestKey);
    assert.deepEqual(persisted[0].write, operation);
    throw new Error('SYNTHETIC response lost after server commit');
  };
  await assert.rejects(writes.saveTimeWrite(operation));
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1);
  offline.useOfflineStore.getState().refresh();
  const row = offline.useOfflineStore.getState().pendingEntries[0];
  assert.equal(row.retryable, true); assert.equal(row.mayHaveCommitted, true);
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body); sent.push(request);
    return Response.json({ requestKey: request.requestKey, operation: request.operation, outcome: 'REPLAYED', resultIds: ['e1'], resourceExists: true });
  };
  await writes.dispatchTimeWrite(row);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('local storage failure prevents transport and leaves journal untouched', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: true });
  const prototype = Object.getPrototypeOf(localStorage), original = prototype.setItem;
  let called = false; globalThis.fetch = async () => { called = true; throw new Error('must not send'); };
  prototype.setItem = () => { throw new Error('SYNTHETIC storage full'); };
  try {
    await assert.rejects(writes.saveTimeWrite({ operation: 'DELETE', id: 'e1', revision: 1 }), /storage full/);
    assert.equal(called, false); assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  } finally { prototype.setItem = original; }
});

test('malformed single-row and vacation acknowledgements preserve the original operation and exact retry key', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-only' });
  const cases = [
    { operation: { operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: project.id, activityId: activity.id, hours: 2, billable: true } }, ids: ['new1'], invalid: [[], [''], 'abc', ['a', 'b'], [9]] },
    { operation: { operation: 'WEEK_VACATION', payload: { weekStart: '2026-10-05', userId: user.id, activityId: activity.id, hoursPerDay: 8 } }, ids: ['mon','tue','wed','thu','fri'], invalid: [['mon'], ['mon','tue','wed','thu',''], ['mon','tue','wed','thu','mon']] },
  ];
  for (const { operation, ids, invalid } of cases) {
    const stored = writes.enqueueTimeWrite(operation);
    const requests = [];
    let response;
    globalThis.fetch = async (_, options) => { requests.push(JSON.parse(options.body)); return Response.json({ requestKey: stored.localId, operation: operation.operation, outcome: 'REPLAYED', ...response }); };
    for (response of [...invalid.map(resultIds => ({ resultIds })), { resultIds: ids, operation: 'DELETE' }, { resultIds: ids, operation: null }]) {
      await assert.rejects(writes.dispatchTimeWrite(stored));
      assert.equal(offline.useOfflineStore.getState().pendingEntries[0].localId, stored.localId);
      assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, true);
    }
    response = { resultIds: ids };
    await writes.dispatchTimeWrite(stored);
    assert.equal(persistedEntries().length, 0);
    for (const request of requests) assert.deepEqual(request, { ...operation, requestKey: stored.localId });
  }
});

test('a stale saved reference cannot dispatch a terminal or changed-owner operation', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-only' });
  const operation = { operation: 'DELETE', id: 'e1', revision: 1 };
  const first = writes.enqueueTimeWrite(operation);
  let posts = 0;
  globalThis.fetch = async (_, options) => {
    posts++;
    const request = JSON.parse(options.body);
    return Response.json({ requestKey: request.requestKey, operation: request.operation, outcome: 'DELETED', resultIds: ['e1'] });
  };
  await writes.dispatchTimeWrite(first);
  // Simulate a stale in-memory tab which has not observed the receipt event.
  offline.useOfflineStore.setState({ pendingEntries: [first] });
  const receipt = await writes.dispatchTimeWrite(first);
  assert.equal(receipt.requestKey, first.localId);
  assert.equal(receipt.outcome, 'DELETED');
  assert.equal(posts, 1);
  assert.equal(persistedEntries().length, 0);
  const second = writes.enqueueTimeWrite(operation);
  offline.useOfflineStore.getState().updateOperation(second.localId, { retryable: false, syncErrorCode: 'WEEK_APPROVED', syncError: 'Avvisat' });
  await offline.discardPendingEntry(second.localId, writes.ownsOperation);
  offline.useOfflineStore.setState({ pendingEntries: [second] });
  await assert.rejects(writes.dispatchTimeWrite(second), /avslutat/);
  assert.equal(posts, 1);
  const third = writes.enqueueTimeWrite(operation);
  auth.useAuthStore.setState({ user: { ...user, companyId: 'other-company' }, token: 'another-synthetic' });
  await assert.rejects(writes.dispatchTimeWrite(third), /annat konto/);
  assert.equal(posts, 1);
  assert.equal(persistedEntries()[0].localId, third.localId);
});

test('older-client storage removal preserves the original row but stops automatic and manual transport', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-only' });
  const row = { localId: 'older-key', ownerUserId: user.id, ownerCompanyId: user.companyId, date: '2026-10-05', hours: 2, projectId: project.id, activityId: activity.id, billable: true, createdAt: '2026-10-05T07:00:00Z' };
  const oldValue = JSON.stringify({ version: 3, state: { pendingEntries: [row] } });
  const newValue = JSON.stringify({ version: 3, state: { pendingEntries: [] } });
  localStorage.setItem('tidapp-offline', oldValue);
  offline.useOfflineStore.getState().refresh();
  const stale = offline.useOfflineStore.getState().pendingEntries[0];
  localStorage.setItem('tidapp-offline', newValue);
  // Do not fire a storage event: dispatch itself must verify the latest blob.
  let posts = 0; globalThis.fetch = async () => { posts++; throw new Error('must not send'); };
  await assert.rejects(writes.dispatchTimeWrite(stale));
  await assert.rejects(writes.dispatchTimeWrite(stale, true));
  assert.equal(posts, 0);
  const retained = offline.useOfflineStore.getState().pendingEntries[0];
  assert.equal(retained.localId, row.localId);
  assert.equal(retained.syncErrorCode, 'LEGACY_SYNC_REQUIRES_REVIEW');
  assert.equal(retained.hours, row.hours);
  const { PendingTimeWrites } = await vite.ssrLoadModule('/src/components/PendingTimeWrites.tsx');
  offline.useOfflineStore.setState({ isOnline: true });
  const { view } = setup(PendingTimeWrites, { handler: () => { posts++; throw new Error('manual reconciliation must not send'); } });
  const details = view.getByText('Visa underlag för manuell kontroll');
  details.closest('details').open = true;
  const close = view.getByRole('button', { name: 'Dokumentera manuell avstämning' });
  assert.equal(close.disabled, true);
  fireEvent.change(view.getByRole('textbox', { name: /Referens till kontrollerat serverunderlag/ }), { target: { value: 'Tidrad e1 avstämd 2026-10-06' } });
  assert.equal(close.disabled, true);
  fireEvent.click(view.getByRole('checkbox', { name: /Jag har stängt alla äldre flikar/ }));
  assert.equal(close.disabled, false);
  fireEvent.click(close);
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0));
  assert.equal(posts, 0);
  assert.equal(localStorage.getItem('tidapp-offline:v4:terminal:older-key'), 'reconciled');
  const reviewKey = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).find(key => key.startsWith('tidapp-offline:v4:review:older-key:'));
  assert.equal(JSON.parse(localStorage.getItem(reviewKey)).record.entry.localId, row.localId);
  assert.equal(JSON.parse(localStorage.getItem(reviewKey)).record.entry.hours, row.hours);
});

test('missing projected/durable row cannot silently create a new request key for a still-filled pending form', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-only' });
  offline.useOfflineStore.setState({ isOnline: false });
  const row = writes.enqueueTimeWrite({ operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: project.id, activityId: activity.id, hours: 2, billable: true } });
  let posts = 0;
  const { view } = setup(TimeEntry, { path: '/time-entry?pending=' + row.localId, handler: (url, opts) => {
    if (opts.method === 'POST') { posts++; throw new Error('must not send'); }
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const hours = await view.findByRole('textbox', { name: 'Antal timmar' });
  assert.equal(hours.value, '2');
  await act(async () => { offline.useOfflineStore.setState({ pendingEntries: [] }); });
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries[0]?.localId, row.localId));
  await act(async () => {
    localStorage.removeItem('tidapp-offline:v4:row:' + encodeURIComponent(row.localId));
    offline.useOfflineStore.getState().refresh();
    offline.useOfflineStore.setState({ isOnline: true });
  });
  assert.ok(await view.findByText(/Det tidigare sparförsöket saknar en lokal kvittens\. Ändra inte/));
  assert.equal(hours.value, '2');
  assert.equal(view.getByRole('button', { name: 'Spara tidrad' }).disabled, true);
  fireEvent.submit(hours.closest('form'));
  assert.equal(posts, 0);
  assert.equal(persistedEntries().length, 0);
});

test('delete and vacation survive offline reload; another owner cannot dispatch them', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: false });
  const deletion = { operation: 'DELETE', id: 'e1', revision: 4 };
  assert.equal(await writes.saveTimeWrite(deletion), null);
  assert.equal(await writes.saveTimeWrite(deletion), null);
  assert.equal(await writes.saveTimeWrite({ operation: 'WEEK_VACATION', payload: { weekStart: '2026-10-05', userId: user.id, hoursPerDay: 8 } }), null);
  offline.useOfflineStore.getState().refresh();
  const rows = offline.useOfflineStore.getState().pendingEntries;
  assert.equal(rows.length, 2); assert.equal(rows[0].write.revision, 4);
  auth.useAuthStore.setState({ user: { ...user, id: 'someone-else' } });
  let called = false; globalThis.fetch = async () => { called = true; };
  await assert.rejects(writes.dispatchTimeWrite(rows[0]), /annat konto/);
  assert.equal(called, false); assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 2);
});

test('rejected edit keeps the draft across refetch and adopts a new revision only on explicit recovery', async () => {
  offline.useOfflineStore.setState({ isOnline: true });
  let revision = 1, posts = 0;
  const row = { id: 'e1', revision, userId: user.id, date: '2026-10-05', projectId: project.id, activityId: activity.id, hours: 8, billable: true, note: 'Original', status: 'SUBMITTED' };
  const { view, cache, router } = setup(TimeEntry, { path: '/time-entry?id=e1', handler: (url, options) => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [row];
    if (url.pathname === '/api/time-entries/e1') return { ...row, revision, hours: revision === 1 ? 8 : 6 };
    if (url.pathname === '/api/time-entries/operations') { posts++; const body = JSON.parse(options.body); assert.equal(body.revision, 1); assert.equal(body.payload.hours, 7.25); return Response.json({ code: 'REVISION_CONFLICT', error: 'Tidraden har ändrats' }, { status: 409 }); }
  } });
  const hours = await view.findByRole('textbox', { name: 'Antal timmar' });
  fireEvent.change(hours, { target: { value: '7,25' } });
  await waitFor(() => assert.equal(view.getByRole('button', { name: 'Uppdatera tidrad' }).disabled, false));
  fireEvent.click(view.getByRole('button', { name: 'Uppdatera tidrad' }));
  await view.findByRole('button', { name: 'Behåll mina uppgifter och hämta senaste version' });
  assert.equal(hours.value, '7,25'); assert.equal(posts, 1);
  revision = 2;
  await act(async () => { await cache.invalidateQueries({ queryKey: ['timeEntry', 'e1'] }); });
  assert.equal(hours.value, '7,25'); assert.equal(router.state.location.pathname, '/time-entry');
  fireEvent.click(view.getByRole('button', { name: 'Behåll mina uppgifter och hämta senaste version' }));
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0));
  assert.equal(hours.value, '7,25');
});

test('saved create can be reopened after reload without sending a new operation', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: false });
  const row = writes.enqueueTimeWrite({ operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: project.id, activityId: activity.id, hours: 7.25, billable: true, note: 'Sparat utkast' } });
  offline.useOfflineStore.getState().refresh();
  const { view } = setup(TimeEntry, { path: `/time-entry?pending=${row.localId}`, handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const hours = await view.findByRole('textbox', { name: 'Antal timmar' });
  assert.equal(hours.value, '7,25'); assert.equal(hours.closest('form').querySelector('fieldset').disabled, true);
  assert.equal(offline.useOfflineStore.getState().pendingEntries[0].localId, row.localId);
});


test('an approved-week conflict keeps the persisted draft when recovery cannot unlock it', async () => {
  offline.useOfflineStore.setState({ isOnline: true });
  let status = 'SUBMITTED';
  const row = { id: 'e1', revision: 1, userId: user.id, date: '2026-10-05', projectId: project.id, activityId: activity.id, hours: 8, billable: true, note: 'Original', status };
  const { view } = setup(TimeEntry, { path: '/time-entry?id=e1', handler: (url) => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [row];
    if (url.pathname === '/api/time-entries/e1') return { ...row, status, revision: status === 'APPROVED' ? 2 : 1 };
    if (url.pathname === '/api/time-entries/operations') { status = 'APPROVED'; return Response.json({ code: 'WEEK_APPROVED', error: 'Veckan är godkänd' }, { status: 409 }); }
  } });
  const hours = await view.findByRole('textbox', { name: 'Antal timmar' });
  fireEvent.change(hours, { target: { value: '7,25' } }); fireEvent.submit(hours.closest('form'));
  fireEvent.click(await view.findByRole('button', { name: 'Kontrollera om veckan är upplåst' }));
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1));
  assert.equal(hours.value, '7,25');
  assert.equal(persistedEntries()[0].write.payload.hours, 7.25);
});

for (const uncertain of [false, true]) {
  test('locked new row keeps exact pending draft through retry and reopen, uncertain=' + uncertain, async () => {
    auth.useAuthStore.setState({ token: 'synthetic-test', user });
    offline.useOfflineStore.setState({ isOnline: true });
    const otherProject = { ...project, id: 'p2', code: '0043', name: 'Montageprojekt 2' };
    const operation = { operation: 'CREATE', payload: { projectId: project.id, activityId: activity.id, userId: user.id, date: '2026-10-05', hours: 1, billable: true, note: 'Extra timme' } };
    const pending = writes.enqueueTimeWrite(operation);
    offline.useOfflineStore.getState().updateOperation(pending.localId, { retryable: false, mayHaveCommitted: uncertain, syncErrorCode: 'WEEK_APPROVED', syncError: 'Veckan är godkänd' });
    const original = { id: 'e0', revision: 1, ...operation.payload, hours: 7, status: 'APPROVED' };
    let locked = true;
    const saved = new Map(), attempts = [];
    const handler = (url, options) => {
      if (url.pathname === '/api/projects/options') return [project, otherProject];
      if (url.pathname === '/api/activities') return [activity];
      if (url.pathname === '/api/users') return [user];
      if (url.pathname === '/api/time-entries') return [original, ...saved.values()];
      if (url.pathname === '/api/time-entries/operations') {
        const request = JSON.parse(options.body); attempts.push(request);
        assert.deepEqual(request, { ...operation, requestKey: pending.localId });
        if (saved.has(request.requestKey)) return { requestKey: request.requestKey, operation: 'CREATE', outcome: 'REPLAYED', resultIds: [saved.get(request.requestKey).id] };
        if (locked) return Response.json({ code: 'WEEK_APPROVED', error: 'Veckan är godkänd' }, { status: 409 });
        saved.set(request.requestKey, { id: 'e1', revision: 1, ...request.payload });
        return { requestKey: request.requestKey, operation: 'CREATE', outcome: 'CREATED', resultIds: ['e1'] };
      }
    };
    const path = '/time-entry?pending=' + pending.localId;
    let { view } = setup(TimeEntry, { path, handler });
    const persisted = persistedEntries;
    const findCheck = v => v.findByRole('button', { name: /Kontrollera.*veckan/i });
    assert.equal((await view.findByRole('textbox', { name: 'Antal timmar' })).value, '1');
    fireEvent.click(await findCheck(view));
    await waitFor(() => assert.equal(attempts.length, 1));
    await waitFor(() => assert.equal(persisted()[0].attempts, 1));
    assert.equal(saved.size, 0);
    assert.equal(persisted().length, 1);
    assert.equal(persisted()[0].localId, pending.localId);
    assert.deepEqual(persisted()[0].write, operation);
    assert.equal(persisted()[0].syncErrorCode, 'WEEK_APPROVED');
    cleanup();
    offline.useOfflineStore.getState().refresh();
    offline.useOfflineStore.setState({ isOnline: true });
    ({ view } = setup(TimeEntry, { path, handler }));
    assert.equal((await view.findByRole('textbox', { name: 'Antal timmar' })).value, '1');
    locked = false;
    fireEvent.click(await findCheck(view));
    await waitFor(() => assert.equal(persisted().length, 0));
    assert.equal(attempts.length, 2);
    assert.equal(saved.size, 1);
    assert.equal(saved.get(pending.localId).projectId, project.id);
    assert.equal(saved.get(pending.localId).userId, user.id);
    assert.equal(saved.get(pending.localId).date, operation.payload.date);
    assert.equal(saved.get(pending.localId).hours + original.hours, 8);
  });
}

test('unlocked weeks are labelled as unlocked and cannot be unlocked again', async () => {
  const { view } = setup(Approval, { path: '/approval', handler: url => {
    if (url.pathname === '/api/week-locks') return [{ id: 'w1', userId: 'u2', user: { id: 'u2', name: 'Testkollega' }, status: 'DRAFT', weekStartDate: '2026-10-05', totalHours: 40 }];
  } });
  await view.findByText('Upplåst');
  assert.equal(view.queryByText('Nekad'), null);
  assert.equal(view.queryByRole('button', { name: 'Öppna vecka' }), null);
});

test('week follows browser back and forward and preserves the selected employee', async () => {
  const { view, router } = setup(WeekView, { path: '/week?date=2026-10-05&userId=u2', handler: url => {
    assert.equal(url.searchParams.get('userId'), 'u2');
    assert.match(url.pathname, /\/time-entries\/week\/2026-10-(05|12)$/);
    return { weekUser: colleague, entries: [], summary: { totalHours: 0 }, weekLock: null };
  } });
  await view.findByRole('heading', { name: 'Sara Lind · vecka 41' });
  fireEvent.click(view.getByRole('button', { name: 'Nästa vecka' }));
  await view.findByRole('heading', { name: 'Sara Lind · vecka 42' });
  assert.equal(router.state.location.search, '?date=2026-10-12&userId=u2');
  await act(() => router.navigate(-1));
  await view.findByRole('heading', { name: 'Sara Lind · vecka 41' });
  await act(() => router.navigate(1));
  await view.findByRole('heading', { name: 'Sara Lind · vecka 42' });
});

test('a colleague week shows the person in the header and deletion, and returns to my own week on the same date', async () => {
  const entry = { id: 'e1', userId: colleague.id, revision: 1, date: '2026-10-06', hours: 7.25, project, activity, status: 'DRAFT' };
  const { view, router } = setup(WeekView, { shell: true, path: '/week?date=2026-10-05&userId=u2', handler: url => {
    if (url.pathname === '/api/time-entries/week/2026-10-05') return url.searchParams.has('userId')
      ? { weekUser: colleague, entries: [entry], summary: { totalHours: 7.25 } }
      : { entries: [], summary: { totalHours: 0 } };
  } });
  await view.findByRole('heading', { name: 'Sara Lind · vecka 41' });
  assert.equal(view.queryAllByRole('link', { name: 'Min vecka', current: 'page' }).length, 0);
  fireEvent.click(view.getByRole('button', { name: 'Ta bort tidrad' }));
  const dialog = view.getByRole('dialog');
  for (const text of ['Sara Lind', '6 oktober 2026', '7,25 h', '0042', 'Montageprojekt']) assert.ok(dialog.textContent.includes(text), text);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
  fireEvent.click(view.getByRole('link', { name: 'Visa min vecka' }));
  await view.findByRole('heading', { name: 'Vecka 41' });
  assert.equal(router.state.location.search, '?date=2026-10-05');
  assert.equal(view.queryAllByRole('button', { name: 'Ta bort tidrad' }).length, 0);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('vacation names the employee even on an empty week and cannot carry a confirmation across people', async () => {
  offline.useOfflineStore.setState({ isOnline: false });
  const { view, router } = setup(WeekView, { path: '/week?date=2026-10-05&userId=u2', handler: url => ({
    weekUser: url.searchParams.has('userId') ? colleague : undefined, entries: [], summary: { totalHours: 0 },
  }) });
  fireEvent.click(await view.findByRole('button', { name: 'Rapportera hel vecka' }));
  const dialog = view.getByRole('dialog');
  assert.match(dialog.textContent, /Sara Lind/);
  assert.match(dialog.textContent, /5 oktober till 9 oktober 2026/);
  assert.match(dialog.textContent, /40 timmar/);
  await act(() => router.navigate('/week?date=2026-10-05'));
  await view.findByRole('heading', { name: 'Vecka 41' });
  assert.equal(view.queryAllByRole('dialog').length, 0);
  fireEvent.click(view.getByRole('button', { name: 'Rapportera hel vecka' }));
  assert.match(view.getByRole('dialog').textContent, /Testperson/);
  assert.doesNotMatch(view.getByRole('dialog').textContent, /Sara Lind/);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('vacation checks precision before queueing and shows the five-day total for Swedish decimals', async () => {
  offline.useOfflineStore.setState({ isOnline: false });
  const { view } = setup(WeekView, { path: '/week?date=2026-10-05', handler: () => ({
    weekUser: user, entries: [], summary: { totalHours: 0 },
  }) });
  fireEvent.click(await view.findByRole('button', { name: 'Rapportera hel vecka' }));
  const dialog = within(view.getByRole('dialog'));
  const hours = dialog.getByLabelText('Timmar per arbetsdag');
  const save = dialog.getByRole('button', { name: 'Rapportera 40 h' });
  for (const value of ['7.125', '7,125', '7,500', '1e1', '0', '24,01', '']) {
    fireEvent.change(hours, { target: { value } });
    assert.equal(save.disabled, true, value);
    assert.equal(hours.getAttribute('aria-invalid'), 'true');
    assert.match(document.getElementById(hours.getAttribute('aria-describedby')).textContent, /högst två decimaler/);
    fireEvent.click(save);
  }
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  for (const value of ['0,01', '24', '7.25', '7,25']) {
    fireEvent.change(hours, { target: { value } });
    assert.equal(save.disabled, false, value);
    assert.equal(hours.getAttribute('aria-invalid'), 'false');
  }
  fireEvent.click(dialog.getByRole('button', { name: 'Rapportera 36,25 h' }));
  await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1));
  assert.equal(offline.useOfflineStore.getState().pendingEntries[0].write.payload.hoursPerDay, 7.25);
});

test('vacation confirmation and saved operation use the same person and week', async () => {
  offline.useOfflineStore.setState({ isOnline: false });
  const { view } = setup(WeekView, { path: '/week?date=2026-10-07&userId=u2', handler: () => ({
    weekUser: colleague, entries: [], summary: { totalHours: 0 },
  }) });
  fireEvent.click(await view.findByRole('button', { name: 'Rapportera hel vecka' }));
  const dialog = view.getByRole('dialog');
  assert.match(dialog.textContent, /Sara Lind/);
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  try {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rapportera 40 h' }));
    await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1));
    assert.equal(persistedEntries().length, 1);
  } finally { onlineManager.setOnline(true); }
  assert.deepEqual(offline.useOfflineStore.getState().pendingEntries[0].write, {
    operation: 'WEEK_VACATION', payload: { weekStart: '2026-10-05', userId: 'u2', hoursPerDay: 8 },
  });
});

test('confirmed deletion is journaled while React Query is offline', async () => {
  offline.useOfflineStore.setState({ isOnline: false });
  const entry = { id: 'e1', userId: user.id, revision: 1, date: '2026-10-06', hours: 7.25, project, activity, status: 'DRAFT' };
  const { view } = setup(WeekView, { path: '/week?date=2026-10-05', handler: url => {
    assert.equal(url.pathname, '/api/time-entries/week/2026-10-05');
    return { entries: [entry], summary: { totalHours: 7.25 }, weekLock: null };
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Ta bort tidrad' }));
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  try {
    fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Ta bort', exact: true }));
    await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1));
    const [persisted] = persistedEntries();
    assert.equal(persisted.ownerUserId, user.id);
    assert.deepEqual(persisted.write, { operation: 'DELETE', id: entry.id, revision: entry.revision });
  } finally { onlineManager.setOnline(true); }
});

test('a week with missing or mismatched identity cannot be mistaken for my own week', async () => {
  for (const response of [{}, { weekUser: user }, { weekUser: colleague, entries: [{ userId: user.id, date: '2026-10-06', hours: 2 }] },
    { weekUser: colleague, weekLock: { userId: user.id, status: 'DRAFT' } }]) {
    const { view } = setup(WeekView, { path: '/week?date=2026-10-05&userId=u2', handler: () => ({
      entries: [], summary: { totalHours: 0 }, ...response,
    }) });
    await view.findByText('Kunde inte bekräfta vems vecka det är');
    assert.equal(view.queryAllByRole('button', { name: 'Rapportera hel vecka' }).length, 0);
    assert.equal(view.queryAllByRole('link', { name: 'Rapportera' }).length, 0);
    assert.ok(view.getByRole('button', { name: 'Försök igen' }));
    cleanup();
  }
});

test('invalid week dates fall back to the current week without rolling into another month', async () => {
  const monday = new Date();
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const expected = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
  for (const date of ['not-a-date', '2026-02-31', '2026-13-01']) {
    const calls = [];
    const { view } = setup(WeekView, { path: `/week?date=${date}`, handler: url => {
      calls.push(url.pathname);
      return { entries: [], summary: { totalHours: 0 }, weekLock: null };
    } });
    await view.findByRole('heading', { name: /^Vecka \d+$/ });
    await waitFor(() => assert.deepEqual(calls, [`/api/time-entries/week/${expected}`]));
    cleanup();
  }
});

test('an unlocked or rejected own week can be submitted again without changing its time', async () => {
  for (const initial of ['DRAFT', 'REJECTED']) {
    offline.useOfflineStore.setState({ isOnline: true, pendingEntries: [] });
    let status = initial, submits = 0;
    const { view } = setup(WeekView, { path: '/week?date=2026-10-05', handler: (url, options) => {
      if (url.pathname === '/api/time-entries/week/2026-10-05') return { entries: [], summary: { totalHours: 40 }, weekLock: { status, userId: user.id } };
      if (url.pathname === '/api/week-locks/submit') { assert.equal(options.method, 'POST'); assert.deepEqual(JSON.parse(options.body), { weekStartDate: '2026-10-05' }); submits++; status = 'SUBMITTED'; return { status }; }
    } });
    fireEvent.click(await view.findByRole('button', { name: 'Skicka in veckan igen' }));
    await view.findByText('Inskickad');
    assert.equal(submits, 1); assert.equal(view.queryByRole('button', { name: 'Skicka in veckan igen' }), null);
    cleanup();
  }
});

test('week resubmission waits for pending changes and cannot submit another persons week', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: false });
  writes.enqueueTimeWrite({ operation: 'DELETE', id: 'e1', revision: 4 });
  offline.useOfflineStore.setState({ isOnline: true });
  const handler = url => { assert.equal(url.pathname, '/api/time-entries/week/2026-10-05'); return { weekUser: url.searchParams.has('userId') ? colleague : undefined, entries: [], summary: { totalHours: 40 }, weekLock: { status: 'DRAFT' } }; };
  const first = setup(WeekView, { path: '/week?date=2026-10-05', handler });
  assert.equal((await first.view.findByRole('button', { name: 'Skicka in veckan igen' })).disabled, true);
  cleanup();
  const second = setup(WeekView, { path: '/week?date=2026-10-05&userId=u2', handler });
  await second.view.findByText('Upplåst');
  assert.equal(second.view.queryByRole('button', { name: 'Skicka in veckan igen' }), null);
});

test('week resubmission rechecks the durable journal and refuses an unreadable legacy snapshot', async () => {
  offline.useOfflineStore.setState({ isOnline: true });
  let submissions = 0;
  const { view } = setup(WeekView, { path: '/week?date=2026-10-05', handler: url => {
    if (url.pathname === '/api/week-locks/submit') { submissions++; return { status: 'SUBMITTED' }; }
    return { entries: [], summary: { totalHours: 40 }, weekLock: { status: 'DRAFT', userId: user.id } };
  } });
  const button = await view.findByRole('button', { name: 'Skicka in veckan igen' });
  assert.equal(button.disabled, false);
  localStorage.setItem('tidapp-offline', '{unreadable');
  fireEvent.click(button);
  await waitFor(() => assert.equal(button.disabled, true));
  assert.equal(submissions, 0);
  assert.equal(localStorage.getItem('tidapp-offline'), '{unreadable');
});

test('approval confirmation rechecks journal before posting and closes if it cannot be read', async () => {
  const lock = { id: 'w1', userId: 'u2', user: colleague, status: 'SUBMITTED', weekStartDate: '2026-10-05', isCompleteForApproval: true };
  let approvals = 0;
  const { view } = setup(Approval, { path: '/approval?date=2026-10-05&userId=u2', handler: (url, opts) => {
    if (url.pathname === '/api/week-locks') return [lock];
    if (opts.method === 'POST') { approvals++; return {}; }
    return { entries: [{ ...team().users[0].entries[0], userId: 'u2' }], summary: { totalHours: 8 } };
  } });
  const region = within(await view.findByRole('region', { name: 'Veckor som väntar på attest' }));
  fireEvent.click(await region.findByRole('button', { name: 'Godkänn' }));
  const dialog = view.getByRole('dialog', { name: 'Godkänn vecka' });
  localStorage.setItem('tidapp-offline', '{unreadable');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Godkänn vecka', exact: true }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog', { name: 'Godkänn vecka' })), false));
  assert.equal(approvals, 0);
  assert.ok(view.getByRole('alert'));
});

test('switching between persisted drafts on the same route shows the selected draft', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: false });
  const first = writes.enqueueTimeWrite({ operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: project.id, activityId: activity.id, hours: 7.25, billable: true } });
  const second = writes.enqueueTimeWrite({ operation: 'CREATE', payload: { date: '2026-10-06', userId: user.id, projectId: project.id, activityId: activity.id, hours: 3, billable: true } });
  const { view, router } = setup(TimeEntry, { path: `/time-entry?pending=${first.localId}`, handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  assert.equal((await view.findByRole('textbox', { name: 'Antal timmar' })).value, '7,25');
  await act(() => router.navigate(`/time-entry?pending=${second.localId}`));
  assert.equal(view.getByRole('textbox', { name: 'Antal timmar' }).value, '3');
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 2);
});

test('separate identical time reports keep separate durable request keys', async () => {
  auth.useAuthStore.setState({ user, token: 'synthetic-test' });
  offline.useOfflineStore.setState({ isOnline: false });
  const write = { operation: 'CREATE', payload: { date: '2026-10-05', userId: user.id, projectId: project.id, activityId: activity.id, hours: 4, billable: true } };
  const first = writes.enqueueTimeWrite(write);
  const second = writes.enqueueTimeWrite(write);
  assert.notEqual(first.localId, second.localId);
  offline.useOfflineStore.getState().refresh();
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 2);
  const sent = [];
  globalThis.fetch = async (_url, options) => { const body = JSON.parse(options.body); sent.push(body.requestKey); return Response.json({ requestKey: body.requestKey, operation: body.operation, outcome: 'CREATED', resultIds: [body.requestKey] }); };
  await writes.dispatchTimeWrite(first); await writes.dispatchTimeWrite(second);
  assert.deepEqual(sent, [first.localId, second.localId]);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('rapid submits of one time form reuse its request key', async () => {
  offline.useOfflineStore.setState({ isOnline: true });
  let requests = 0;
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-05', handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
    if (url.pathname === '/api/time-entries/operations') { requests++; throw new Error('SYNTHETIC connection lost'); }
  } });
  const picker = await view.findByRole('combobox', { name: 'Projekt' });
  fireEvent.focus(picker); fireEvent.change(picker, { target: { value: 'Montageprojekt' } });
  fireEvent.click(await view.findByRole('option', { name: /0042 · Montageprojekt/ }));
  fireEvent.click(view.getByRole('button', { name: 'Montage', exact: true }));
  const hours = view.getByRole('textbox', { name: 'Antal timmar' });
  fireEvent.change(hours, { target: { value: '4' } });
  act(() => { fireEvent.submit(hours.closest('form')); fireEvent.submit(hours.closest('form')); });
  await waitFor(() => assert.equal(requests, 1));
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 1);
});

test('admin can toggle the per-person incomplete-week setting and refreshes approval and team views', async () => {
  let allowed = false; const updates = [];
  const { view, cache } = setup(Users, { path: '/users', handler: (url, options) => {
    if (url.pathname === '/api/users') return [{ ...user, email: 'test@example.invalid', allowIncompleteWeekApproval: allowed }];
    if (url.pathname === '/api/users/u1') { const body = JSON.parse(options.body); assert.equal(options.method, 'PUT'); assert.equal(typeof body.allowIncompleteWeekApproval, 'boolean'); allowed = body.allowIncompleteWeekApproval; updates.push(allowed); return { ...user, ...body }; }
  } });
  cache.setQueryData(['weekLocks'], []); cache.setQueryData(['team-week-summary','2026-10-05'], {});
  for (const expected of [true, false]) {
    fireEvent.click(await view.findByRole('button', { name: 'Redigera användare Testperson' }));
    const checkbox = view.getByRole('checkbox', { name: /Tillåt attest av ofullständiga veckor/ });
    assert.equal(checkbox.checked, !expected);
    fireEvent.click(checkbox); fireEvent.submit(checkbox.closest('form'));
    await waitFor(() => assert.equal(allowed, expected));
    await waitFor(() => assert.equal(view.queryByRole('dialog'), null));
    assert.equal(cache.getQueryState(['weekLocks']).isInvalidated, true);
    assert.equal(cache.getQueryState(['team-week-summary','2026-10-05']).isInvalidated, true);
  }
  assert.deepEqual(updates, [true,false]);
});

test('approval explains the personal exception and enables review of an incomplete week', async () => {
  const lock = { id: 'w1', userId: 'u2', user: { id: 'u2', name: 'Testkollega' }, status: 'SUBMITTED', weekStartDate: '2026-10-05', totalHours: 8, allowIncompleteWeekApproval: true, isCompleteForApproval: true, missingRequiredWeekdays: ['2026-10-06'] };
  const { view } = setup(Approval, { path: '/approval', handler: url => {
    if (url.pathname === '/api/week-locks') return [lock];
    if (url.pathname === '/api/time-entries/week/2026-10-05') return { entries: [team().users[0].entries[0]], summary: { totalHours: 8 } };
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Testkollega' }));
  const region = view.getByRole('region', { name: 'Veckor som väntar på attest' });
  await waitFor(() => assert.equal(within(region).getAllByRole('button', { name: 'Godkänn', exact: true })[0].disabled, false));
  assert.ok(view.getAllByText('Full vecka krävs inte').length);
  assert.equal(view.queryByText('Vecka ej komplett'), null);
});

test('team detail explains an incomplete-week exception without claiming all weekdays were reported', async () => {
  const summary = team(); summary.users[0].allowIncompleteWeekApproval = true;
  const { view } = setup(Team, { handler: url => url.pathname.includes('/week-summary/') ? summary : { entries: summary.users[0].entries } });
  fireEvent.click(await view.findByRole('button', { name: `Visa vecka för ${user.name}` }));
  await view.findByText(/Full vecka krävs inte/);
  assert.equal(view.queryByText(/Inga saknade vardagar/), null);
});


test('an unchanged checkbox in an older user dialog does not overwrite a newer policy', async () => {
  let allowed = true; let update;
  const { view } = setup(Users, { path: '/users', handler: (url, options) => {
    if (url.pathname === '/api/users') return [{ ...user, email: 'test@example.invalid', allowIncompleteWeekApproval: allowed }];
    if (url.pathname === '/api/users/u1') {
      update = JSON.parse(options.body);
      assert.equal(Object.hasOwn(update, 'allowIncompleteWeekApproval'), false);
      return { ...user, ...update, allowIncompleteWeekApproval: allowed };
    }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera användare Testperson' }));
  const checkbox = view.getByRole('checkbox', { name: /Tillåt attest av ofullständiga veckor/ });
  assert.equal(checkbox.checked, true);
  allowed = false; // Another admin revoked the exception after this dialog opened.
  fireEvent.change(view.getByRole('textbox', { name: /^Namn/ }), { target: { value: 'Uppdaterat namn' } });
  fireEvent.submit(checkbox.closest('form'));
  await waitFor(() => assert.equal(update?.name, 'Uppdaterat namn'));
  assert.equal(allowed, false);
});

test('missing-day shortcuts preserve an employee selected by the supervisor and disappear after approval', async () => {
  for (const status of ['SUBMITTED', 'APPROVED']) {
    const { view } = setup(WeekView, { path: '/week?date=2025-01-08&userId=u2', handler: () => ({
      weekUser: colleague, entries: [], summary: { totalHours: 0 }, weekLock: { status, userId: 'u2' },
    }) });
    await view.findByRole('heading', { name: 'Sara Lind · vecka 2' });
    const links = view.queryAllByRole('link', { name: /^Fyll i tisdag/ });
    if (status === 'SUBMITTED') {
      const url = new URL(links[0].getAttribute('href'), 'http://localhost');
      assert.equal(url.searchParams.get('date'), '2025-01-07');
      assert.equal(url.searchParams.get('userId'), 'u2');
      assert.equal(url.searchParams.get('return'), '/week?date=2025-01-06&userId=u2');
    } else assert.equal(view.queryAllByRole('link', { name: /Fyll i|Rapportera|Lägg till tid/ }).length, 0);
    cleanup();
  }
});

const sourceEntry = { userId: 'u2', date: '2026-10-08', revision: 3, projectId: 'p1', project, activityId: 'a1', activity, hours: 4.5,
  startTime: '07:00', endTime: '11:30', note: 'Privat anteckning', gpsLat: 55, billable: true, attachments: [{ id: 'secret' }] };
const sources = [
  { ...sourceEntry, id: 'r1' },
  { ...sourceEntry, id: 'r2', hours: 2.75, billable: false },
  { ...sourceEntry, id: 'r3', hours: 0.75 },
  { ...sourceEntry, id: 'absence', activityId: 'a2', activity: { ...activity, category: 'ABSENCE', name: 'Semester' }, hours: 1 },
  { ...sourceEntry, id: 'archived', projectId: 'unavailable', hours: 1 },
  { ...sourceEntry, id: 'other', userId: 'u3' },
];
function setupCopy({ status = 'SUBMITTED', target = [] } = {}) {
  const calls = [], writes = [];
  offline.useOfflineStore.setState({ isOnline: true, pendingEntries: [] });
  const result = setup(TimeEntry, { path: '/time-entry?date=2026-10-06&userId=u2&return=%2Fweek%3Fdate%3D2026-10-05%26userId%3Du2', handler: (url, options) => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity, { ...activity, id: 'a2', category: 'ABSENCE', name: 'Semester' }];
    if (url.pathname === '/api/users') return [user, { ...user, id: 'u2', name: 'Provperson' }];
    if (url.pathname === '/api/time-entries/operations') {
      const operation = JSON.parse(options.body); writes.push(operation);
      return { operation: 'COPY_DAY', requestKey: operation.requestKey, outcome: 'CREATED', resultIds: ['new1', 'new2'] };
    }
    calls.push(url);
    if (url.pathname === '/api/time-entries/week/2026-10-05') return { entries: [...sources, ...target], weekLock: { status }, summary: { totalHours: 32 } };
    if (url.pathname === '/api/time-entries') return url.searchParams.get('from') === '2026-08-03' ? [{ ...sourceEntry, id: 'old', date: '2026-08-03' }] : [];
  } });
  return { ...result, calls, writes };
}
async function openCopy(view) {
  const trigger = view.getByRole('button', { name: 'Kopiera från dag' });
  await waitFor(() => assert.equal(trigger.disabled, false));
  fireEvent.click(trigger);
  return within(await view.findByRole('dialog'));
}

test('copy day selects rows, edits decimal hours, reviews totals and confirms just one group for the selected person', async () => {
  const { view, calls, writes, router } = setupCopy();
  const dialog = await openCopy(view);
  const checks = await dialog.findAllByRole('checkbox');
  assert.equal(checks.length, 3);
  assert.equal(dialog.queryAllByText('Privat anteckning').length, 0);
  assert.equal(dialog.getByLabelText('Hämta rader från').value, '2026-10-08');
  const inputs = dialog.getAllByRole('textbox');
  fireEvent.click(checks[1]);
  assert.equal(inputs[1].disabled, true);
  const next = dialog.getByRole('button', { name: 'Granska tisdag' });
  for (const hours of ['0', '1e1', 'abc', '24', '2,002']) {
    fireEvent.change(inputs[0], { target: { value: hours } });
    assert.equal(next.disabled, true);
  }
  fireEvent.change(inputs[0], { target: { value: '6,25' } });
  fireEvent.click(next);
  assert.ok(dialog.getByText('39 h'));
  fireEvent.click(dialog.getByRole('button', { name: 'Ändra rader' }));
  assert.equal(dialog.getAllByRole('textbox')[0].value, '6,25');
  assert.equal(dialog.getAllByRole('checkbox')[1].checked, false);
  assert.equal(writes.length, 0);
  assert.ok(calls.every(url => url.searchParams.get('userId') === 'u2'));
  fireEvent.click(dialog.getByRole('button', { name: 'Granska tisdag' }));
  const save = dialog.getByRole('button', { name: 'Spara 7 h' });
  fireEvent.click(save); fireEvent.click(save);
  await waitFor(() => assert.equal(router.state.location.pathname, '/week'));
  assert.equal(router.state.location.search, '?date=2026-10-05&userId=u2');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].operation, 'COPY_DAY');
  assert.deepEqual(writes[0].payload, {
    date: '2026-10-06', sourceDate: '2026-10-08', userId: 'u2', targetRows: [],
    rows: [{ id: 'r1', revision: 3, hours: 6.25 }, { id: 'r3', revision: 3, hours: 0.75 }],
  });
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});

test('copy day protects existing work, supports a custom source and cancellation with no write', async () => {
  const { view, writes } = setupCopy({ target: [{ ...sourceEntry, id: 'existing', date: '2026-10-06', hours: 3 }] });
  const dialog = await openCopy(view);
  assert.ok((await dialog.findAllByRole('checkbox')).every(box => !box.checked));
  fireEvent.change(dialog.getByLabelText('Hämta rader från'), { target: { value: 'custom' } });
  fireEvent.change(dialog.getByLabelText('Annat datum'), { target: { value: '2026-10-06' } });
  assert.match(dialog.getByRole('alert').textContent, /annan dag/);
  fireEvent.change(dialog.getByLabelText('Annat datum'), { target: { value: '2026-08-03' } });
  fireEvent.click(await dialog.findByRole('checkbox'));
  fireEvent.click(dialog.getByRole('button', { name: 'Granska tisdag' }));
  assert.ok(dialog.getByText('7,5 h'));
  assert.ok(dialog.getByText(/Samma jobb och aktivitet/));
  fireEvent.click(dialog.getByRole('button', { name: 'Stäng dialog' }));
  assert.equal(view.getByLabelText('Datum').value, '2026-10-06');
  assert.equal(writes.length, 0);
});

test('a locked target week has no copy or review action', async () => {
  const { view, writes } = setupCopy({ status: 'APPROVED' });
  const dialog = await openCopy(view);
  await dialog.findByText(/Veckan är godkänd/);
  assert.equal(dialog.queryAllByRole('checkbox').length, 0);
  assert.equal(dialog.queryAllByRole('button', { name: /Spara|Granska/ }).length, 0);
  assert.equal(writes.length, 0);
});

test('a persisted copy requires a complete, distinct receipt and reuses the same key on every retry', async () => {
  auth.useAuthStore.setState({ token: 'synthetic', user });
  offline.useOfflineStore.setState({ isOnline: false, pendingEntries: [] });
  const operation = { operation: 'COPY_DAY', payload: { date: '2026-10-06', sourceDate: '2026-10-05', userId: 'u1', targetRows: [],
    rows: [{ id: 'r1', revision: 1, hours: 1.25 }, { id: 'r2', revision: 1, hours: 2.75 }] } };
  await writes.saveTimeWrite(operation);
  const [stored] = persistedEntries();
  assert.equal(stored.hours, 4);
  assert.deepEqual(stored.write, operation);
  offline.useOfflineStore.setState({ isOnline: true, pendingEntries: [stored] });
  const requests = [];
  let resultIds;
  globalThis.fetch = async (_, options) => {
    requests.push(JSON.parse(options.body));
    if (!resultIds) throw new Error('Tappat svar');
    return Response.json({ operation: 'COPY_DAY', requestKey: stored.localId, outcome: 'REPLAYED', resultIds });
  };
  for (resultIds of [null, ['a'], ['a', 'a'], ['a', '']]) {
    await assert.rejects(writes.dispatchTimeWrite(offline.useOfflineStore.getState().pendingEntries[0]));
    assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, true);
  }
  resultIds = ['a', 'b'];
  await writes.dispatchTimeWrite(offline.useOfflineStore.getState().pendingEntries[0]);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
  assert.equal(requests.length, 5);
  for (const attempt of requests) assert.deepEqual(attempt, { ...operation, requestKey: stored.localId });
});

test('a lost copy can be closed after a definitive rejection but keeps its original key while uncertain', async () => {
  const { PendingTimeWrites } = await vite.ssrLoadModule('/src/components/PendingTimeWrites.tsx');
  const operation = { operation: 'COPY_DAY', payload: { date: '2026-10-06', sourceDate: '2026-10-05', userId: 'u1',
    targetRows: [], rows: [{ id: 'r1', revision: 1, hours: 2 }] } };
  for (const code of ['COPY_SOURCE_CHANGED', 'COPY_TARGET_CHANGED', 'WEEK_APPROVED']) {
    auth.useAuthStore.setState({ token: 'synthetic', user });
    offline.useOfflineStore.setState({ isOnline: true, pendingEntries: [] });
    const sent = [];
    globalThis.fetch = async (_, options) => { sent.push(JSON.parse(options.body)); throw new Error('Tappat svar'); };
    await assert.rejects(writes.saveTimeWrite(operation));
    const row = offline.useOfflineStore.getState().pendingEntries[0];
    assert.equal(row.mayHaveCommitted, true);
    globalThis.fetch = async (_, options) => {
      sent.push(JSON.parse(options.body));
      return Response.json({ code: 'FORBIDDEN', error: 'Åtkomst nekad' }, { status: 403 });
    };
    await assert.rejects(writes.dispatchTimeWrite(row));
    assert.equal(offline.useOfflineStore.getState().refresh(), true);
    assert.equal(offline.useOfflineStore.getState().pendingEntries[0].localId, row.localId);
    assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, true);
    let respond;
    const reply = new Promise(resolve => { respond = resolve; });
    const { view } = setup(PendingTimeWrites, { handler: async (_, options) => {
      sent.push(JSON.parse(options.body));
      await reply;
      return Response.json({ code, error: 'Försöket avvisades' }, { status: 409 });
    } });
    assert.equal(view.queryAllByRole('button', { name: 'Avsluta avvisat försök' }).length, 0);
    fireEvent.click(await view.findByRole('button', { name: 'Försök igen med samma kopiering' }));
    assert.equal((await view.findByRole('button', { name: 'Kontrollerar kopieringen…' })).disabled, true);
    respond();
    const dismiss = await view.findByRole('button', { name: 'Avsluta avvisat försök' });
    assert.deepEqual(sent, [sent[0], sent[0], sent[0]]);
    assert.equal(offline.useOfflineStore.getState().pendingEntries[0].mayHaveCommitted, false);
    fireEvent.click(dismiss);
    await waitFor(() => assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0));
    cleanup();
  }
});

test('requested date and active project prefill the existing time form without auto-saving', async () => {
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-05&projectId=p1', handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const picker = await view.findByRole('combobox', { name: 'Projekt' });
  await waitFor(() => assert.match(picker.value, /0042.*Montageprojekt/));
  assert.equal(view.getByLabelText('Datum').value, '2026-10-05');
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});
test('unknown planned project stays unselected', async () => {
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-05&projectId=unknown', handler: url => {
    if (url.pathname === '/api/projects/options') return [project];
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const picker = await view.findByRole('combobox', { name: 'Projekt' });
  await view.findByRole('button', { name: 'Montage', exact: true });
  assert.equal(picker.value, '');
});


test('compact time form exposes project retry when loading fails and keeps manual refresh in additional options', async () => {
  offline.useOfflineStore.setState({ isOnline: true, pendingEntries: [] });
  let optionsRequests = 0;
  const { view } = setup(TimeEntry, { path: '/time-entry?date=2026-10-05', handler: url => {
    if (url.pathname === '/api/projects/options') {
      optionsRequests++;
      return optionsRequests === 1 ? Response.json({ error: 'Testfel' }, { status: 503 }) : [project];
    }
    if (url.pathname === '/api/activities') return [activity];
    if (url.pathname === '/api/users') return [user];
    if (url.pathname === '/api/time-entries') return [];
  } });
  const retry = await view.findByRole('button', { name: 'Uppdatera projekt' });
  assert.equal(retry.closest('details'), null);
  fireEvent.click(retry);
  await waitFor(() => {
    const more = view.getByText('Fler val').closest('details');
    assert.ok([...more.querySelectorAll('button')].some(button => button.textContent.includes('Uppdatera projekt')));
    assert.equal(view.queryByText(/Projektlistan kunde inte uppdateras/), null);
  });
  assert.equal(optionsRequests, 2);
  assert.equal(offline.useOfflineStore.getState().pendingEntries.length, 0);
});
