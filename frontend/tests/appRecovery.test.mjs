import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createServer } from 'vite';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

let dom, vite, appRoutes, render, cleanup;
const routers = [];
before(async () => {
  dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  ({ render, cleanup } = await import('@testing-library/react'));
  vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ appRoutes } = await vite.ssrLoadModule('/src/appRoutes.tsx'));
});
afterEach(() => { cleanup(); routers.splice(0).forEach((router) => router.dispose()); });
after(async () => { await vite.close(); dom.window.close(); });

for (const message of [
  'Failed to fetch dynamically imported module: https://tid.anderssonsisolering.se/assets/Projects-yjMYxbnR.js',
  'error loading dynamically imported module',
  'Importing a module script failed.',
  'Unexpected render failure',
]) {
  test(`route recovery handles ${message}`, async () => {
    const Page = React.lazy(() => Promise.reject(new TypeError(message)));
    const router = createMemoryRouter(appRoutes(React.createElement(React.Suspense, { fallback: 'Laddar' }, React.createElement(Page))), { initialEntries: ['/projects?customer=123'] });
    routers.push(router);
    localStorageSentinel();
    const view = render(React.createElement(RouterProvider, { router }));
    assert.ok(await view.findByRole('heading', { name: 'Sidan kunde inte visas' }));
    assert.ok(view.getByRole('button', { name: 'Ladda om sidan' }));
    assert.equal(view.queryByText('Unexpected Application Error!'), null);
    assert.equal(view.container.textContent.includes(message), false);
    assert.equal(router.state.location.pathname, '/projects');
    assert.equal(router.state.location.search, '?customer=123');
    assert.equal(window.localStorage.getItem('pending-offline-test'), 'preserve-me');
    assert.match(view.getByRole('alert').textContent, message === 'Unexpected render failure' ? /Ett oväntat fel/ : /En del av appen kunde inte hämtas/);
  });
}

function localStorageSentinel() {
  window.localStorage.setItem('pending-offline-test', 'preserve-me');
}

test('opening another page starts at the top while filters, anchors and browser history keep their scroll position', async t => {
  const { act } = await import('@testing-library/react');
  const router = createMemoryRouter(appRoutes(React.createElement('main')), { initialEntries: ['/reports'] });
  routers.push(router);
  const scrolled = [];
  t.mock.method(window, 'scrollTo', (...args) => scrolled.push(args));
  const previous = window.scrollY;
  window.scrollY = 750;
  t.after(() => { window.scrollY = previous; });
  render(React.createElement(RouterProvider, { router }));
  const go = async (target, options) => act(async () => { await router.navigate(target, options); });
  await go('/reports?userId=1', { replace: true });
  assert.equal(scrolled.length, 0);
  await go('/week');
  assert.deepEqual(scrolled, [[0, 0]]);
  await go('/week?date=2026-10-05');
  await go(-1);
  await go(-1);
  await go('/reports?userId=2');
  await go('/team-week#row');
  assert.equal(scrolled.length, 1);
  await go('/approval?date=2026-10-05&userId=2', { replace: true });
  assert.equal(scrolled.length, 2);
});

test('production router uses the tested root routes', async () => {
  const main = await readFile(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.match(main, /createBrowserRouter\(appRoutes\(<App \/>\)\)/);
});
