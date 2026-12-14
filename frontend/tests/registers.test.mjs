import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';

let dom, vite, App, auth, offline, render, cleanup, fireEvent, waitFor, within, act;
let QueryClient, QueryClientProvider, MemoryRouter;
const clients = [];
const originalFetch = globalThis.fetch;

before(async () => {
  dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle, FormData: dom.window.FormData, localStorage: dom.window.localStorage });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  ({ render, cleanup, fireEvent, waitFor, within, act } = await import('@testing-library/react'));
  (await import('@testing-library/react')).configure({ asyncUtilTimeout: 10_000 });
  ({ QueryClient, QueryClientProvider } = await import('@tanstack/react-query'));
  ({ MemoryRouter } = await import('react-router-dom'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ default: App } = await vite.ssrLoadModule('/src/App.tsx'));
  auth = await vite.ssrLoadModule('/src/stores/authStore.ts');
  offline = await vite.ssrLoadModule('/src/stores/offlineStore.ts');
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach(client => client.clear());
  globalThis.fetch = originalFetch;
});
after(async () => { await vite.close(); dom.window.close(); });

const registers = [
  { path: '/customers', noun: 'kund', extra: { phone: '0123', contactPerson: 'Kim', defaultRate: 999, _count: { projects: 3 } } },
  { path: '/users', noun: 'användare', extra: { email: 'qa@example.test', role: 'EMPLOYEE', allowIncompleteWeekApproval: true, hourlyCost: 999 } },
  { path: '/activities', noun: 'aktivitet', extra: { category: 'WORK', code: 'MONT', sortOrder: 2, billableDefault: false, rateOverride: 999 } },
];

function setup({ path, extra }, { role = 'ADMIN', handle } = {}) {
  const user = { id: 'manager', role, name: 'Testperson', companyId: 'company', companyName: 'Testbolag' };
  const rows = ['Alfa', 'Beta', 'Gamla'].map((name, i) => ({ id: 'item-' + i, name, active: i !== 2, ...extra }));
  const requests = [];
  auth.useAuthStore.setState({ token: 'local-only', user });
  offline.useOfflineStore.setState({ isOnline: false, pendingEntries: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { retry: false, gcTime: 0 } } });
  client.setQueryData(['auth', 'me'], user);
  clients.push(client);
  globalThis.fetch = async (url, options = {}) => {
    const endpoint = new URL(url, 'http://localhost').pathname;
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ endpoint, method, body });
    if (endpoint === '/api/project-workspace') return Response.json({ items: [] });
    if (endpoint === '/api' + path && method === 'GET') return Response.json(rows);
    if (handle) return handle(method, body, rows);
    if (endpoint === '/api' + path + '/item-1' && method === 'PUT') return Response.json(Object.assign(rows[1], body));
    throw new Error('Unexpected request ' + endpoint);
  };
  const view = render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(App))));
  return { view, client, requests, writes: () => requests.filter(r => r.method !== 'GET') };
}

for (const register of registers) {
  const { noun, path } = register;
  test(path + ' discards canceled drafts and only updates the field changed on the intended row', async () => {
    const { view, writes } = setup(register);
    const first = await view.findByRole('button', { name: 'Redigera ' + noun + ' Alfa' });
    first.focus();
    fireEvent.click(first);
    const draft = within(view.getByRole('dialog'));
    fireEvent.change(draft.getByLabelText('Namn *'), { target: { value: 'Avbrutet' } });
    fireEvent.click(draft.getByRole('button', { name: 'Avbryt' }));
    assert.equal(document.activeElement === first, true);
    assert.deepEqual(writes(), []);
    const search = view.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'beta' } });
    const edit = view.getByRole('button', { name: 'Redigera ' + noun + ' Beta' });
    edit.focus();
    fireEvent.click(edit);
    const form = within(view.getByRole('dialog'));
    assert.equal(form.getByLabelText('Namn *').value, 'Beta');
    fireEvent.change(form.getByLabelText('Namn *'), { target: { value: 'Beta ny' } });
    fireEvent.click(form.getByRole('button', { name: 'Spara' }));
    await view.findByRole('button', { name: 'Redigera ' + noun + ' Beta ny' });
    assert.equal(document.activeElement === edit, true);
    assert.equal(search.value, 'beta');
    assert.deepEqual(writes(), [{ endpoint: '/api' + path + '/item-1', method: 'PUT', body: { name: 'Beta ny' } }]);
    fireEvent.click(edit);
    fireEvent.click(view.getByRole('button', { name: 'Spara' }));
    await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
    assert.equal(writes().length, 1);
  });

  test(path + ' filters inactive items, shows the empty state and resets the search', async () => {
    const { view, writes } = setup(register);
    fireEvent.click(await view.findByRole('button', { name: 'Inaktiva' }));
    assert.ok(view.getByRole('button', { name: 'Redigera ' + noun + ' Gamla' }));
    assert.equal(view.queryByRole('button', { name: /Redigera .* Alfa/ }), null);
    fireEvent.change(view.getByRole('searchbox'), { target: { value: 'xyz' } });
    fireEvent.click(view.getByRole('button', { name: 'Rensa urval' }));
    assert.equal(view.getByRole('searchbox').value, '');
    assert.ok(view.getByRole('button', { name: 'Redigera ' + noun + ' Alfa' }));
    assert.deepEqual(writes(), []);
  });

  test(path + ' keeps keyboard focus on a nearby edit button when a row action disappears', async () => {
    const { view } = setup(register, { handle: (_method, _body, rows) => {
      if (path === '/activities') rows.splice(1, 1);
      else rows[1].active = false;
      return Response.json({});
    } });
    const action = path === '/activities' ? 'Ta bort' : 'Inaktivera';
    const trigger = await view.findByRole('button', { name: action + ' ' + noun + ' Beta' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: action }));
    await waitFor(() => assert.equal(trigger.isConnected, false));
    const next = path === '/activities' ? 'Gamla' : path === '/users' ? 'Beta' : 'Alfa';
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Redigera ' + noun + ' ' + next);
  });

  test(path + ' opens a clean create form after editing and keeps existing defaults', async () => {
    const { view, writes } = setup(register, { handle: () => Response.json({ name: 'Ny post' }, { status: 201 }) });
    fireEvent.click(await view.findByRole('button', { name: 'Redigera ' + noun + ' Beta' }));
    fireEvent.click(view.getByRole('button', { name: 'Avbryt' }));
    fireEvent.click(view.getByRole('button', { name: 'Ny ' + noun }));
    const dialog = within(view.getByRole('dialog'));
    assert.equal(dialog.getByLabelText('Namn *').value, '');
    fireEvent.change(dialog.getByLabelText('Namn *'), { target: { value: 'Ny post' } });
    if (path === '/users') {
      assert.equal(dialog.queryAllByRole('checkbox').length, 0);
      fireEvent.change(dialog.getByLabelText('E-post *'), { target: { value: 'new@example.test' } });
      fireEvent.change(dialog.getByLabelText('Lösenord *'), { target: { value: 'synthetic-only' } });
    }
    if (path === '/activities') fireEvent.change(dialog.getByLabelText('Kod *'), { target: { value: 'TST' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Skapa' }));
    await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
    assert.equal(writes().length, 1);
    const [{ method, endpoint, body }] = writes();
    assert.equal(method, 'POST');
    assert.equal(endpoint, '/api' + path);
    if (path === '/activities') assert.deepEqual(body, { name: 'Ny post', code: 'TST', category: 'WORK', sortOrder: 0, billableDefault: true });
    if (path === '/users') assert.deepEqual(body, { name: 'Ny post', email: 'new@example.test', password: 'synthetic-only', role: 'EMPLOYEE' });
    if (path === '/customers') {
      assert.equal(body.phone, null);
      assert.equal(body.name, 'Ny post');
      assert.equal(Object.hasOwn(body, 'defaultRate'), false);
    }
  });
}

test('focus returns to the search when the only matching item is renamed', async () => {
  const { view } = setup(registers[0]);
  const search = await view.findByRole('searchbox');
  fireEvent.change(search, { target: { value: 'beta' } });
  fireEvent.click(view.getByRole('button', { name: 'Redigera kund Beta' }));
  fireEvent.change(view.getByLabelText('Namn *'), { target: { value: 'Gamma' } });
  fireEvent.click(view.getByRole('button', { name: 'Spara' }));
  await view.findByText('Inga träffar');
  assert.equal(document.activeElement === search, true);
  assert.equal(search.value, 'beta');
});

test('supervisor can follow the customer link or explicitly clear a single contact field', async () => {
  const { view, writes } = setup(registers[0], { role: 'SUPERVISOR' });
  const link = await view.findByRole('link', { name: /Beta/ });
  assert.equal(link.getAttribute('href'), '/projects?customerId=item-1');
  assert.equal(view.queryByRole('button', { name: 'Redigera kund Gamla' }), null);
  fireEvent.click(view.getByRole('button', { name: 'Redigera kund Beta' }));
  fireEvent.change(view.getByLabelText('Telefon'), { target: { value: '' } });
  fireEvent.click(view.getByRole('button', { name: 'Spara' }));
  await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
  assert.deepEqual(writes(), [{ endpoint: '/api/customers/item-1', method: 'PUT', body: { phone: null } }]);
});

test('a failed activity update keeps the draft, blocks duplicate submits and handles retry', async () => {
  let release;
  const { view, writes } = setup(registers[2], { handle: () => new Promise(resolve => { release = resolve; }) });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera aktivitet Beta' }));
  const dialog = view.getByRole('dialog');
  const code = within(dialog).getByLabelText('Kod *');
  fireEvent.change(code, { target: { value: 'NY' } });
  const form = code.closest('form');
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  await waitFor(() => assert.equal(typeof release, 'function'));
  assert.equal(writes().length, 1);
  fireEvent(dialog, new window.Event('cancel', { cancelable: true }));
  assert.equal(dialog.open, true);
  await act(async () => release(Response.json({ error: 'Aktivitetskoden finns redan' }, { status: 400 })));
  await within(dialog).findByRole('alert');
  assert.equal(code.value, 'NY');
  fireEvent.change(code, { target: { value: 'ANNAN' } });
  fireEvent.submit(form);
  await waitFor(() => assert.equal(writes().length, 2));
  await act(async () => release(Response.json({})));
  await waitFor(() => assert.equal(view.queryAllByRole('dialog').length, 0));
  assert.deepEqual(writes()[1].body, { code: 'ANNAN' });
});

test('activity removal explains both outcomes and requires explicit confirmation', async () => {
  const { view, writes } = setup(registers[2], { handle: () => Response.json({}) });
  const remove = await view.findByRole('button', { name: 'Ta bort aktivitet Beta' });
  fireEvent.click(remove);
  const dialog = within(view.getByRole('dialog'));
  assert.ok(dialog.getByText(/permanent/));
  fireEvent.click(dialog.getByRole('button', { name: 'Avbryt' }));
  assert.deepEqual(writes(), []);
  fireEvent.click(remove);
  fireEvent.click(view.getByRole('button', { name: 'Ta bort', exact: true }));
  await waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].method, 'DELETE');
  assert.equal(writes()[0].endpoint, '/api/activities/item-1');
});

test('network loss keeps a draft editable without a deferred write on reconnect', async () => {
  const { onlineManager } = await import('@tanstack/react-query');
  const { view, writes } = setup(registers[0], { handle: () => { throw new TypeError('Failed to fetch'); } });
  fireEvent.click(await view.findByRole('button', { name: 'Redigera kund Beta' }));
  const dialog = within(view.getByRole('dialog'));
  try {
    onlineManager.setOnline(false);
    fireEvent.change(dialog.getByLabelText('Telefon'), { target: { value: '4567' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Spara' }));
    await dialog.findByText(/Kontrollera anslutningen/);
    assert.equal(dialog.getByLabelText('Telefon').value, '4567');
    fireEvent.click(dialog.getByRole('button', { name: 'Avbryt' }));
    assert.equal(view.queryAllByRole('dialog').length, 0);
  } finally {
    await act(async () => onlineManager.setOnline(true));
  }
  assert.equal(writes().length, 1);
});

test('a failed background refresh preserves the draft on network loss and hides the register on access denial', async () => {
  const { view, client, writes } = setup(registers[0]);
  fireEvent.click(await view.findByRole('button', { name: 'Redigera kund Beta' }));
  fireEvent.change(view.getByLabelText('Telefon'), { target: { value: '4567' } });
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await act(async () => { await client.invalidateQueries({ queryKey: ['customers'] }); });
  await waitFor(() => assert.equal(client.getQueryState(['customers']).status, 'error'));
  await view.findByText(/Visar senast hämtade uppgifter/);
  assert.equal(view.getByLabelText('Telefon').value, '4567');
  globalThis.fetch = async () => Response.json({ error: 'Nekad' }, { status: 403 });
  await act(async () => { await client.invalidateQueries({ queryKey: ['customers'] }); });
  await view.findByText('Kundregistret kunde inte hämtas');
  assert.equal(view.queryAllByRole('dialog').length, 0);
  assert.equal(view.queryAllByRole('searchbox').length, 0);
  assert.deepEqual(writes(), []);
});

test('supervisors cannot use the user or activity registers', async () => {
  for (const register of registers.slice(1)) {
    const { view, requests } = setup(register, { role: 'SUPERVISOR' });
    await view.findByRole('heading', { name: 'Projektarbetsyta' });
    assert.equal(requests.some(r => r.endpoint === '/api' + register.path), false);
    cleanup();
  }
});
