import assert from 'node:assert/strict';
import { before, after, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';

let validPlanningAssignments, dom, vite, Planning, auth, render, cleanup, fireEvent, waitFor, act, within, QueryClient, QueryClientProvider, createMemoryRouter, RouterProvider;
const clients = [], originalFetch = globalThis.fetch;
const projectOptions = [{ id: 'proj-1', code: 'P1001', name: 'Ica Maxi ventilation', customer: { id: 'c1', name: 'Ica' } }];
const documentFixture = { weeks: [{ startDate: '2026-10-26', note: 'Preliminärt', people: [{ name: 'Testperson', days: ['Jobb A','Jobb B','','',''] }] }], jobs: [{ name: 'Jobb A', details: 'Två dagar', deadline: 'V44' }], issues: 'Behöver bemanning' };
before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, HTMLDialogElement: dom.window.HTMLDialogElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle, localStorage: dom.window.localStorage, FormData: dom.window.FormData });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  window.confirm = () => true;
  window.PointerEvent = class extends window.MouseEvent {
    constructor(type, init = {}) { super(type, init); Object.assign(this, { pointerId: init.pointerId ?? 1, pointerType: init.pointerType ?? 'touch', isPrimary: init.isPrimary ?? true }); }
  };
  const captures = new WeakMap();
  HTMLElement.prototype.setPointerCapture = function(id) { captures.set(this, id); };
  HTMLElement.prototype.hasPointerCapture = function(id) { return captures.get(this) === id; };
  HTMLElement.prototype.releasePointerCapture = function() { captures.delete(this); };

  dom.window.HTMLElement.prototype.scrollIntoView = function () {};
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  ({ render, cleanup, fireEvent, waitFor, act, within } = await import('@testing-library/react'));
  ({ QueryClient, QueryClientProvider } = await import('@tanstack/react-query'));
  ({ createMemoryRouter, RouterProvider } = await import('react-router-dom'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ default: Planning } = await vite.ssrLoadModule('/src/pages/Planning.tsx'));
  auth = await vite.ssrLoadModule('/src/stores/authStore.ts');
  ({ validPlanningAssignments } = await vite.ssrLoadModule('/src/utils/planningAssignments.ts'));
});
afterEach(() => { cleanup(); clients.splice(0).forEach(c => c.clear()); globalThis.fetch = originalFetch; localStorage.clear(); });
after(async () => { await vite?.close(); dom?.window.close(); });
function setup({ role = 'ADMIN', empty = false, failSave = false, failComment = false, failLoad = false, initialDocument = documentFixture } = {}) {
  auth.useAuthStore.setState({ token: 'synthetic-test', user: { id: 'u1', companyId: 'a', role, name: 'Testperson' } });
  let board = empty ? null : { id: 'p1', document: structuredClone(initialDocument), revision: 1, updatedAt: '2026-10-21T10:00:00Z' }, comments = [], requests = [], commentAttempts = 0;
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, 'http://localhost').pathname, method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ path, method, body });
    if (path.endsWith('/users')) return Response.json([
      { id: '00000000-0000-4000-8000-000000000001', name: 'Kontoperson', active: true, role: 'EMPLOYEE' },
      { id: '00000000-0000-4000-8000-000000000002', name: 'Inaktiv person', active: false, role: 'EMPLOYEE' },
      { id: '00000000-0000-4000-8000-000000000003', name: 'Ekonom', active: true, role: 'ACCOUNTANT' },
    ]);
    if (path.endsWith('/projects/options')) return Response.json(projectOptions);
    if (path.endsWith('/planning') && method === 'GET') return failLoad ? Response.json({ error: 'Testfel' }, { status: 503 }) : Response.json(board);
    if (path.endsWith('/planning') && method === 'PUT') {
      if (failSave) return Response.json({ error: 'Planeringen har ändrats' }, { status: 409 });
      board = { id: 'p1', document: body.document, revision: (board?.revision || 0) + 1, updatedAt: '2026-10-21T11:00:00Z' };
      return Response.json(board);
    }
    if (path.endsWith('/comments') && method === 'GET') return Response.json({ items: comments, hasMore: false });
    if (path.endsWith('/comments') && method === 'POST') {
      if (failComment && commentAttempts++ === 0) return Response.json({ error: 'Tillfälligt fel' }, { status: 503 });
      const c = { id: 'c1', content: body.content, author: { id: 'u1', name: 'Testperson' }, createdAt: '2026-10-21T11:00:00Z' }; comments.push(c); return Response.json(c);
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  };
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } }); clients.push(cache);
  const router = createMemoryRouter([{ path: '/planning', element: React.createElement(Planning) }, { path: '/elsewhere', element: React.createElement('p', null, 'Annan sida') }], { initialEntries: ['/planning'] });
  return { view: render(React.createElement(QueryClientProvider, { client: cache }, React.createElement(RouterProvider, { router }))), router, requests };
}
test('employee and supervisor read the plan and post advice; retry uses the same request key', async () => {
  for (const role of ['EMPLOYEE', 'SUPERVISOR']) {
    const { view, requests } = setup({ role, failComment: true });
    await view.findByText('Behöver bemanning');
    assert.equal(view.queryByRole('button', { name: 'Redigera planering' }), null);
    assert.equal(view.queryByLabelText('Dag att planera'), null);
    const field = view.getByLabelText('Din kommentar');
    fireEvent.change(field, { target: { value: 'Kan hjälpa på torsdag' } });
    fireEvent.click(view.getByRole('button', { name: 'Publicera kommentar' }));
    await view.findByRole('alert'); assert.equal(field.value, 'Kan hjälpa på torsdag');
    fireEvent.click(view.getByRole('button', { name: 'Publicera kommentar' }));
    await view.findByText('Din kommentar är publicerad.');
    await view.findByText('Kan hjälpa på torsdag');
    assert.equal(field.value, '');
    const posts = requests.filter(r => r.method === 'POST'); assert.equal(posts.length, 2); assert.equal(posts[0].body.requestKey, posts[1].body.requestKey);
    assert.equal(requests.some(r => r.method === 'PUT' || r.path.endsWith('/users')), false); cleanup();
  }
});

test('admin explicitly links a person to an account and the link follows a new week', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const accountSelect = view.getByLabelText('Konto för Testperson');
  await within(accountSelect).findByRole('option', { name: 'Kontoperson' });
  assert.equal(view.queryByRole('option', { name: 'Inaktiv person' }), null);
  assert.equal(view.queryByRole('option', { name: 'Ekonom' }), null);
  fireEvent.change(view.getByLabelText('Konto för Testperson'), { target: { value: '00000000-0000-4000-8000-000000000001' } });
  fireEvent.change(view.getByLabelText('Datum i ny vecka'), { target: { value: '2026-11-02' } });
  fireEvent.click(view.getByRole('button', { name: 'Lägg till vecka' }));
  assert.equal(view.getByLabelText('Konto för Testperson').value, '00000000-0000-4000-8000-000000000001');
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const saved = requests.find(request => request.method === 'PUT').body.document;
  assert.equal(saved.weeks.length, 2);
  assert.ok(saved.weeks.every(week => week.people[0].userId === '00000000-0000-4000-8000-000000000001'));
});
test('admin edits a weekday and saves the expected revision', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Testperson måndag'), { target: { value: 'Nytt jobb' } });
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  assert.ok(within(view.getByRole('table')).getByText('Nytt jobb'));
  const put = requests.find(r => r.method === 'PUT'); assert.equal(put.body.expectedRevision, 1); assert.equal(put.body.document.weeks[0].people[0].days[0], 'Nytt jobb');
});

test('personal read status ignores the admin draft until the plan is published', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].userId = 'u1';
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Markera min plan som läst' }));
  fireEvent.click(view.getByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Testperson måndag'), { target: { value: 'Nytt publicerat jobb' } });
  assert.ok(view.getByText('Din plan är markerad som läst.'));
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  assert.ok(view.getByText('Din plan har ändrats sedan du markerade den som läst.'));
});
function dragData() {
  const values = new Map();
  return { setData: (type, value) => values.set(type, value), getData: type => values.get(type) || '', get types() { return [...values.keys()]; }, effectAllowed: '' };
}

test('adding a second job preserves the first job, day text and the rest of the saved plan', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: 'Jobb B', details: 'Ytterligare jobb', deadline: '' });
  initialDocument.weeks.push({ startDate: '2026-11-02', note: 'Orörd vecka', people: [{ name: 'Testperson', days: ['Annat','','','',''] }] });
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Vecka'), { target: { value: '2026-10-26' } });
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb B' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }));
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const expected = structuredClone(initialDocument);
  expected.weeks[0].people[0].assignments = [['Jobb B'], [], [], [], []];
  const put = requests.find(r => r.method === 'PUT');
  assert.equal(put.body.expectedRevision, 1);
  assert.deepEqual(put.body.document, expected);
  assert.match(view.getByRole('list', { name: 'Testperson måndag: tilldelade jobb' }).textContent, /Jobb B/);
});

test('removing one assignment preserves other jobs and imported text and restores focus', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].days[0] = '  Originaltext\nNotering  ';
  initialDocument.weeks[0].people[0].assignments = [['Jobb A', 'Jobb B'], [], [], [], []];
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Ta bort Testperson från Jobb B' }));
  let dialog = view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
  fireEvent.click(view.getByRole('button', { name: 'Ta bort Testperson från Jobb B' }));
  dialog = view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Ta bort tilldelning' }));
  assert.equal(Boolean(view.queryByRole('button', { name: 'Dra Testperson från Jobb B' })), false);
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }));
  assert.equal(view.getByLabelText('Testperson måndag').value, '  Originaltext\nNotering  ');
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Välj Testperson');
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const expected = structuredClone(initialDocument);
  expected.weeks[0].people[0].assignments[0] = ['Jobb A'];
  assert.deepEqual(requests.find(r => r.method === 'PUT').body.document, expected);
});

test('dragging assigns only the chosen person, weekday and week and saves explicitly', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks.push({ startDate: '2026-11-02', note: 'Nästa vecka', people: [{ name: 'Testperson', days: ['Annat','','','',''] }] });
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Vecka'), { target: { value: '2026-10-26' } });
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb A' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson onsdag').value, '');
  assert.match(view.getByRole('list', { name: 'Testperson onsdag: tilldelade jobb' }).textContent, /Jobb A/);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const expected = structuredClone(initialDocument);
  expected.weeks[0].people[0].assignments = [[], [], ['Jobb A'], [], []];
  const put = requests.find(r => r.method === 'PUT');
  assert.equal(put.body.expectedRevision, 1);
  assert.deepEqual(put.body.document, expected);
});

test('touch and keyboard controls assign the selected day without dragging or auto-saving', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '4' } });
  fireEvent.click(view.getByRole('button', { name: 'Välj Testperson' }));
  fireEvent.change(view.getByLabelText('Jobb att tilldela'), { target: { value: '0' } });
  fireEvent.click(view.getByRole('button', { name: 'Tilldela vald dag' }));
  assert.equal(view.getByLabelText('Testperson fredag').value, '');
  assert.match(view.getByRole('list', { name: 'Testperson fredag: tilldelade jobb' }).textContent, /Jobb A/);
  assert.equal(view.getByLabelText('Testperson tisdag').value, 'Jobb B');
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  await view.findByText(/Testperson.*Jobb A.*fredag.*inte sparad/);
});

test('adding to a day with existing text preserves that text without an overwrite dialog', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '1' } });
  const drop = () => {
    const dataTransfer = dragData();
    fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
    fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb A' }), { dataTransfer });
  };
  drop();
  assert.equal(Boolean(view.queryByRole('dialog')), false);
  assert.equal(view.getByLabelText('Testperson tisdag').value, 'Jobb B');
  assert.match(view.getByRole('list', { name: 'Testperson tisdag: tilldelade jobb' }).textContent, /Jobb A/);
  drop();
  assert.equal(within(view.getByRole('list', { name: 'Testperson tisdag: tilldelade jobb' })).getAllByRole('listitem').length, 1);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

test('external drag data cannot change the planning document', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
  const dataTransfer = dragData();
  dataTransfer.setData('application/x-tidapp-planning-person', '0');
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb A' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson onsdag').value, '');
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

for (const changed of ['weekday', 'week', 'person removal', 'job rename']) {
  test(`stale drag after ${changed} never changes another planning cell`, async () => {
    const initialDocument = structuredClone(documentFixture);
    initialDocument.weeks[0].people.push({ name: 'Testperson', days: ['', '', '', '', ''] });
    initialDocument.weeks.push({ startDate: '2026-11-02', note: '', people: [{ name: 'Testperson', days: ['', '', '', '', ''] }] });
    const { view, requests } = setup({ initialDocument });
    fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
    fireEvent.change(view.getByLabelText('Vecka'), { target: { value: '2026-10-26' } });
    fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
    const dataTransfer = dragData();
    fireEvent.dragStart(view.getAllByRole('button', { name: 'Välj Testperson' })[0], { dataTransfer });
    if (changed === 'weekday') fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '3' } });
    if (changed === 'week') fireEvent.change(view.getByLabelText('Vecka'), { target: { value: '2026-11-02' } });
    if (changed === 'person removal') fireEvent.click(view.getAllByRole('button', { name: 'Ta bort rad' })[0]);
    if (changed === 'job rename') fireEvent.change(view.getByLabelText('Jobb / beställare'), { target: { value: 'Nytt jobb' } });
    fireEvent.drop(view.getByRole('region', { name: changed === 'job rename' ? 'Jobb Nytt jobb' : 'Jobb Jobb A' }), { dataTransfer });
    assert.ok(view.getAllByLabelText('Testperson onsdag').every(field => field.value === ''));
    assert.equal(view.queryByRole('dialog', { name: 'Ändra planering för Testperson?' }), null);
    assert.equal(requests.some(r => r.method === 'PUT'), false);
  });
}

test('duplicate job names block ambiguous assignments and explain how to fix them', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ ...initialDocument.jobs[0], details: 'Annat jobb med samma namn' });
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  fireEvent.drop(view.getAllByRole('region', { name: 'Jobb Jobb A' })[0], { dataTransfer });
  assert.equal(view.getByLabelText('Testperson onsdag').value, '');
  assert.ok(view.getAllByText('Ge jobben olika namn innan du tilldelar personal.').length > 0);
});

test('unnamed jobs are not shown as assignments for people with an empty day', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: '', details: '', deadline: '' });
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
  const unnamed = view.getByRole('region', { name: 'Jobb' });
  assert.equal(Boolean(within(unnamed).queryByText('Testperson')), false);
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  fireEvent.drop(unnamed, { dataTransfer });
  assert.equal(view.getByLabelText('Testperson onsdag').value, '');
});

test('saving disables assignment controls and ignores an in-flight drag', async () => {
  const { view } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '2' } });
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  const fetch = globalThis.fetch;
  let release;
  globalThis.fetch = (url, options = {}) => options.method === 'PUT'
    ? new Promise(resolve => { release = () => resolve(fetch(url, options)); }) : fetch(url, options);
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await waitFor(() => assert.equal(view.getByRole('button', { name: 'Välj Testperson' }).disabled, true));
  assert.equal(view.getByRole('button', { name: 'Välj Testperson' }).draggable, false);
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb A' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson onsdag').value, '');
  await waitFor(() => assert.equal(typeof release, 'function'));
  release();
  await view.findByText('Planeringen är sparad och synlig för personalen.');
});

test('a name dragged from a job is added to another job without removing the original', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }), { dataTransfer });
  fireEvent.dragOver(view.getByRole('region', { name: 'Jobb Jobb B' }), { dataTransfer });
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb B' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }));
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
});

test('dropping a person onto their existing job changes nothing and needs no confirmation', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const dataTransfer = dragData();
  fireEvent.dragStart(view.getByRole('button', { name: 'Välj Testperson' }), { dataTransfer });
  fireEvent.drop(view.getByRole('region', { name: 'Jobb Jobb A' }), { dataTransfer });
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.equal(Boolean(view.queryByRole('dialog', { name: 'Ändra planering för Testperson?' })), false);
  await view.findByText(/Ingen ändring gjord/);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

test('additive keyboard assignment returns focus to the person instead of the disabled action', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Välj Testperson' }));
  fireEvent.change(view.getByLabelText('Jobb att tilldela'), { target: { value: '1' } });
  const assign = view.getByRole('button', { name: 'Tilldela vald dag' });
  assign.focus();
  fireEvent.click(assign);
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }));
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Välj Testperson');
});

test('renamed or removed jobs retain their saved assignments and allow explicit removal', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].assignments = [['Tidigare jobb'], [], [], [], []];
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  assert.ok(view.getByText('Tidigare jobb', { selector: 'h5' }));
  fireEvent.click(view.getByRole('button', { name: 'Ta bort Testperson från Tidigare jobb' }));
  fireEvent.click(within(view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' })).getByRole('button', { name: 'Ta bort tilldelning' }));
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.equal(Boolean(view.queryByRole('button', { name: 'Ta bort Testperson från Tidigare jobb' })), false);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

test('multiline job names are atomic and a 500-character day note is never rewritten', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].days[0] = 'x'.repeat(500);
  initialDocument.jobs = ['A', 'B', 'A\nB'].map(name => ({ name, details: '', deadline: '' }));
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  for (const index of ['2', '0', '1', '2']) {
    fireEvent.click(view.getByRole('button', { name: 'Välj Testperson' }));
    fireEvent.change(view.getByLabelText('Jobb att tilldela'), { target: { value: index } });
    fireEvent.click(view.getByRole('button', { name: 'Tilldela vald dag' }));
  }
  assert.equal(view.getByLabelText('Testperson måndag').value, 'x'.repeat(500));
  const list = view.getByRole('list', { name: 'Testperson måndag: tilldelade jobb' });
  assert.deepEqual(within(list).getAllByRole('listitem').map(item => item.textContent), ['A\nB', 'A', 'B']);
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  assert.deepEqual(requests.find(r => r.method === 'PUT').body.document.weeks[0].people[0], {
    ...initialDocument.weeks[0].people[0], assignments: [['A\nB', 'A', 'B'], [], [], [], []],
  });
});

test('a revision conflict keeps all added jobs and the original text in the draft', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view, requests } = setup({ initialDocument, failSave: true });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Välj Testperson' }));
  fireEvent.change(view.getByLabelText('Jobb att tilldela'), { target: { value: '1' } });
  fireEvent.click(view.getByRole('button', { name: 'Tilldela vald dag' }));
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByRole('alert');
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
  assert.equal(requests.find(r => r.method === 'PUT').body.expectedRevision, 1);
});

test('client assignment validation matches server bounds without splitting or normalizing names', () => {
  for (const value of [null, [], [[], [], [], []], ['A', [], [], [], []], [[null], [], [], [], []], [[' '], [], [], [], []], [['A', 'A'], [], [], [], []], [['x'.repeat(201)], [], [], [], []], [Array.from({ length: 201 }, (_, index) => String(index)), [], [], [], []]]) assert.equal(validPlanningAssignments(value), false);
  const names = [['A', 'B', 'A\nB', ' Naam '], [], [], [], []];
  assert.equal(validPlanningAssignments(names), true);
  assert.equal(validPlanningAssignments([Array.from({ length: 200 }, (_, index) => String(index)), [], [], [], []]), true);
  assert.deepEqual(names[0], ['A', 'B', 'A\nB', ' Naam ']);
});

test('removing an exact legacy job clears only that job and keeps additional assignments', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].assignments = [['Jobb B'], [], [], [], []];
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Ta bort Testperson från Jobb A' }));
  const dialog = view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' });
  assert.match(dialog.textContent, /Dagtexten är exakt detta jobbnamn/);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Ta bort tilldelning' }));
  assert.equal(view.getByLabelText('Testperson måndag').value, '');
  assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb B' }));
  assert.equal(view.getByLabelText('Testperson tisdag').value, 'Jobb B');
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const expected = structuredClone(initialDocument);
  expected.weeks[0].people[0].days[0] = '';
  assert.deepEqual(requests.find(r => r.method === 'PUT').body.document, expected);
});

test('a stale removal confirmation cannot change a person row edited after the dialog opened', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks[0].people[0].assignments = [['Jobb B'], [], [], [], []];
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const { view } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Ta bort Testperson från Jobb B' }));
  fireEvent.change(view.getByLabelText('Namn på rad 1'), { target: { value: 'Nytt namn' } });
  fireEvent.click(within(view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' })).getByRole('button', { name: 'Ta bort tilldelning' }));
  assert.ok(view.getByRole('button', { name: 'Dra Nytt namn från Jobb B' }));
  assert.equal(view.getByLabelText('Nytt namn måndag').value, 'Jobb A');
});

test('literal names with surrounding whitespace remain removable without deleting the canonical job', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs = [{ name: 'Naam', details: '', deadline: '' }];
  initialDocument.weeks[0].people[0].days[0] = '  Originaltext\nNotering  ';
  initialDocument.weeks[0].people[0].assignments = [['Naam', ' Naam '], [], [], [], []];
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const orphan = view.getByRole('region', { name: 'Tidigare tilldelning Naam' });
  fireEvent.click(within(orphan).getByRole('button', { name: 'Ta bort Testperson från Naam' }));
  fireEvent.click(within(view.getByRole('dialog', { name: 'Ta bort tilldelning för Testperson?' })).getByRole('button', { name: 'Ta bort tilldelning' }));
  assert.deepEqual(within(view.getByRole('list', { name: 'Testperson måndag: tilldelade jobb' })).getAllByRole('listitem').map(item => item.textContent), ['Naam']);
  assert.equal(view.getByLabelText('Testperson måndag').value, '  Originaltext\nNotering  ');
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  const expected = structuredClone(initialDocument);
  expected.weeks[0].people[0].assignments[0] = ['Naam'];
  assert.deepEqual(requests.find(r => r.method === 'PUT').body.document, expected);
});

test('malformed imported assignment lists are rejected before replacing the draft', async () => {
  const { view, requests } = setup({ empty: true });
  fireEvent.click(await view.findByRole('button', { name: 'Skapa planering' }));
  const malformed = structuredClone(documentFixture);
  malformed.weeks[0].people[0].assignments = [['Jobb A'], [], [], []];
  fireEvent.change(view.getByLabelText('Planeringsfil (.json)'), { target: { files: [{ size: 500, text: async () => JSON.stringify(malformed) }] } });
  await view.findByText('Filen har inte rätt planeringsformat.');
  assert.ok(view.getByText('Inga veckor tillagda.'));
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

test('conflicting save retains draft and navigation requires a decision', async () => {
  const { view, router } = setup({ failSave: true });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.change(view.getByLabelText('Testperson måndag'), { target: { value: 'Bevara mig' } });
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByRole('alert'); assert.equal(view.getByLabelText('Testperson måndag').value, 'Bevara mig');
  await act(async () => router.navigate('/elsewhere'));
  await view.findByRole('dialog'); assert.equal(router.state.location.pathname, '/planning');
  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Avbryt', exact: true }));
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null));
  assert.equal(view.getByLabelText('Testperson måndag').value, 'Bevara mig');
});
test('empty plan and fetch failure do not pretend a plan is published', async () => {
  const empty = setup({ role: 'EMPLOYEE', empty: true }); await empty.view.findByText('Ingen planering publicerad ännu'); assert.equal(empty.view.queryByLabelText('Din kommentar'), null); cleanup();
  const failed = setup({ failLoad: true }); await failed.view.findByText('Planeringen kunde inte hämtas'); assert.equal(failed.view.queryByRole('button', { name: 'Skapa planering' }), null);
});

test('empty names identify the exact person or job and never send invalid saves', async () => {
  const { view, requests } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  fireEvent.click(view.getByRole('button', { name: 'Lägg till person' }));
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText(/Ange personens namn på rad 2 i V44/);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
  fireEvent.change(view.getByLabelText('Namn på rad 2'), { target: { value: 'Ny person' } });
  fireEvent.click(view.getByRole('button', { name: 'Lägg till jobb' }));
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText(/Ange namnet för jobb 2 under Jobb/);
  assert.equal(requests.some(r => r.method === 'PUT'), false);
});

test('an unsent employee comment survives cancelled navigation and warns before reload', async () => {
  const { view, router } = setup({ role: 'EMPLOYEE' });
  fireEvent.change(await view.findByLabelText('Din kommentar'), { target: { value: 'Mitt oskickade råd' } });
  const unload = new window.Event('beforeunload', { cancelable: true }); window.dispatchEvent(unload); assert.equal(unload.defaultPrevented, true);
  await act(async () => router.navigate('/elsewhere'));
  const dialog = await view.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null));
  assert.equal(view.getByLabelText('Din kommentar').value, 'Mitt oskickade råd');
  fireEvent.click(view.getByRole('button', { name: 'Publicera kommentar' }));
  await view.findByText('Din kommentar är publicerad.');
  await act(async () => router.navigate('/elsewhere'));
  await view.findByText('Annan sida');
});

function point(type = 'touch', x = 20, y = 30) { return { pointerId: 7, pointerType: type, isPrimary: true, button: 0, clientX: x, clientY: y }; }
test('finger and pen drag add jobs to the chosen day without rewriting notes or auto-saving', async () => {
  for (const type of ['touch', 'pen']) {
    const initialDocument = structuredClone(documentFixture);
    initialDocument.jobs.push({ name: 'Jobb C', details: '', deadline: '' });
    const { view, requests } = setup({ initialDocument });
    fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
    fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '1' } });
    const source = view.getByRole('button', { name: 'Välj Testperson' });
    const target = view.getByRole('region', { name: 'Jobb Jobb C' });
    document.elementFromPoint = () => target.querySelector('h5');
    fireEvent.pointerDown(source, point(type));
    fireEvent.pointerMove(source, point(type, 80, 100));
    assert.equal(target.dataset.dropState, 'over');
    fireEvent.pointerUp(source, point(type, 80, 100));
    fireEvent.click(source, { detail: 1 });
    assert.equal(source.getAttribute('aria-pressed'), 'false');
    assert.equal(source.hasPointerCapture(7), false);
    assert.equal(view.getByLabelText('Testperson tisdag').value, 'Jobb B');
    assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb C' }));
    assert.equal(requests.some(r => r.method === 'PUT'), false);
    fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
    await view.findByText('Planeringen är sparad och synlig för personalen.');
    assert.deepEqual(requests.find(r => r.method === 'PUT').body.document.weeks[0].people[0], {
      ...initialDocument.weeks[0].people[0], assignments: [[], ['Jobb C'], [], [], []],
    });
    cleanup();
  }
});
test('touch tap, cancellation, Escape, outside drop and stale context never assign', async () => {
  for (const mode of ['tap', 'cancel', 'capture-lost', 'escape', 'outside', 'day', 'edited', 'foreign-pointer']) {
    const initialDocument = structuredClone(documentFixture);
    initialDocument.jobs.push({ name: 'Jobb C', details: '', deadline: '' });
    const { view } = setup({ initialDocument });
    fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
    const source = view.getByRole('button', { name: 'Välj Testperson' });
    document.elementFromPoint = () => mode === 'outside' ? document.body : view.getByRole('region', { name: 'Jobb Jobb C' });
    fireEvent.pointerDown(source, point());
    fireEvent.pointerMove(source, point('touch', mode === 'tap' ? 23 : 80, mode === 'tap' ? 33 : 100));
    if (mode === 'cancel') fireEvent.pointerCancel(source, point());
    if (mode === 'capture-lost') fireEvent.lostPointerCapture(source, point());
    if (mode === 'escape') fireEvent.keyDown(window, { key: 'Escape' });
    if (mode === 'day') fireEvent.change(view.getByLabelText('Dag att planera'), { target: { value: '1' } });
    if (mode === 'edited') fireEvent.change(view.getByLabelText('Namn på rad 1'), { target: { value: 'Ny person' } });
    fireEvent.pointerUp(source, { ...point('touch', 80, 100), ...(mode === 'foreign-pointer' ? { pointerId: 8 } : {}) });
    assert.equal(view.queryByRole('button', { name: /Dra .* från Jobb C/ }), null, mode);
    if (mode === 'tap') { fireEvent.click(source); assert.equal(source.getAttribute('aria-pressed'), 'true'); }
    cleanup();
  }
});

test('touch from an assigned name scrolls list and page edges and stops scrolling after drop', async () => {
  const initialDocument = structuredClone(documentFixture);
  initialDocument.jobs.push({ name: 'Jobb C', details: '', deadline: '' });
  const { view, requests } = setup({ initialDocument });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const source = view.getByRole('button', { name: 'Dra Testperson från Jobb A' });
  const target = view.getByRole('region', { name: 'Jobb Jobb C' });
  const list = view.getByRole('group', { name: 'Jobb att släppa namn på' });
  list.getBoundingClientRect = () => ({ left: 0, right: 300, top: 300, bottom: 600 });
  document.elementFromPoint = () => target;
  const original = { requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame, scrollBy: window.scrollBy };
  const frames = new Map(), pageScrolls = [];
  let nextId = 0;
  window.requestAnimationFrame = callback => { frames.set(++nextId, callback); return nextId; };
  window.cancelAnimationFrame = id => frames.delete(id);
  window.scrollBy = (x, y) => pageScrolls.push([x, y]);
  const tick = () => { const [id, callback] = frames.entries().next().value; frames.delete(id); act(() => callback()); };
  try {
    fireEvent.pointerDown(source, point());
    fireEvent.pointerMove(source, point('touch', 100, 585));
    tick();
    assert.equal(list.scrollTop, 10);
    assert.equal(pageScrolls.length, 0);
    assert.equal(target.dataset.dropState, 'over');
    fireEvent.pointerMove(source, point('touch', 500, window.innerHeight - 5));
    tick();
    assert.deepEqual(pageScrolls, [[0, 10]]);
    fireEvent.pointerUp(source, point('touch', 100, 500));
    assert.equal(frames.size, 0);
    assert.equal(source.hasPointerCapture(7), false);
    assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb A' }));
    assert.ok(view.getByRole('button', { name: 'Dra Testperson från Jobb C' }));
    assert.equal(view.getByLabelText('Testperson måndag').value, 'Jobb A');
    assert.equal(requests.some(request => request.method === 'PUT'), false);
  } finally { cleanup(); Object.assign(window, original); }
});

test('a cancelled touch gesture does not swallow the next physical mouse click', async () => {
  const { view } = setup();
  fireEvent.click(await view.findByRole('button', { name: 'Redigera planering' }));
  const source = view.getByRole('button', { name: 'Välj Testperson' });
  document.elementFromPoint = () => document.body;
  fireEvent.pointerDown(source, point());
  fireEvent.pointerMove(source, point('touch', 80, 100));
  fireEvent.pointerCancel(source, point());
  fireEvent.pointerDown(source, point('mouse'));
  fireEvent.pointerUp(source, point('mouse'));
  fireEvent.click(source, { detail: 1 });
  assert.equal(source.getAttribute('aria-pressed'), 'true');
});

async function boardSetup(extraWeeks = []) {
  const { stockholmDate } = await vite.ssrLoadModule('/src/utils/planningOverview.ts');
  const { format, startOfISOWeek, parseISO, addDays } = await import('date-fns');
  const monday = format(startOfISOWeek(parseISO(stockholmDate())), 'yyyy-MM-dd');
  const next = format(addDays(parseISO(monday), 7), 'yyyy-MM-dd');
  const initialDocument = structuredClone(documentFixture);
  initialDocument.weeks.push({ startDate: monday, note: '', people: [{ name: 'Kontoperson', userId: '00000000-0000-4000-8000-000000000001', days: ['', '', '', '', 'Kurs'] }] }, ...extraWeeks);
  initialDocument.jobs.push({ name: 'Jobb B', details: '', deadline: '' });
  const result = setup({ initialDocument });
  fireEvent.click(await result.view.findByRole('button', { name: 'Redigera planering' }));
  const grid = await result.view.findByRole('grid');
  const cell = (week, day) => grid.querySelector(`[data-cell="${week}|${day}|u:00000000-0000-4000-8000-000000000001"]`);
  return { ...result, grid, cell, monday, next };
}
const savedDocument = async (view, requests) => {
  fireEvent.click(view.getByRole('button', { name: 'Spara planering' }));
  await view.findByText('Planeringen är sparad och synlig för personalen.');
  return requests.find(request => request.method === 'PUT').body.document;
};

test('board: dragging over several days and clicking a job plans them all; undo restores; nothing saves until Spara', async () => {
  const { view, requests, cell, monday } = await boardSetup();
  fireEvent.pointerDown(cell(monday, 0), { button: 0, buttons: 1, pointerType: 'mouse' });
  fireEvent.pointerOver(cell(monday, 2), { buttons: 1, pointerType: 'mouse' });
  fireEvent.pointerUp(window, { pointerType: 'mouse' });
  assert.ok(view.getByText('3 dagar valda'));
  fireEvent.click(view.getByRole('button', { name: 'Sätt Jobb A på valda dagar' }));
  assert.ok(view.getByText(/Jobb A satt på 3 dagar/));
  fireEvent.click(view.getByRole('button', { name: 'Sätt Jobb B på valda dagar' }));
  fireEvent.click(view.getByRole('button', { name: 'Ångra senaste ändringen i tavlan' }));
  assert.equal(requests.some(request => request.method === 'PUT'), false);
  const saved = await savedDocument(view, requests);
  const person = saved.weeks.find(week => week.startDate === monday).people[0];
  assert.deepEqual(person.assignments, [['Jobb A'], ['Jobb A'], ['Jobb A'], [], []]);
  assert.equal(person.days[4], 'Kurs');
  assert.deepEqual(saved.weeks.find(week => week.startDate === '2026-10-26'), documentFixture.weeks[0]);
});

test('board: keyboard selection, a project job and copying the week forward', async () => {
  const { view, requests, cell, monday, next } = await boardSetup();
  fireEvent.keyDown(cell(monday, 3), { key: 'Enter' });
  fireEvent.keyDown(cell(monday, 4), { key: ' ' });
  fireEvent.change(view.getByPlaceholderText(/Sök projekt/), { target: { value: 'P1001 Ica Maxi ventilation' } });
  fireEvent.click(view.getByRole('button', { name: 'Lägg till jobbet och sätt det på valda dagar' }));
  assert.ok(view.getByRole('button', { name: 'Sätt P1001 Ica Maxi ventilation på valda dagar' }));
  fireEvent.click(view.getByRole('button', { name: 'Kopiera V' + (await import('date-fns')).getISOWeek(new Date(`${monday}T12:00:00`)) + ' hit' }));
  const saved = await savedDocument(view, requests);
  assert.deepEqual(saved.jobs.at(-1), { name: 'P1001 Ica Maxi ventilation', details: 'Kund: Ica', deadline: '' });
  const copied = saved.weeks.find(week => week.startDate === next);
  assert.deepEqual(copied.people[0].assignments, [[], [], [], ['P1001 Ica Maxi ventilation'], ['P1001 Ica Maxi ventilation']]);
  assert.equal(copied.people[0].userId, '00000000-0000-4000-8000-000000000001');
});

test('board: copying over a week with content requires confirmation', async () => {
  const { monday, next } = await (async () => {
    const { stockholmDate } = await vite.ssrLoadModule('/src/utils/planningOverview.ts');
    const { format, startOfISOWeek, parseISO, addDays } = await import('date-fns');
    const m = format(startOfISOWeek(parseISO(stockholmDate())), 'yyyy-MM-dd');
    return { monday: m, next: format(addDays(parseISO(m), 7), 'yyyy-MM-dd') };
  })();
  const existing = { startDate: next, note: '', people: [{ name: 'Kontoperson', userId: '00000000-0000-4000-8000-000000000001', days: ['Behåll', '', '', '', ''] }] };
  const { view, requests } = await boardSetup([existing]);
  window.confirm = () => false;
  try {
    fireEvent.click(view.getAllByRole('button', { name: /^Kopiera V\d+ hit$/ })[1]);
  } finally { window.confirm = () => true; }
  const saved = await savedDocument(view, requests);
  assert.equal(saved.weeks.find(week => week.startDate === next).people[0].days[0], 'Behåll');
  assert.ok(saved.weeks.some(week => week.startDate === monday));
});

test('board: adding staff from accounts and marking a day Ledig', async () => {
  const { view, requests, grid, monday } = await boardSetup();
  fireEvent.click(view.getByRole('button', { name: 'Lägg till namnet i tavlan' }));
  fireEvent.change(view.getByLabelText('Annan person (t.ex. inhyrd)'), { target: { value: 'Inhyrd Isolerare' } });
  fireEvent.click(view.getByRole('button', { name: 'Lägg till namnet i tavlan' }));
  fireEvent.click(view.getByRole('button', { name: 'Markera Inhyrd Isolerare båda veckorna' }));
  assert.ok(view.getByText('10 dagar valda'));
  fireEvent.keyDown(grid.querySelector(`[data-cell="${monday}|0|n:inhyrd isolerare"]`), { key: 'Escape' });
  fireEvent.keyDown(grid.querySelector(`[data-cell="${monday}|1|n:inhyrd isolerare"]`), { key: 'Enter' });
  fireEvent.click(view.getByRole('button', { name: 'Markera valda dagar som Ledig (tar bort jobben)' }));
  const saved = await savedDocument(view, requests);
  const week = saved.weeks.find(item => item.startDate === monday);
  assert.deepEqual(week.people.map(person => person.name), ['Kontoperson', 'Inhyrd Isolerare']);
  assert.deepEqual(week.people[1].days, ['', 'Ledig', '', '', '']);
});

test('board: click-only activation (assistive tech) selects a cell; removing a person clears the selection', async () => {
  const { view, cell, monday } = await boardSetup();
  fireEvent.click(cell(monday, 1), { detail: 0 });
  assert.ok(view.getByText('1 dag vald'));
  fireEvent.click(view.getByRole('button', { name: /^Ta bort Kontoperson från V\d+–V\d+$/ }));
  assert.ok(view.getByText('Inga dagar valda'));
});

test('board: Ångra is disabled after an edit in text mode so it cannot discard that edit', async () => {
  const { view, cell, monday } = await boardSetup();
  fireEvent.keyDown(cell(monday, 0), { key: 'Enter' });
  fireEvent.click(view.getByRole('button', { name: 'Sätt Jobb B på valda dagar' }));
  const undo = view.getByRole('button', { name: 'Ångra senaste ändringen i tavlan' });
  assert.equal(undo.disabled, false);
  fireEvent.change(view.getByLabelText('Behöver lösas'), { target: { value: 'Ny fråga' } });
  assert.equal(undo.disabled, true);
});

test('admin editing puts the two-week board before personal planning and section shortcuts', async () => {
  const {view} = setup();
  fireEvent.click(await view.findByRole('button', {name:'Redigera planering'}));
  const board = view.container.querySelector('#planning-board');
  const mine = view.container.querySelector('#planning-mine');
  const navigation = view.getByRole('navigation', {name:'Planeringens avsnitt'});
  assert.ok(board && mine);
  assert.ok(board.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(board.compareDocumentPosition(navigation) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(view.getByRole('button', {name:'Spara planering'}));
});
