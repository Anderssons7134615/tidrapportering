import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';

let dom, vite, Projects, api, auth, cleanup, fireEvent, render, waitFor, within, act, QueryClient, QueryClientProvider, MemoryRouter, useLocation, useNavigate;
let navigate;
let requests = [];
let clients = [];
const originalFetch = globalThis.fetch;
const project = { id: 'project-1', code: '0042', name: 'Testprojekt', customerId: 'customer-1', customer: { id: 'customer-1', name: 'Testkund' }, site: 'Gammal plats', notes: 'Gammal anteckning', budgetHours: 80, billingModel: 'HOURLY', status: 'ONGOING', active: true };
let savedProject;
function CurrentPath() { const location = useLocation(); navigate = useNavigate(); return React.createElement('output', { 'data-testid': 'current-path' }, location.pathname + location.search); }
const controlRow = (p) => ({ ...p, tasks: p.tasks || [], nextTask: null, overdueCount: 0, dueTodayCount: 0, upcomingCount: 0, waitingCount: 0, lastActivityAt: null });

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, HTMLDialogElement: dom.window.HTMLDialogElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle, FormData: dom.window.FormData, localStorage: dom.window.localStorage });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  ({ cleanup, fireEvent, render, waitFor, within, act } = await import('@testing-library/react'));
  ({ QueryClient, QueryClientProvider } = await import('@tanstack/react-query'));
  ({ MemoryRouter, useLocation, useNavigate } = await import('react-router-dom'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ default: Projects } = await vite.ssrLoadModule('/src/pages/Projects.tsx'));
  api = await vite.ssrLoadModule('/src/services/api.ts');
  auth = await vite.ssrLoadModule('/src/stores/authStore.ts');
});

afterEach(() => { cleanup(); clients.forEach((client) => client.clear()); clients = []; requests = []; globalThis.fetch = originalFetch; });
after(async () => { await vite?.close(); dom?.window.close(); });

function renderProjects({ extraProjects = [], tasks = [], failArchive = '', failSave = false, role = 'ADMIN', archiveResponse, initialPath = '/projects' } = {}) {
  savedProject = { ...project, tasks };
  let records = [savedProject, ...extraProjects.map((p) => ({ ...project, ...p }))];
  auth.useAuthStore.setState({ token: 'test-token', user: { id: 'admin-1', name: 'Testadmin', role } });
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url, 'http://localhost');
    const path = parsed.pathname;
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ path, method, body });
    let data;
    if (path.endsWith('/project-control/projects')) {
      const items = records.filter((p) => p.active === (parsed.searchParams.get('active') !== 'false') && (!parsed.searchParams.get('q') || [p.code, p.name, p.customer?.name, p.site].some((value) => value?.toLowerCase().includes(parsed.searchParams.get('q').toLowerCase()))) && (!parsed.searchParams.get('projectStatus') || p.status === parsed.searchParams.get('projectStatus'))).map(controlRow);
      data = { items, summary: { active: items.length, overdue: 0, dueToday: 0, upcoming: 0, invoiceDraftCount: 3 } };
    }
    else if (path.endsWith('/users')) data = [{ id: 'admin-1', name: 'Testadmin', role: 'ADMIN', active: true }];
    else if (path.endsWith('/customers') || path.endsWith('/projects/customer-options')) data = [project.customer];
    else if (path.endsWith('/projects') && method === 'POST') { data = { ...project, ...body, id: 'project-99', code: '0043' }; records.push(data); }
    else if (/\/projects\/project-\d+(\/restore)?$/.test(path)) {
      const id = path.match(/project-\d+/)[0];
      if (method === 'DELETE' && archiveResponse) { const response = await archiveResponse(); if (response instanceof Response) return response; }
      if ((method === 'DELETE' && id === failArchive) || (method === 'PUT' && failSave)) return new Response(JSON.stringify({ error: 'Tillfälligt serverfel, försök igen' }), { status: 503 });
      const record = records.find((p) => p.id === id);
      if (method === 'PUT') Object.assign(record, body);
      if (method === 'DELETE') record.active = false;
      if (method === 'POST') record.active = true;
      savedProject = records[0];
      data = record;
    } else if ((path === '/api/project-tasks/task-1' || path === '/api/project-tasks/task-1/status') && method === 'PATCH') data = { ...tasks[0], ...body };
    else throw new Error(`Unexpected test request ${method} ${path}`);
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
  clients.push(client);
  const view = render(React.createElement(QueryClientProvider, { client }, React.createElement(MemoryRouter, { initialEntries: [initialPath] }, React.createElement(Projects), React.createElement(CurrentPath))));
  return { view, client };
}

test('employee can create a project through a reduced form without fetching financial customer data', async () => {
  const { view } = renderProjects({ role: 'EMPLOYEE' });
  fireEvent.click(await view.findByRole('button', { name: 'Nytt projekt' }));
  const dialog = view.getByRole('dialog');
  const form = within(dialog);
  assert.equal(form.queryByLabelText('Timpris till kund (kr/tim)'), null);
  assert.equal(form.queryByLabelText('Projektnummer'), null);
  assert.equal(form.queryByLabelText('Budget timmar'), null);
  await form.findByRole('option', { name: 'Testkund' });
  fireEvent.change(form.getByLabelText('Projektnamn'), { target: { value: 'Nytt montage' } });
  fireEvent.change(form.getByLabelText('Kund'), { target: { value: 'customer-1' } });
  fireEvent.change(form.getByLabelText('Arbetsplats'), { target: { value: 'Panncentral' } });
  fireEvent.click(form.getByRole('button', { name: 'Skapa projekt' }));
  await waitFor(() => assert.ok(requests.some((request) => request.method === 'POST' && request.path === '/api/projects')));
  assert.deepEqual(requests.find((request) => request.method === 'POST' && request.path === '/api/projects').body,
    { name: 'Nytt montage', customerId: 'customer-1', site: 'Panncentral' });
  assert.equal(requests.some((request) => request.path === '/api/customers' || request.path === '/api/projects/next-code'), false);
});

test('customer appears once, opens its overview then a project with return context', async () => {
  const economy = { reportedHours: 12, unapprovedHours: 4, budgetHours: 10, budgetUsagePercent: 120, warnings: ['Inköpspris saknas på material'] };
  const { view } = renderProjects({ extraProjects: [{ id: 'project-2', name: 'Stort projekt', status: 'PLANNED', economy, tasks: [{ title: 'Hemlig detalj i listan' }] }] });
  const customer = await view.findByRole('link', { name: 'Testkund 2 aktiva projekt' });
  assert.equal(view.getAllByText('Testkund').length, 1);
  assert.equal(customer.getAttribute('href'), '/projects?customerId=customer-1');
  assert.equal(view.queryByText('Testprojekt'), null);
  assert.equal(view.queryByText('Inköpspris saknas på material'), null);
  assert.equal(view.queryByText('Nästa uppgift'), null);
  assert.equal(view.queryByText('Timmar och underlag'), null);
  assert.equal(view.queryAllByRole('checkbox').length, 0);
  assert.equal(view.queryByRole('button', { name: 'Ny uppgift' }), null);
  fireEvent.click(customer);
  await view.findByRole('heading', { name: 'Testkund' });
  const stats = view.container.querySelector('[aria-label="Kundens projektstatus i urvalet"]');
  assert.match(stats.textContent, /Planerade1Pågående1Avslutade0/);
  const row = view.getByRole('link', { name: 'Testprojekt 0042 · Pågående' });
  assert.equal(row.getAttribute('href'), '/projects/project-1?customerId=customer-1');
  assert.equal(row.querySelector('button,input'), null);
  fireEvent.click(row);
  await waitFor(() => assert.equal(view.getByTestId('current-path').textContent, '/projects/project-1?customerId=customer-1'));
});

test('customer IDs remain separate despite identical names and Intern is a separate group', async () => {
  const { view } = renderProjects({ extraProjects: [
    { id: 'project-2', name: 'Andra kunden', customer: { id: 'customer-2', name: 'Testkund' } },
    { id: 'project-3', name: 'Internt jobb', customer: null },
  ] });
  await view.findByRole('link', { name: 'Intern 1 aktivt projekt' });
  assert.equal(view.getAllByRole('link', { name: 'Testkund 1 aktivt projekt' }).length, 2);
  fireEvent.click(view.getByRole('link', { name: 'Intern 1 aktivt projekt' }));
  await view.findByRole('heading', { name: 'Intern' });
  assert.equal(view.getByRole('link', { name: /Internt jobb/ }).getAttribute('href'), '/projects/project-3?internal=1');
  assert.equal(view.queryByRole('link', { name: /Testprojekt/ }), null);
});

test('customer counts follow filters, identity survives an empty search and management stays scoped', async () => {
  const { view } = renderProjects({ initialPath: '/projects?customerId=customer-1', extraProjects: [
    { id: 'project-2', name: 'Planerat arbete', status: 'PLANNED' },
    { id: 'project-3', name: 'Annans projekt', customer: { id: 'customer-2', name: 'Annan kund' } },
  ] });
  await view.findByRole('heading', { name: 'Testkund' });
  assert.ok(view.getByText('2 aktiva projekt'));
  const info = view.getByRole('button', { name: 'Information om Testkund' });
  assert.equal(view.queryByRole('tooltip'), null);
  fireEvent.click(info);
  assert.equal(view.getByRole('tooltip').textContent, 'Välj ett projekt för att öppna detaljerna.');
  fireEvent.keyDown(info, { key: 'Escape' });
  assert.equal(view.queryByRole('tooltip'), null);
  fireEvent.click(view.getByRole('button', { name: 'Filter', exact: true }));
  fireEvent.change(view.getByRole('combobox', { name: 'Filtrera på projektstatus' }), { target: { value: 'PLANNED' } });
  await view.findByText('1 projekt i urvalet');
  assert.match(view.container.querySelector('[aria-label="Kundens projektstatus i urvalet"]').textContent, /Planerade1Pågående0Avslutade0/);
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Saknas' } });
  await view.findByText('Inga projekt matchar');
  assert.ok(view.getByRole('heading', { name: 'Testkund' }));
  fireEvent.change(view.getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(view.getByRole('button', { name: 'Rensa', exact: true }));
  await view.findByText('2 aktiva projekt');
  await openTools(view);
  assert.equal(view.queryByRole('link', { name: /Annans projekt/ }), null);
  assert.equal(view.getByRole('link', { name: /0042.*Testprojekt/ }).getAttribute('href'), '/projects/project-1?customerId=customer-1');
  fireEvent.click(view.getByRole('button', { name: 'Ny uppgift' }));
  const dialog = within(await view.findByRole('dialog', { name: 'Ny uppgift' }));
  assert.equal(dialog.queryByRole('option', { name: /Annans projekt/ }), null);
  fireEvent.click(dialog.getByRole('button', { name: 'Avbryt' }));
  fireEvent.click(view.getByRole('checkbox', { name: 'Markera alla visade' }));
  fireEvent.click(view.getByRole('button', { name: 'Arkivera valda' }));
  await view.findByRole('dialog', { name: 'Arkivera 2 projekt?' });
  await act(async () => navigate('/projects?customerId=customer-2'));
  await view.findByRole('heading', { name: 'Annan kund' });
  assert.equal(view.queryByRole('dialog'), null);
  await openTools(view);
  assert.ok(view.getByText('0 valda'));
  assert.equal(requests.some((r) => r.method === 'DELETE'), false);
});

test('late archive failure cannot restore a previous customer error or selection', async () => {
  let release;
  const { view, client } = renderProjects({ initialPath: '/projects?customerId=customer-1', archiveResponse: () => new Promise((resolve) => { release = resolve; }), extraProjects: [{ id: 'project-2', name: 'Annans projekt', customer: { id: 'customer-2', name: 'Annan kund' } }] });
  await view.findByRole('heading', { name: 'Testkund' });
  await openTools(view);
  fireEvent.click(view.getByRole('checkbox', { name: 'Markera alla visade' }));
  fireEvent.click(view.getByRole('button', { name: 'Arkivera valda' }));
  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Arkivera projekt', exact: true }));
  await waitFor(() => assert.ok(release));
  await act(async () => navigate('/projects?customerId=customer-2'));
  await view.findByRole('heading', { name: 'Annan kund' });
  await act(async () => release(Response.json({ error: 'Sent fel från tidigare kund' }, { status: 503 })));
  await waitFor(() => assert.ok(client.getMutationCache().getAll().some((mutation) => mutation.state.status === 'success')));
  assert.equal(view.queryByRole('alert'), null);
  await openTools(view);
  assert.ok(view.getByText('0 valda'));
  assert.equal(view.queryByText(/Sent fel/), null);
});

test('archive customer and project links preserve archive state through return navigation', async () => {
  const { view } = renderProjects({ initialPath: '/projects?archived=1', extraProjects: [{ id: 'project-2', name: 'Arkivprojekt', active: false, status: 'PLANNED' }] });
  const customer = await view.findByRole('link', { name: 'Testkund 1 arkiverat projekt' });
  assert.equal(customer.getAttribute('href'), '/projects?customerId=customer-1&archived=1');
  fireEvent.click(customer);
  await view.findByRole('heading', { name: 'Testkund' });
  assert.equal(view.queryAllByText('Planerade').length, 0);
  assert.ok(view.getByRole('link', { name: 'Arkivprojekt 0042 · Arkiverad' }));
  assert.equal(view.getByRole('link', { name: /Arkivprojekt/ }).getAttribute('href'), '/projects/project-2?customerId=customer-1&archived=1');
  assert.equal(view.getByRole('link', { name: 'Tillbaka till kunder' }).getAttribute('href'), '/projects?archived=1');
  fireEvent.click(view.getByRole('button', { name: 'Rensa', exact: true }));
  await view.findByRole('link', { name: /Testprojekt/ });
  assert.equal(view.getByTestId('current-path').textContent, '/projects?customerId=customer-1');
});

test('opening archive management goes straight to restore, without a planned label, status filter or automatic write', async () => {
  const { view } = renderProjects({ initialPath: '/project-register?archived=1&manage=1&q=0042', extraProjects: [
    { id: 'project-2', name: 'Vilande arbete', active: false, status: 'PLANNED' },
    { id: 'project-3', name: 'Annat arbete', code: '0043', active: false },
  ] });
  const restore = await view.findByRole('button', { name: /Återställ 0042/ });
  assert.equal(view.getByRole('searchbox').value, '0042');
  assert.equal(view.queryAllByRole('button', { name: /Återställ 0043/ }).length, 0);
  assert.equal(view.queryAllByText(/Planerad/).length, 0);
  fireEvent.click(view.getByRole('button', { name: /Filter/ }));
  assert.equal(view.queryAllByRole('combobox', { name: 'Filtrera på projektstatus' }).length, 0);
  fireEvent.click(restore);
  assert.ok(view.getByRole('dialog', { name: 'Återställ 1 projekt?' }));
  assert.equal(requests.some(r => r.method !== 'GET'), false);
});

test('switching back to active management never shows archived rows while waiting for the server', async () => {
  const { view } = renderProjects({ initialPath: '/project-register?archived=1&manage=1', extraProjects: [{ id: 'project-2', name: 'Gammalt jobb', active: false }] });
  await view.findByRole('button', { name: /Återställ 0042/ });
  const fetchImmediately = globalThis.fetch;
  let release;
  globalThis.fetch = (url, options) => url.includes('active=true')
    ? new Promise(resolve => { release = () => resolve(fetchImmediately(url, options)); })
    : fetchImmediately(url, options);
  fireEvent.click(view.getByRole('button', { name: 'Aktiva', exact: true }));
  await waitFor(() => assert.ok(release));
  assert.equal(view.queryAllByRole('link', { name: /Gammalt jobb/ }).length, 0);
  await act(async () => release());
  await view.findByRole('link', { name: /0042.*Testprojekt/ });
  assert.equal(requests.some(r => r.method !== 'GET'), false);
});

test('unknown and conflicting customer selectors never reveal the company project list', async () => {
  for (const initialPath of ['/projects?customerId=unknown', '/projects?customerId=customer-1&internal=1', '/projects?customerId=&internal=1', '/projects?internal=2']) {
    const { view } = renderProjects({ initialPath });
    await view.findByText('Kunden finns inte i aktuellt urval');
    assert.equal(view.queryByRole('link', { name: /Testprojekt/ }), null);
    await openTools(view);
    assert.equal(view.queryAllByRole('checkbox').length, 0);
    cleanup();
  }
});

test('projects without a customer use Intern and the employee opens only permitted task tools', async () => {
  const task = { id: 'task-1', title: 'Min uppgift', assigneeId: 'admin-1', assignee: { id: 'admin-1', name: 'Testadmin' }, status: 'TODO', priority: 'NORMAL', dueDate: '2026-10-03' };
  const { view, client } = renderProjects({ role: 'EMPLOYEE', tasks: [task], extraProjects: [{ id: 'project-2', name: 'Internt arbete', customer: null }] });
  client.setQueryData(['project-workspace'], { items: [] });
  await view.findByRole('link', { name: 'Intern 1 aktivt projekt' });
  assert.equal(view.queryByRole('button', { name: 'Hantera' }), null);
  assert.ok(view.getByRole('button', { name: 'Nytt projekt' }));
  await openTools(view);
  assert.equal(view.getByRole('button', { name: 'Uppgifter' }).getAttribute('aria-pressed'), 'true');
  assert.equal(view.queryAllByRole('checkbox').length, 0);
  assert.equal(view.queryByRole('button', { name: /Arkiverade|Ny uppgift|Redigera/ }), null);
  fireEvent.click(view.getByRole('button', { name: 'Visa uppgifter för Testprojekt' }));
  assert.ok(view.getByRole('button', { name: 'Min uppgift' }));
  fireEvent.change(view.getByRole('combobox', { name: 'Status för Min uppgift' }), { target: { value: 'IN_PROGRESS' } });
  await waitFor(() => assert.ok(requests.some((r) => r.path === '/api/project-tasks/task-1/status' && r.method === 'PATCH')));
  assert.deepEqual(requests.find((r) => r.path === '/api/project-tasks/task-1/status').body, { status: 'IN_PROGRESS' });
  assert.equal(requests.some((r) => r.path === '/api/project-tasks/task-1'), false);
  await waitFor(() => assert.equal(client.getQueryState(['project-workspace']).isInvalidated, true));
  assert.equal(requests.some((r) => r.path.includes('/customers')), false);
});

test('empty attention filter offers the visible reset action in compact mode', async () => {
  const { view } = renderProjects();
  await openTools(view);
  fireEvent.click(view.getByRole('button', { name: 'Behöver åtgärd' }));
  fireEvent.click(view.getByRole('button', { name: 'Hantera' }));
  await view.findByText('Inga projekt behöver åtgärd i detta urval');
  assert.ok(view.getByText('Välj Rensa för att visa aktiva projekt utan filter.'));
  assert.equal(view.queryByRole('button', { name: 'Aktiva', exact: true }), null);
  fireEvent.click(view.getByRole('button', { name: 'Rensa', exact: true }));
  await view.findByRole('link', { name: /Testkund.*1 (aktivt projekt|projekt i urvalet)/ });
});

test('switching view preserves search and archive filters remain visible and can be cleared', async () => {
  const { view } = renderProjects({ extraProjects: [{ id: 'project-2', name: 'Arkivprojekt', active: false }] });
  await view.findByRole('button', { name: 'Hantera' });
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Test' } });
  await view.findByRole('link', { name: /Testkund.*1 (aktivt projekt|projekt i urvalet)/ });
  await openTools(view);
  assert.equal(view.getByRole('searchbox').value, 'Test');
  fireEvent.click(view.getByRole('button', { name: 'Hantera' }));
  assert.equal(view.getByRole('searchbox').value, 'Test');
  fireEvent.change(view.getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(view.getByRole('button', { name: 'Filter', exact: true }));
  fireEvent.change(view.getByRole('combobox', { name: 'Visa aktiva eller arkiverade projekt' }), { target: { value: 'archived' } });
  await view.findByRole('link', { name: 'Testkund 1 arkiverat projekt' });
  assert.match(view.container.textContent, /Visar:.*Arkiverade/);
  fireEvent.click(view.getByRole('button', { name: 'Rensa', exact: true }));
  await view.findByRole('link', { name: /Testkund.*1 (aktivt projekt|projekt i urvalet)/ });
  assert.equal(view.queryByRole('link', { name: /Arkivprojekt/ }), null);
});

test('purchase link is removed from project tools for admins and employees', async () => {
  for (const role of ['ADMIN', 'EMPLOYEE']) {
    const { view } = renderProjects({ role });
    await openTools(view);
    assert.equal(view.queryByRole('link', { name: /Inköp/ }), null);
    cleanup();
  }
});

async function openTools(view) {
  fireEvent.click(await view.findByRole('button', { name: /^(Hantera|Uppgifter)$/ }));
}

async function openEditor(view) {
  await view.findByRole('link', { name: /0042.*Testprojekt/ });
  // The old UI hides this action in the task disclosure.
  if (!view.queryByRole('button', { name: /Redigera.*Testprojekt/ })) {
    fireEvent.click(view.getByRole('button', { name: /Visa uppgifter/ }));
  }
  fireEvent.click(view.getByRole('button', { name: /Redigera/ }));
  const dialog = await view.findByRole('dialog', { name: 'Redigera projekt' });
  await waitFor(() => assert.ok(within(dialog).getByRole('option', { name: 'Testkund' })));
  return within(dialog);
}

test('clearing optional project fields persists after save and reread', async () => {
  const { view } = renderProjects();
  await openTools(view);
  const dialog = await openEditor(view);
  for (const label of ['Arbetsplats', 'Anteckningar']) fireEvent.change(dialog.getByLabelText(label), { target: { value: '' } });
  fireEvent.change(dialog.getByLabelText('Kund', { exact: true }), { target: { value: '' } });
  fireEvent.click(dialog.getByRole('button', { name: /^Spara/ }));
  await waitFor(() => assert.ok(requests.some((r) => r.method === 'PUT')));
  const reread = await api.projectsApi.get(project.id);
  for (const key of ['customerId', 'site', 'notes']) assert.equal(reread[key], null, `${key} must clear on the server`);
  assert.equal(reread.budgetHours, 80, 'hidden historical budget must remain unchanged');
});

test('archive selection requires confirmation and restores the same project from the archive', async () => {
  const { view } = renderProjects();
  await openTools(view);
  fireEvent.click(await view.findByRole('checkbox', { name: /Markera 0042/ }));
  fireEvent.click(view.getByRole('button', { name: 'Arkivera valda' }));
  assert.equal(requests.some((r) => r.method === 'DELETE'), false);
  fireEvent.click(within(view.getByRole('dialog', { name: 'Arkivera 1 projekt?' })).getByRole('button', { name: 'Arkivera projekt', exact: true }));
  await view.findByText('Inga aktiva projekt');
  assert.equal(savedProject.active, false);
  fireEvent.click(view.getByRole('button', { name: 'Arkiverade', exact: true }));
  const restore = await view.findByRole('button', { name: /Återställ 0042/ });
  await waitFor(() => assert.equal(restore.disabled, false));
  fireEvent.click(restore);
  fireEvent.click(within(view.getByRole('dialog', { name: 'Återställ 1 projekt?' })).getByRole('button', { name: 'Återställ projekt', exact: true }));
  await view.findByText('Inga arkiverade projekt');
  assert.equal(savedProject.active, true);
  assert.equal(savedProject.status, project.status);
});

test('partial archive failures keep failed projects selected with a readable error', async () => {
  const { view } = renderProjects({ extraProjects: [{ id: 'project-2', code: '0043', name: 'Andra projektet' }], failArchive: 'project-2' });
  await openTools(view);
  fireEvent.click(await view.findByRole('checkbox', { name: 'Markera alla visade' }));
  fireEvent.click(view.getByRole('button', { name: 'Arkivera valda' }));
  fireEvent.click(within(view.getByRole('dialog', { name: 'Arkivera 2 projekt?' })).getByRole('button', { name: 'Arkivera projekt', exact: true }));
  assert.match((await view.findByRole('alert')).textContent, /0043.*Tillfälligt serverfel/);
  await waitFor(() => assert.equal(Boolean(view.queryByRole('checkbox', { name: /Markera 0042/ })), false));
  assert.equal(view.getByRole('checkbox', { name: /Markera 0043/ }).checked, true);
  assert.equal(requests.filter((r) => r.method === 'DELETE').length, 2);
});

test('failed saves keep the entered values and show the error inside the editor', async () => {
  const { view } = renderProjects({ failSave: true });
  await openTools(view);
  const dialog = await openEditor(view);
  fireEvent.change(dialog.getByLabelText('Projektnamn'), { target: { value: 'Behåll mitt utkast' } });
  fireEvent.click(dialog.getByRole('button', { name: /^Spara/ }));
  assert.match((await dialog.findByRole('alert')).textContent, /Tillfälligt serverfel/);
  assert.equal(dialog.getByLabelText('Projektnamn').value, 'Behåll mitt utkast');
  assert.equal(savedProject.name, project.name);
});

test('employee sees projects without archive or project editing actions', async () => {
  const { view } = renderProjects({ role: 'EMPLOYEE' });
  await openTools(view);
  await view.findByRole('link', { name: /0042.*Testprojekt/ });
  assert.equal(view.queryAllByRole('checkbox').length, 0);
  assert.equal(view.queryAllByRole('button', { name: /Redigera|Arkiverade/ }).length, 0);
  assert.ok(view.getByRole('button', { name: 'Nytt projekt' }));
});

test('changing search clears selection so hidden projects cannot be archived', async () => {
  const { view } = renderProjects({ extraProjects: [{ id: 'project-2', code: '0043', name: 'Andra projektet' }] });
  await openTools(view);
  fireEvent.click(await view.findByRole('checkbox', { name: /Markera 0042/ }));
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Andra' } });
  await waitFor(() => assert.equal(Boolean(view.queryByRole('checkbox', { name: /Markera 0042/ })), false));
  assert.equal(Boolean(view.queryByRole('button', { name: 'Arkivera valda' })), false);
  assert.equal(requests.some((r) => r.method === 'DELETE'), false);
});

test('manager ignores legacy financial warnings and filters only tasks needing action', async () => {
  const economy = { reportedHours: 12, approvedHours: 8, unapprovedHours: 4, budgetHours: 10, budgetUsagePercent: 120, warnings: ['Inköpspris saknas på material'] };
  const { view } = renderProjects({ extraProjects: [{ id: 'project-2', code: '0043', name: 'Följ upp', economy }] });
  await openTools(view);
  assert.equal(view.queryByText('Inköpspris saknas på material'), null);
  assert.equal(view.queryByText('Timbudget nådd'), null);
  fireEvent.click(view.getByRole('button', { name: 'Behöver åtgärd' }));
  assert.equal(view.queryAllByRole('link', { name: /0043.*Följ upp/ }).length, 0);
  assert.equal(view.queryByRole('link', { name: /0042.*Testprojekt/ }), null);
  assert.equal(view.queryAllByRole('checkbox', { name: /Markera 004/ }).length, 0);
  fireEvent.click(view.getByRole('button', { name: 'Aktiva', exact: true }));
  assert.ok(view.getByRole('link', { name: /0042.*Testprojekt/ }));
  assert.equal(view.getByRole('button', { name: 'Behöver åtgärd' }).getAttribute('aria-pressed'), 'false');
});

test('employee never renders economic fields even if an old cache contains them', async () => {
  const { view } = renderProjects({ role: 'EMPLOYEE', extraProjects: [{ id: 'project-2', code: '0043', name: 'Följ upp', economy: { reportedHours: 12, approvedHours: 8, unapprovedHours: 4, budgetHours: 10, budgetUsagePercent: 120, warnings: ['Timkostnad saknas'] } }] });
  await openTools(view);
  await view.findByRole('link', { name: /0043.*Följ upp/ });
  assert.equal(view.queryByText('Timkostnad saknas'), null);
  assert.equal(view.queryByRole('button', { name: 'Behöver åtgärd' }), null);
  assert.equal(view.queryByRole('link', { name: 'Ekonomi' }), null);
});

test('saving a project refreshes cached detail, dashboard, portfolio and selectors', async () => {
  const { view, client } = renderProjects();
  await openTools(view);
  const keys = [['project', project.id], ['project', project.id, 'summary'], ['dashboard'], ['projects', 'active'], ['project-portfolio'], ['project-control', 'cached-filter']];
  keys.forEach((key) => client.setQueryData(key, { old: true }));
  const dialog = await openEditor(view);
  fireEvent.change(dialog.getByLabelText('Projektnamn'), { target: { value: 'Uppdaterat projekt' } });
  fireEvent.click(dialog.getByRole('button', { name: /^Spara/ }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog', { name: 'Redigera projekt' })), false));
  for (const key of keys) assert.equal(client.getQueryState(key)?.isInvalidated, true, `${key.join('/')} must not keep old values`);
});

test('saving a name preserves a price changed by a colleague after the editor opened', async () => {
  const { view } = renderProjects();
  await openTools(view);
  const dialog = await openEditor(view);
  savedProject.defaultRate = 900;
  savedProject.site = 'Uppdaterat av kollega';
  fireEvent.change(dialog.getByLabelText('Projektnamn'), { target: { value: 'Nytt namn' } });
  fireEvent.click(dialog.getByRole('button', { name: /^Spara/ }));
  await waitFor(() => assert.ok(requests.some((r) => r.method === 'PUT')));
  assert.deepEqual(requests.find((r) => r.method === 'PUT').body, { name: 'Nytt namn' });
  const reread = await api.projectsApi.get(project.id);
  assert.equal(reread.defaultRate, 900);
  assert.equal(reread.site, 'Uppdaterat av kollega');
});

test('clearing an existing task note sends null instead of restoring the previous note', async () => {
  const { view } = renderProjects({ tasks: [{ id: 'task-1', title: 'Kontrollera montage', note: 'Gammal anteckning', assigneeId: 'admin-1', assignee: { name: 'Testadmin' }, status: 'TODO', priority: 'NORMAL', dueDate: '2026-10-01' }] });
  await openTools(view);
  fireEvent.click(await view.findByRole('button', { name: /Visa uppgifter/ }));
  fireEvent.click(view.getByRole('button', { name: 'Kontrollera montage' }));
  const dialog = within(view.getByRole('dialog', { name: 'Redigera uppgift' }));
  fireEvent.change(dialog.getByLabelText('Anteckning, valfri'), { target: { value: '' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.ok(requests.some((r) => r.method === 'PATCH')));
  assert.equal(requests.find((r) => r.method === 'PATCH').body.note, null);
});

test('pending task save blocks close, archive and duplicate submit, then keeps edits after failure', async () => {
  const task = { id: 'task-1', title: 'Kontrollera montage', assigneeId: 'admin-1', assignee: { name: 'Testadmin' }, status: 'TODO', priority: 'NORMAL', dueDate: '2026-10-01' };
  const { view } = renderProjects({ tasks: [task] });
  await openTools(view);
  fireEvent.click(await view.findByRole('button', { name: /Visa uppgifter/ }));
  fireEvent.click(view.getByRole('button', { name: task.title }));
  const element = view.getByRole('dialog', { name: 'Redigera uppgift' });
  const dialog = within(element);
  fireEvent.change(dialog.getByLabelText('Vad ska göras?'), { target: { value: 'Behåll ändringen' } });
  const previousFetch = globalThis.fetch;
  let finish, saves = 0;
  globalThis.fetch = (url, options = {}) => options.method === 'PATCH'
    ? (saves++, new Promise(resolve => { finish = resolve; })) : previousFetch(url, options);
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.equal(dialog.getByRole('button', { name: 'Avbryt' }).disabled, true));
  assert.equal(dialog.getByRole('button', { name: 'Arkivera' }).disabled, true);
  assert.equal(dialog.getByLabelText('Vad ska göras?').matches(':disabled'), true);
  fireEvent.click(dialog.getByRole('button', { name: 'Avbryt' }));
  fireEvent(element, new window.Event('cancel', { cancelable: true }));
  fireEvent.submit(element.querySelector('form'));
  assert.equal(saves, 1);
  assert.equal(element.open, true);
  await act(async () => finish(Response.json({ error: 'Tillfälligt serverfel' }, { status: 503 })));
  await waitFor(() => assert.equal(dialog.getByRole('button', { name: 'Spara uppgift' }).disabled, false));
  assert.equal(dialog.getByLabelText('Vad ska göras?').value, 'Behåll ändringen');
  globalThis.fetch = previousFetch;
  fireEvent.click(dialog.getByRole('button', { name: 'Spara uppgift' }));
  await waitFor(() => assert.equal(Boolean(view.queryByRole('dialog', { name: 'Redigera uppgift' })), false));
  assert.equal(requests.find(r => r.method === 'PATCH').body.title, 'Behåll ändringen');
});
