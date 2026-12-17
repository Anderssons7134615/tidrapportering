import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';

let dom, vite, App, auth, offline, render, cleanup, fireEvent, waitFor, within, act;
let QueryClient, QueryClientProvider, MemoryRouter;
let clients = [], requests = [], records;
const originalFetch = globalThis.fetch;
const makeProject = (i, active = true) => ({ id: `p-${i}`, code: String(i).padStart(4, '0'), name: `Provprojekt ${i}`, active, status: 'ONGOING', site: 'Provplats', customer: { id: 'c1', name: 'Provkund' }, notes: 'Äldre beskrivning', employeeCanSeeResults: false, hours: { reported: 1.25, approved: 0.75 }, tasks: [], updates: [], updatedAt: '2026-10-01T12:00:00Z' });
before(async () => {
  dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle, FormData: dom.window.FormData, localStorage: dom.window.localStorage });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLElement.prototype.scrollIntoView = function () {};
  ({ render, cleanup, fireEvent, waitFor, within, act } = await import('@testing-library/react'));
  const { configure } = await import('@testing-library/react');
  configure({ asyncUtilTimeout: 10_000 });
  ({ QueryClient, QueryClientProvider } = await import('@tanstack/react-query'));
  ({ MemoryRouter } = await import('react-router-dom'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ default: App } = await vite.ssrLoadModule('/src/App.tsx'));
  auth = await vite.ssrLoadModule('/src/stores/authStore.ts');
  offline = await vite.ssrLoadModule('/src/stores/offlineStore.ts');
});
afterEach(() => { cleanup(); clients.splice(0).forEach(client => client.clear()); requests = []; globalThis.fetch = originalFetch; });
after(async () => { await vite.close(); dom.window.close(); });
function setup({ path = '/projects', role = 'ADMIN', count = 3, handler } = {}) {
  records = Array.from({ length: count }, (_, i) => makeProject(i, i % 2 === 0));
  const user = { id: 'u1', role, name: 'Provperson', companyId: 'c-a', companyName: 'QA – inte företagsdata' };
  auth.useAuthStore.setState({ token: 'synthetic-local-only', user });
  offline.useOfflineStore.setState({ isOnline: false, pendingEntries: [] });
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url, 'http://localhost'); const path = parsed.pathname; const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ path, method, body });
    const override = await handler?.(path, method, body);
    if (override instanceof Response) return override;
    if (override !== undefined) return Response.json(override);
    if (path === '/api/project-workspace') return Response.json({ items: records });
    // Baseline route, removed once the new workspace owns /projects.
    if (path === '/api/project-control/projects') return Response.json({ items: records.filter(p => p.active).map(p => ({ ...p, nextTask: null, overdueCount: 0, dueTodayCount: 0, upcomingCount: 0, waitingCount: 0 })), summary: { active: 2 } });
    if (path === '/api/users') return Response.json([{ ...user, active: true }]);
    if (path === '/api/projects/p-0/updates' && method === 'POST') { const update = { id: 'n1', projectId: 'p-0', type: body.type, content: body.content, occurredAt: '2026-10-24T12:00:00Z' }; records[0].updates.unshift(update); return Response.json(update); }
    if (path === '/api/projects/p-0/time-entries') return Response.json([{ id: 'e1', userId: 'u1', hours: 0.75, date: '2026-10-01', status: 'APPROVED', user: { name: 'Provperson' }, activity: { name: 'Provaktivitet' } }]);
    throw new Error(`Blocked unexpected request ${method} ${path}`);
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
  client.setQueryData(['auth', 'me'], user); clients.push(client);
  return { view: render(React.createElement(QueryClientProvider, { client }, React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(App)))), client };
}

test('heading help opens by keyboard or tap and dismisses without affecting the project list', async () => {
  const { view } = setup();
  const info = await view.findByRole('button', { name: 'Information om Projektarbetsyta' });
  const list = view.getByRole('region', { name: 'Projektlista' });
  const count = requests.length;
  assert.equal(info.getAttribute('aria-expanded'), 'false');
  assert.equal(view.queryByRole('tooltip'), null);
  act(() => info.focus());
  const tip = view.getByRole('tooltip');
  assert.equal(tip.id, info.getAttribute('aria-describedby'));
  assert.match(tip.textContent, /förhandsvisning/);
  fireEvent.keyDown(info, { key: 'Escape' });
  assert.equal(view.queryByRole('tooltip'), null);
  assert.equal(document.activeElement, info);
  fireEvent.click(info);
  assert.equal(info.getAttribute('aria-expanded'), 'true');
  fireEvent.click(info);
  assert.equal(view.queryByRole('tooltip'), null);
  fireEvent.click(info);
  fireEvent.pointerDown(list);
  assert.equal(view.queryByRole('tooltip'), null);
  assert.equal(requests.length, count);
});

test('desktop previews follow focus and the current list, without navigation, fetching or replacing an open project', async t => {
  const matchMedia = window.matchMedia;
  t.mock.method(window, 'matchMedia', query => ({ ...matchMedia(query), matches: query === '(min-width: 1280px)' }));
  const { view } = setup({ handler: path => {
    if (path === '/api/project-workspace') {
      records[0].tasks = [{ title: 'Redan klar', status: 'DONE' }, { title: 'Montera', status: 'TODO', dueDate: '2026-10-12' }];
      records[0].updates = [{ content: 'Ny uppgift på plats', occurredAt: '2026-10-08T10:00:00Z' }];
      records[1].status = 'PLANNED';
      records[1].tasks = [{ title: 'Historisk uppgift', status: 'TODO', dueDate: '2025-01-02' }];
    }
  } });
  const directory = within(await view.findByRole('region', { name: 'Projektlista' }));
  const panel = within(view.getByRole('region', { name: 'Projektpanel' }));
  const filter = view.getByRole('combobox', { name: 'Projekturval' });
  const first = directory.getByRole('link', { name: /Provprojekt 0/ });
  const start = requests.length;
  assert.ok(panel.getByText('Projekt i urvalet'));
  fireEvent.focus(first);
  assert.ok(panel.getByRole('heading', { name: 'Provprojekt 0' }));
  for (const text of ['Montera', 'Ny uppgift på plats', '1,25 h', '0,75 h']) assert.ok(panel.getByText(text));
  assert.equal(panel.queryByText('Redan klar'), null);
  assert.equal(first.hasAttribute('aria-current'), false);
  fireEvent.keyDown(first, { key: 'Escape' });
  assert.ok(panel.getByText('Projekt i urvalet'));
  fireEvent.focus(first);
  fireEvent.change(filter, { target: { value: 'archived' } });
  assert.equal(panel.queryByText('Provprojekt 0'), null);
  assert.equal(panel.queryByText('Planerade'), null);
  fireEvent.focus(directory.getByRole('link', { name: /Provprojekt 1/ }));
  assert.ok(panel.getByText('Arkiverad'));
  assert.equal(panel.queryByText('Planerad'), null);
  assert.equal(panel.queryByText('Historisk uppgift'), null);
  fireEvent.change(filter, { target: { value: 'active' } });
  assert.equal(requests.length, start);
  fireEvent.click(directory.getByRole('link', { name: /Provprojekt 0/ }));
  await panel.findByRole('heading', { name: 'Provprojekt 0' });
  fireEvent.focus(directory.getByRole('link', { name: /Provprojekt 2/ }));
  assert.ok(panel.getByRole('heading', { name: 'Provprojekt 0' }));
  assert.equal(panel.queryByText('Förhandsvisning'), null);
  assert.ok(requests.every(request => request.method === 'GET'));
});

test('previews use the latest visible hours for the role and clear when a project leaves the list', async t => {
  const matchMedia = window.matchMedia;
  t.mock.method(window, 'matchMedia', query => ({ ...matchMedia(query), matches: query === '(min-width: 1280px)' }));
  const { view, client } = setup({ role: 'EMPLOYEE', handler: path => {
    if (path === '/api/project-workspace') records[0].hours = { reported: null, approved: null };
  } });
  const directory = within(await view.findByRole('region', { name: 'Projektlista' }));
  const panel = within(view.getByRole('region', { name: 'Projektpanel' }));
  fireEvent.focus(directory.getByRole('link', { name: /Provprojekt 0/ }));
  assert.ok(panel.getByText('Förhandsvisning'));
  assert.equal(panel.queryByText(/Rapporterat|Attesterat|0 h/), null);
  const refresh = items => act(async () => {
    client.setQueryData(['project-workspace', 'c-a', 'u1', 'EMPLOYEE'], { items });
  });
  await refresh([{ ...records[0], hours: { reported: null, approved: 4.5 } }, records[2]]);
  await panel.findByText('4,5 h');
  assert.ok(panel.getByText('Attesterat'));
  assert.equal(panel.queryByText('Rapporterat'), null);
  await refresh([{ ...records[0], active: false }, records[2]]);
  await panel.findByText('Projekt i urvalet');
  assert.equal(panel.queryByText('Provprojekt 0'), null);
});

test('the workspace opens with active projects and keeps all 251 original IDs in separate lists without writes', async () => {
  const { view } = setup({ count: 251 });
  const directory = within(await view.findByRole('region', { name: 'Projektlista' }));
  const filter = view.getByRole('combobox', { name: 'Projekturval' });
  const paths = () => directory.getAllByRole('link').map(link => link.getAttribute('href').split('?')[0]);
  assert.equal(filter.value, 'active');
  assert.deepEqual(paths(), records.filter(p => p.active).map(p => `/projects/${p.id}`));
  assert.ok(view.getByText('126 aktiva projekt'));
  fireEvent.change(filter, { target: { value: 'archived' } });
  assert.deepEqual(paths(), records.filter(p => !p.active).map(p => `/projects/${p.id}`));
  assert.ok(view.getByText('125 arkiverade projekt'));
  fireEvent.click(view.getByRole('button', { name: 'Rensa urval' }));
  assert.equal(filter.value, 'active');
  assert.equal(paths().length, 126);
  assert.equal(requests.every(request => request.method === 'GET'), true);
  assert.equal(requests.some(request => /economy|project-portfolio|materials|supplier-invoices|project-control/.test(request.path)), false);
});

test('planned projects, tasks and notes never include archived work, even from an old all-projects link', async () => {
  const { view } = setup({ role: 'SUPERVISOR', path: '/projects?scope=all&status=PLANNED&customerId=c1', handler: path => {
    if (path !== '/api/project-workspace') return;
    for (const project of records.slice(0, 2)) {
      project.status = 'PLANNED';
      project.notes = 'Historik ' + project.code;
      project.tasks = [{ id: 't' + project.code, title: 'Montage ' + project.code, status: 'TODO', dueDate: '2099-12-01' }];
    }
  } });
  const directory = within(await view.findByRole('region', { name: 'Projektlista' }));
  const filter = view.getByRole('combobox', { name: 'Projekturval' });
  assert.equal(filter.value, 'PLANNED');
  assert.ok(view.getByText('1 av 2 aktiva projekt'));
  assert.equal(directory.getAllByRole('link').length, 1);
  assert.ok(directory.getByText('Provprojekt 0'));
  fireEvent.click(view.getByRole('button', { name: 'Att göra' }));
  assert.ok(view.getByText('1 uppgift'));
  assert.ok(directory.getByText('Montage 0000'));
  assert.equal(directory.queryAllByText('Montage 0001').length, 0);
  fireEvent.click(view.getByRole('button', { name: 'Anteckningar' }));
  assert.ok(view.getByText('1 anteckning'));
  assert.ok(directory.getByText('Historik 0000'));
  assert.equal(directory.queryAllByText('Historik 0001').length, 0);
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Historik 0001' } });
  assert.ok(view.getByText('0 anteckningar'));
  assert.equal(directory.queryAllByText('Historik 0001').length, 0);
  fireEvent.change(filter, { target: { value: 'archived' } });
  assert.ok(directory.getByText('Historik 0001'));
  fireEvent.click(view.getByRole('button', { name: 'Projekt' }));
  const row = directory.getByRole('link', { name: /Provprojekt 1/ });
  assert.match(row.textContent, /Arkiverad/);
  assert.doesNotMatch(row.textContent, /Planerad/);
  const url = new URL(row.getAttribute('href'), 'http://localhost');
  assert.equal(url.searchParams.get('customerId'), 'c1');
  assert.equal(url.searchParams.get('q'), 'Historik 0001');
  assert.equal(url.searchParams.has('status'), false);
  fireEvent.click(row);
  assert.ok(await view.findByRole('heading', { name: 'Provprojekt 1' }));
  fireEvent.change(filter, { target: { value: 'active' } });
  assert.equal(view.queryAllByRole('heading', { name: 'Provprojekt 1' }).length, 0);
  assert.equal(view.getByRole('searchbox').value, 'Historik 0001');
  assert.equal(requests.some(request => request.method !== 'GET'), false);
});

test('direct and legacy archive links keep the archive on return, but clearing brings back active work', async () => {
  for (const path of ['/projects/p-1', '/projects/p-1?archived=1&customerId=c1', '/projects/p-1?scope=archived&status=PLANNED']) {
    const { view } = setup({ path });
    await view.findByRole('heading', { name: 'Provprojekt 1' });
    assert.equal(view.getByRole('combobox', { name: 'Projekturval' }).value, 'archived');
    const manage = view.getByRole('link', { name: 'Hantera arkiv' }).getAttribute('href');
    assert.equal(manage, '/project-register?archived=1&manage=1' + (path.includes('customerId') ? '&customerId=c1' : ''));
    assert.equal(view.getByRole('link', { name: 'Gå till arkivhanteringen' }).getAttribute('href'), manage + '&q=0001');
    fireEvent.click(view.getByRole('link', { name: 'Till projektlistan' }));
    const list = within(view.getByRole('region', { name: 'Projektlista' }));
    assert.equal(list.getAllByRole('link').length, 1);
    assert.ok(list.getByText('Provprojekt 1'));
    fireEvent.click(list.getByRole('link'));
    fireEvent.click(view.getByRole('button', { name: 'Rensa urval' }));
    assert.equal(view.queryAllByText('Provprojekt 1').length, 0);
    assert.equal(list.getAllByRole('link').length, 2);
    cleanup();
  }
});

test('editing an archived project explains its saved status without restoring it', async () => {
  const { view } = setup({ path: '/projects?archived=1', handler: path => {
    if (path === '/api/customers') return [];
    if (path === '/api/project-workspace') records[1].status = 'PLANNED';
  } });
  fireEvent.click(await view.findByRole('button', { name: /Redigera 0001/ }));
  const dialog = within(view.getByRole('dialog'));
  assert.equal(dialog.getByRole('combobox', { name: 'Status vid återställning' }).value, 'PLANNED');
  fireEvent.click(dialog.getByRole('button', { name: 'Spara ändringar' }));
  assert.equal(requests.some(r => r.method !== 'GET'), false);
  assert.equal(records[1].active, false);
});

test('employees cannot select archives or open archived details even with a stale list and a direct link', async () => {
  const { view } = setup({ role: 'EMPLOYEE', path: '/projects/p-1?scope=archived&archived=1' });
  const list = within(await view.findByRole('region', { name: 'Projektlista' }));
  assert.equal(view.queryAllByRole('option', { name: /Arkiverade/ }).length, 0);
  assert.equal(view.queryAllByText('Provprojekt 1').length, 0);
  assert.ok(view.getByText('Projektet kunde inte hittas'));
  assert.equal(list.getAllByRole('link').length, 2);
  assert.equal(view.queryAllByRole('link', { name: /Hantera/ }).length, 0);
});

test('a supervisor can edit a different row in place without losing the selection, filters or keyboard focus', async () => {
  const { view } = setup({ role: 'SUPERVISOR', path: '/projects/p-0?q=Prov&scope=active&tab=notes', count: 51, handler: (path, method, body) => {
    if (path === '/api/project-workspace') {
      records[50].notes = 'Äldre anteckning\r\nAndra raden\r\n';
      records[50].site = 'Provplats ';
    }
    if (path === '/api/customers') return [{ id: 'c1', name: 'Provkund' }];
    if (path === '/api/projects/p-50' && method === 'PUT') { Object.assign(records[50], body); return records[50]; }
  } });
  const list = within(await view.findByRole('region', { name: 'Projektlista' }));
  const edit = list.getByRole('button', { name: 'Redigera 0050 · Provprojekt 50' });
  assert.equal(edit.closest('a'), null);
  edit.focus();
  fireEvent.click(edit);
  const form = within(view.getByRole('dialog', { name: 'Redigera projekt' }));
  assert.equal(form.getByLabelText('Projektnamn').value, 'Provprojekt 50');
  fireEvent.change(form.getByLabelText('Projektnamn'), { target: { value: 'Provprojekt ändrat' } });
  fireEvent.click(form.getByRole('button', { name: 'Spara ändringar' }));
  await list.findByRole('link', { name: /Provprojekt ändrat/ });
  assert.deepEqual(requests.filter(r => r.method !== 'GET'), [{ path: '/api/projects/p-50', method: 'PUT', body: { name: 'Provprojekt ändrat' } }]);
  assert.equal(document.activeElement === edit, true);
  assert.equal(list.getByRole('link', { current: true }).getAttribute('href'), '/projects/p-0?q=Prov&scope=active&tab=notes');
  assert.equal(view.getByRole('tab', { name: 'Anteckningar' }).getAttribute('aria-selected'), 'true');
  fireEvent.click(edit);
  fireEvent.click(view.getByRole('button', { name: 'Avbryt' }));
  assert.equal(document.activeElement === edit, true);
  assert.equal(requests.filter(r => r.method !== 'GET').length, 1);
});

test('employees can open project details but cannot edit from either the list or the panel', async () => {
  const { view } = setup({ role: 'EMPLOYEE', path: '/projects/p-0' });
  await view.findByRole('heading', { name: 'Provprojekt 0' });
  assert.equal(view.queryByRole('button', { name: /^Redigera/ }), null);
  assert.ok(view.getByRole('button', { name: 'Nytt projekt' }));
  assert.equal(requests.some(r => r.path === '/api/customers' || r.method !== 'GET'), false);
});

test('active project reporting preserves filters, tab and project for employees and supervisors', async () => {
  const path = '/projects/p-0?q=Prov&scope=active&tab=notes';
  for (const role of ['EMPLOYEE', 'SUPERVISOR']) {
    const { view } = setup({ role, path });
    const link = await view.findByRole('link', { name: 'Rapportera tid här' });
    const url = new URL(link.getAttribute('href'), 'http://localhost');
    assert.equal(url.pathname, '/time-entry');
    assert.equal(url.searchParams.get('projectId'), 'p-0');
    assert.equal(url.searchParams.get('return'), path);
    assert.equal(url.searchParams.get('date'), new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' }));
    cleanup();
  }
  const { view } = setup({ path: '/projects/p-1' });
  await view.findByRole('heading', { name: 'Provprojekt 1' });
  assert.equal(view.queryAllByRole('link', { name: 'Rapportera tid här' }).length, 0);
  assert.equal(requests.some(r => r.method !== 'GET'), false);
});

test('switching projects resets the panel scroll without scrolling the desktop list', async (t) => {
  const { view } = setup({ path: '/projects/p-0' });
  const panel = await view.findByRole('region', { name: 'Projektpanel' });
  const scroll = t.mock.method(panel, 'scrollIntoView');
  panel.scrollTop = 500;
  fireEvent.click(view.getByRole('link', { name: /Provprojekt 2/ }));
  await within(panel).findByRole('heading', { name: 'Provprojekt 2' });
  assert.equal(panel.scrollTop, 0);
  assert.equal(scroll.mock.callCount(), 0);
  assert.ok(within(panel).getByRole('button', { name: 'Redigera Provprojekt 2' }));
});

test('on a narrow screen project details start at the header and back returns to the same row', async (t) => {
  const matchMedia = window.matchMedia;
  t.mock.method(window, 'matchMedia', query => ({ ...matchMedia(query), matches: query === '(max-width: 1279px)' }));
  const { view } = setup();
  const row = await view.findByRole('link', { name: /Provprojekt 2/ });
  const panel = view.getByRole('region', { name: 'Projektpanel' });
  const showPanel = t.mock.method(panel, 'scrollIntoView');
  const showRow = t.mock.method(row, 'scrollIntoView');
  fireEvent.click(row);
  await within(panel).findByRole('heading', { name: 'Provprojekt 2' });
  assert.deepEqual(showPanel.mock.calls[0].arguments, [{ block: 'start' }]);
  fireEvent.click(within(panel).getByRole('link', { name: 'Till projektlistan' }));
  assert.deepEqual(showRow.mock.calls[0].arguments, [{ block: 'center' }]);
  assert.equal(document.activeElement === row, true);
});

for (const tab of ['tasks', 'notes']) {
  test(`back restores the exact ${tab} link on a narrow screen`, async t => {
    const matchMedia = window.matchMedia;
    t.mock.method(window, 'matchMedia', query => ({ ...matchMedia(query), matches: query === '(max-width: 1279px)' }));
    const { view } = setup({ path: '/projects?view=' + tab, handler: path => {
      if (path === '/api/project-workspace') records[2].tasks = [{ id: 'target', title: 'Provuppgift', status: 'TODO' }];
    } });
    const list = within(await view.findByRole('region', { name: 'Projektlista' }));
    const link = list.getByRole('link', { name: /Provprojekt 2/ });
    const scroll = t.mock.method(link, 'scrollIntoView');
    fireEvent.click(link);
    const panel = within(view.getByRole('region', { name: 'Projektpanel' }));
    await panel.findByRole('heading', { name: 'Provprojekt 2' });
    fireEvent.click(panel.getByRole('link', { name: 'Till projektlistan' }));
    assert.equal(document.activeElement, link);
    assert.deepEqual(scroll.mock.calls[0].arguments, [{ block: 'center' }]);
  });
}

test('opening a project keeps its older notes and shows only hours, with no financial API calls', async () => {
  const { view } = setup({ path: '/projects/p-0' });
  await view.findByRole('heading', { name: 'Provprojekt 0' });
  assert.ok(view.getByText('Äldre beskrivning'));
  assert.match(view.getByRole('region', { name: 'Projektets timmar' }).textContent, /1,25 h.*rapporterat.*0,75 h.*attesterat/i);
  assert.equal(view.queryByText(/kr\/tim|Timkostnad|Beräknat resultat|Inköp och lager|Fast pris/i), null);
  fireEvent.click(view.getByRole('tab', { name: 'Tid', exact: true }));
  await view.findByText('Provaktivitet');
  assert.equal(requests.some(request => /summary|portfolio|economy|materials|supplier-invoices/.test(request.path)), false);
});

test('note failures retain text, success is reread against the same project and does not modify any time row', async () => {
  let fail = true;
  const { view } = setup({ path: '/projects/p-0', handler: (path, method) => path.endsWith('/updates') && method === 'POST' && fail ? Response.json({ error: 'Tillfälligt anteckningsfel' }, { status: 503 }) : undefined });
  fireEvent.click(await view.findByRole('button', { name: 'Lägg till anteckning', exact: true }));

  const dialog = within(view.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Anteckning'), { target: { value: 'Kontrollera mått före montage' } });

  fireEvent.click(dialog.getByRole('button', { name: 'Spara anteckning' }));

  await dialog.findByText('Tillfälligt anteckningsfel');

  assert.equal(dialog.getByLabelText('Anteckning').value, 'Kontrollera mått före montage');
  fail = false; fireEvent.click(dialog.getByRole('button', { name: 'Spara anteckning' }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog')), false));
  await view.findByText('Kontrollera mått före montage');
  assert.equal(requests.filter(request => request.method !== 'GET').every(request => request.path === '/api/projects/p-0/updates'), true);
  assert.ok(requests.filter(request => request.path === '/api/project-workspace').length >= 2);
});

test('old economy link resolves to the workspace without loading any economy route', async () => {
  const { view } = setup({ path: '/project-economy' });
  await view.findByRole('heading', { name: 'Projektarbetsyta' });
  assert.equal(requests.some(request => /economy|portfolio|materials/.test(request.path)), false);
});

test('retired material, purchase and calculation tabs cannot trigger old APIs through the real router', async () => {
  for (const role of ['ADMIN', 'SUPERVISOR', 'EMPLOYEE']) for (const tab of ['materials', 'purchases', 'calculation']) {
    const { view } = setup({ role, path: `/projects/p-0?tab=${tab}` });
    await view.findByRole('heading', { name: 'Provprojekt 0' });
    assert.equal(view.getByRole('tab', { name: 'Översikt', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(view.queryByRole('tab', { name: /Material|Inköp|Kalkyl/ }), null);
    assert.equal(requests.some(request => /materials|supplier-invoices|project-calculations|inventory/.test(request.path)), false);
    cleanup(); requests = [];
  }
});

test('editing a workspace project never renders or submits hidden prices, budgets or billing model', async () => {
  const history = { fixedPrice: 98765, defaultRate: 650, budgetHours: 100, billingModel: 'FIXED' };
  const { view } = setup({ path: '/projects/p-0', handler: (path, method, body) => {
    if (path === '/api/customers') return [{ id: 'c1', name: 'Provkund' }];
    if (path === '/api/projects/p-0' && method === 'PUT') { Object.assign(records[0], body); return { ...records[0], ...history }; }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera Provprojekt 0' }));
  const form = within(view.getByRole('dialog'));
  assert.equal(form.queryAllByLabelText(/Timpris|Anbud|Budget timmar|Debitering/i).length, 0);
  fireEvent.change(form.getByLabelText('Projektnamn'), { target: { value: 'Nytt projektnamn' } });
  fireEvent.click(form.getByRole('button', { name: 'Spara ändringar' }));
  await waitFor(() => assert.ok(requests.some(r => r.method === 'PUT')));
  assert.deepEqual(requests.find(r => r.method === 'PUT').body, { name: 'Nytt projektnamn' });
  assert.deepEqual(history, { fixedPrice: 98765, defaultRate: 650, budgetHours: 100, billingModel: 'FIXED' });
});

test('task search matches an individual task note without showing unrelated tasks', async () => {
  let initial = true;
  const { view } = setup({ path: '/projects?view=tasks&q=Unik uppgiftsnot', handler: path => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].tasks = [{ id: 't1', title: 'Kontrollera skydd', note: 'Unik uppgiftsnot', status: 'TODO', assigneeId: 'u1', assignee: { name: 'Provperson' }, dueDate: '2099-01-01' }, { id: 't2', title: 'Annan uppgift', status: 'TODO', assigneeId: 'u1', assignee: { name: 'Provperson' }, dueDate: '2099-01-01' }]; }
  } });
  await view.findByRole('button', { name: 'Kontrollera skydd', exact: true });
  assert.equal(view.queryAllByRole('button', { name: 'Annan uppgift', exact: true }).length, 0);
});

test('global notes filter individual content and include matching older project notes', async () => {
  let initial = true;
  const { view } = setup({ path: '/projects?view=notes&q=Brandskydd', handler: path => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].notes = 'Unik äldre anteckning'; records[0].updates = [{ id: 'n1', type: 'NOTE', content: 'Brandskydd kontrollerat', occurredAt: '2026-10-01' }, { id: 'n2', type: 'NOTE', content: 'Parkering flyttad', occurredAt: '2026-10-02' }]; }
  } });
  await view.findByText('Brandskydd kontrollerat');
  assert.equal(view.queryAllByText('Parkering flyttad').length, 0);
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Unik äldre anteckning' } });
  await view.findByText('Unik äldre anteckning');
  assert.ok(view.getByText('Äldre projektanteckning'));
  assert.equal(view.queryAllByText('Brandskydd kontrollerat').length, 0);
});

test('show all events moves keyboard focus to the newly selected notes tab', async () => {
  let initial = true;
  const { view } = setup({ path: '/projects/p-0', handler: path => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].updates = Array.from({ length: 4 }, (_, i) => ({ id: `n${i}`, type: 'NOTE', content: `Provhändelse ${i}`, occurredAt: '2026-10-01' })); }
  } });
  const button = await view.findByRole('button', { name: 'Visa alla 4 händelser' });
  button.focus(); fireEvent.click(button);
  const tab = view.getByRole('tab', { name: 'Anteckningar', exact: true });
  await waitFor(() => assert.equal(document.activeElement === tab, true));
});

test('late user options never silently replace an existing task assignee', async () => {
  let initial = true, releaseUsers;
  const { view } = setup({ path: '/projects/p-0?tab=tasks', handler: (path, method, body) => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].tasks = [{ id: 't2', projectId: 'p-0', title: 'Tilldelad annan person', status: 'TODO', assigneeId: 'u2', assignee: { id: 'u2', name: 'Andra personen' }, priority: 'NORMAL', dueDate: '2099-10-29' }]; }
    if (path === '/api/users') return new Promise(resolve => { releaseUsers = resolve; });
    if (path === '/api/project-tasks/t2' && method === 'PATCH') { Object.assign(records[0].tasks[0], body); return records[0].tasks[0]; }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Tilldelad annan person' }));
  const dialog = within(view.getByRole('dialog'));
  await waitFor(() => assert.equal(typeof releaseUsers, 'function'));
  await act(async () => releaseUsers([{ id: 'u1', name: 'Första personen', role: 'ADMIN', active: true }, { id: 'u2', name: 'Andra personen', role: 'EMPLOYEE', active: true }]));
  await dialog.findByRole('option', { name: 'Första personen' });
  assert.equal(dialog.getByLabelText('Ansvarig').value, 'u2');
  fireEvent.change(dialog.getByLabelText('Vad ska göras?'), { target: { value: 'Ändrad rubrik' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog')), false));
  assert.equal(requests.find(r => r.method === 'PATCH').body.assigneeId, 'u2');
});

test('an assignee absent from active options remains selected instead of falling back to another person', async () => {
  let initial = true;
  const { view } = setup({ path: '/projects/p-0?tab=tasks', handler: path => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].tasks = [{ id: 't2', projectId: 'p-0', title: 'Historisk ansvarig', status: 'TODO', assigneeId: 'u2', assignee: { id: 'u2', name: 'Andra personen' }, priority: 'NORMAL', dueDate: '2099-10-29' }]; }
    if (path === '/api/users') return [{ id: 'u1', name: 'Första personen', role: 'ADMIN', active: true }, { id: 'u2', name: 'Andra personen', role: 'EMPLOYEE', active: false }];
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Historisk ansvarig' }));
  const dialog = within(view.getByRole('dialog'));
  await dialog.findByRole('option', { name: 'Första personen' });
  assert.equal(dialog.getByLabelText('Ansvarig').value, 'u2');
  assert.ok(dialog.getByRole('option', { name: 'Andra personen (nuvarande ansvarig)' }));
  assert.equal(requests.some(r => r.method !== 'GET'), false);
});

test('employees retain task status and explicit waiting-date editing through the real workspace route', async () => {
  let initial = true;
  const { view } = setup({ role: 'EMPLOYEE', path: '/projects/p-0?tab=tasks', handler: (path, method, body) => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].hours = { reported: null, approved: null }; records[0].tasks = [{ id: 'own-task', projectId: 'p-0', title: 'Egen uppföljning', status: 'TODO', assigneeId: 'u1', assignee: { name: 'Provperson' }, dueDate: '2099-10-29', priority: 'NORMAL' }]; }
    if (path === '/api/project-tasks/own-task/status' && method === 'PATCH') { Object.assign(records[0].tasks[0], body); return records[0].tasks[0]; }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Egen uppföljning', exact: true }));
  let dialog = within(view.getByRole('dialog', { name: 'Redigera uppgift' }));
  assert.equal(dialog.getByLabelText('Vad ska göras?').disabled, true);
  fireEvent.change(dialog.getByLabelText('Status'), { target: { value: 'IN_PROGRESS' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog')), false));
  await waitFor(() => assert.equal(records[0].tasks[0].status, 'IN_PROGRESS'));
  fireEvent.click(view.getByRole('button', { name: 'Egen uppföljning', exact: true }));
  dialog = within(view.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Status'), { target: { value: 'WAITING' } });
  fireEvent.change(dialog.getByLabelText('Deadline / uppföljning'), { target: { value: '2099-11-02' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog')), false));
  assert.deepEqual(requests.filter(r => r.method === 'PATCH').map(r => r.body), [{ status: 'IN_PROGRESS' }, { status: 'WAITING', dueDate: '2099-11-02' }]);
  assert.equal(requests.some(r => r.path === '/api/users'), false);
});

test('failed task completion retains status; confirmed completion rereads and keeps keyboard focus in the list', async () => {
  let initial = true, fail = true;
  const { view } = setup({ path: '/projects/p-0', handler: (path, method, body) => {
    if (path === '/api/project-workspace' && initial) { initial = false; records[0].tasks = [{ id: 't1', projectId: 'p-0', title: 'Kontrollera montage', status: 'TODO', assigneeId: 'u1', assignee: { name: 'Provperson' }, dueDate: '2026-10-29' }]; }
    if (path === '/api/project-tasks/t1/status') {
      if (fail) return Response.json({ error: 'Status kunde inte sparas' }, { status: 503 });
      Object.assign(records[0].tasks[0], body); return records[0].tasks[0];
    }
  } });
  const checkbox = await view.findByRole('checkbox', { name: /Avklarad: Kontrollera montage/ });
  checkbox.focus(); fireEvent.click(checkbox);
  await view.findByRole('alert');
  assert.equal(checkbox.checked, false);
  fail = false;
  await waitFor(() => assert.equal(checkbox.disabled, false));
  checkbox.focus(); fireEvent.click(checkbox);
  await waitFor(() => assert.equal(view.queryAllByRole('checkbox', { name: /Avklarad: Kontrollera montage/ }).length, 0));
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Uppgiftslista');
  assert.equal(requests.filter(r => r.method === 'PATCH').every(r => r.path === '/api/project-tasks/t1/status'), true);
});

test('task creation requires an explicit person and date and coalesces repeated submits before React rerenders', async () => {
  const { view } = setup({ path: '/projects/p-0', handler: (path, method, body) => {
    if (path === '/api/projects/p-0/tasks' && method === 'POST') {
      const task = { ...body, id: 'task-new', projectId: 'p-0', assignee: { id: 'u1', name: 'Provperson' } };
      records[0].tasks.push(task); return task;
    }
  } });
  fireEvent.click(await view.findByRole('button', { name: 'Ny uppgift' }));
  const dialog = within(view.getByRole('dialog'));
  await dialog.findByRole('option', { name: 'Provperson' });
  assert.equal(dialog.getByLabelText('Ansvarig').value, '');
  assert.equal(dialog.getByLabelText('Deadline / uppföljning').value, '');
  fireEvent.change(dialog.getByLabelText('Vad ska göras?'), { target: { value: 'Kontrollera skydd' } });
  fireEvent.change(dialog.getByLabelText('Ansvarig'), { target: { value: 'u1' } });
  fireEvent.change(dialog.getByLabelText('Deadline / uppföljning'), { target: { value: '2026-10-29' } });
  const form = view.getByRole('dialog').querySelector('form');
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog')), false));
  await view.findByText('Kontrollera skydd');
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
  assert.deepEqual(requests.find(r => r.method === 'POST').body, { title: 'Kontrollera skydd', assigneeId: 'u1', dueDate: '2026-10-29', priority: 'NORMAL', status: 'TODO' });
});

test('user editor hides internal costs and omits them when saving unrelated user details', async () => {
  const user = { id: 'u1', name: 'Provperson', email: 'qa@example.test', role: 'EMPLOYEE', active: true, hourlyCost: 456.75, allowIncompleteWeekApproval: true };
  const { view } = setup({ path: '/users', handler: (path, method, body) => {
    if (path === '/api/users') return [user];
    if (path === '/api/users/u1' && method === 'PUT') { Object.assign(user, body); return user; }
  } });
  await view.findByRole('heading', { name: 'Användare' });
  assert.equal(view.queryAllByText(/Intern timkostnad|456,75/).length, 0);
  fireEvent.click(view.getByRole('button', { name: 'Redigera användare Provperson' }));
  const form = within(view.getByRole('dialog'));
  assert.equal(form.queryAllByLabelText(/Intern timkostnad/).length, 0);
  fireEvent.change(form.getByLabelText('Namn *'), { target: { value: 'Nytt provnamn' } });
  fireEvent.click(form.getByRole('button', { name: 'Spara', exact: true }));
  await waitFor(() => assert.ok(requests.some(r => r.method === 'PUT')));
  assert.equal(Object.hasOwn(requests.find(r => r.method === 'PUT').body, 'hourlyCost'), false);
  assert.equal(user.hourlyCost, 456.75);
  assert.equal(user.allowIncompleteWeekApproval, true);
});

test('settings omit hidden VAT without changing the CSV separator or reminder policy', async () => {
  const settings = { companyName: 'QA', vatRate: 25, csvDelimiter: ';', reminderTime: '16:00', reminderEnabled: true };
  const { view } = setup({ path: '/settings', handler: (path, method, body) => {
    if (path === '/api/push-subscriptions') return [];
    if (path === '/api/settings') { if (method === 'PUT') Object.assign(settings, body); return settings; }
  } });
  await view.findByLabelText('Företagsnamn');
  assert.equal(view.queryAllByLabelText('Momssats (%)').length, 0);
  fireEvent.change(view.getByLabelText('Företagsnamn'), { target: { value: 'QA nytt namn' } });
  fireEvent.click(view.getByRole('button', { name: 'Spara inställningar' }));
  await waitFor(() => assert.ok(requests.some(r => r.method === 'PUT')));
  assert.equal(Object.hasOwn(requests.find(r => r.method === 'PUT').body, 'vatRate'), false);
  assert.equal(settings.vatRate, 25);
  assert.equal(settings.csvDelimiter, ';');
  assert.equal(settings.reminderEnabled, true);
});
