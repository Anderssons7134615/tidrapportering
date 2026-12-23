import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(fileURLToPath(new URL('../.browser-test-dist/', import.meta.url)));
const user = { id: 'fixture-user', companyId: 'fixture-company', name: 'Testmontör', companyName: 'Testbolag', role: 'EMPLOYEE', active: true };
const projects = [
  { id: 'fixture-project-a', code: '001', name: 'Testmontage A', active: true },
  { id: 'fixture-project-b', code: '002', name: 'Testmontage B', active: true },
];
const activity = { id: 'fixture-activity', name: 'Testmontage', category: 'WORK', active: true, billableDefault: true };
const date = '2026-10-05';
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

// Local, disposable API fixture. It models stable receipts and a single
// dropped response; database idempotency is covered by the Postgres suite.
async function fixture({ dropFirstReceipt = false } = {}) {
  const rows = new Map(), attempts = [];
  let dropReceipts = dropFirstReceipt;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (body, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (url.pathname.startsWith('/api/')) {
        if (url.pathname === '/api/auth/me') return json(user);
        if (url.pathname === '/api/projects/options') return json(projects);
        if (url.pathname === '/api/activities') return json([activity]);
        if (url.pathname === '/api/time-entries' && req.method === 'GET') return json([...rows.values()]);
        if (url.pathname.startsWith('/api/time-entries/week/') && req.method === 'GET') return json({ entries: [...rows.values()], weekLock: null, totalHours: [...rows.values()].reduce((sum, row) => sum + row.hours, 0) });
        if (url.pathname === '/api/time-entries/operations' && req.method === 'POST') {
          let text = '';
          for await (const chunk of req) text += chunk;
          const request = JSON.parse(text);
          attempts.push(request);
          if (request.operation !== 'CREATE' || request.payload.userId !== user.id ||
              request.payload.projectId !== projects[0].id || request.payload.date !== date ||
              request.payload.hours !== 8 || request.payload.activityId !== activity.id) {
            return json({ error: 'Unexpected synthetic write' }, 400);
          }
          const existing = rows.get(request.requestKey);
          const row = existing || { ...request.payload, id: 'fixture-row-' + (rows.size + 1), status: 'DRAFT', revision: 1, project: projects[0], activity };
          if (!existing) rows.set(request.requestKey, row);
          if (dropReceipts) return res.destroy();
          return json({ requestKey: request.requestKey, operation: 'CREATE', outcome: existing ? 'REPLAYED' : 'CREATED', resultIds: [row.id], resource: row });
        }
        return json({ error: 'Unknown fixture endpoint' }, 404);
      }
      const path = resolve(dist, '.' + decodeURIComponent(url.pathname));
      if (path !== dist && !path.startsWith(dist + sep)) return res.writeHead(403).end();
      const file = extname(path) ? path : resolve(dist, 'index.html');
      res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(await readFile(file));
    } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise((ok, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ok); });
  return { origin: 'http://127.0.0.1:' + server.address().port, rows, attempts, allowReceipts: () => { dropReceipts = false; }, close: () => new Promise(ok => { server.closeAllConnections(); server.close(ok); }) };
}

const queued = page => page.evaluate(() => JSON.parse(localStorage.getItem('tidapp-offline') || '{}').state?.pendingEntries || []);
const waitForQueue = (page, count) => expect.poll(async () => (await queued(page)).length, { timeout: 15_000 }).toBe(count);
async function prepare(page, origin) {
  await page.addInitScript(actor => {
    if (!localStorage.getItem('tidapp-auth')) localStorage.setItem('tidapp-auth', JSON.stringify({ state: { token: 'fixture-only', user: actor }, version: 0 }));
  }, user);
  await page.goto(origin + '/time-entry?date=' + date);
  await page.getByRole('heading', { name: 'Rapportera tid' }).waitFor();
  await page.getByRole('combobox', { name: 'Projekt' }).fill(projects[0].name);
  await page.getByRole('option', { name: /001.*Testmontage A/ }).click();
  await page.getByRole('button', { name: activity.name, exact: true }).click();
  await page.getByRole('textbox', { name: 'Antal timmar' }).fill('8');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  // The initial worker takeover can show the existing update notice over the save button.
  const dismiss = page.getByRole('button', { name: 'Stäng uppdateringsmeddelande' });
  await dismiss.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => {});
  if (await dismiss.isVisible()) await dismiss.click();
  await expect(page.getByRole('button', { name: 'Spara tidrad' })).toBeEnabled();
}

test('phone browser saves offline, reopens from service worker, syncs one row', async ({ page, context }) => {
  const api = await fixture();
  try {
    await prepare(page, api.origin);
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await expect(page.getByRole('status', { name: 'Offline' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Spara tidrad' }).click({ timeout: 8_000 });
    await waitForQueue(page, 1);
    const [row] = await queued(page);
    expect(api.rows.size).toBe(0);
    await page.goto(api.origin + '/time-entry?pending=' + row.localId);
    await expect(page.getByRole('textbox', { name: 'Antal timmar' })).toHaveValue('8');
    expect((await queued(page))[0].localId).toBe(row.localId);
    expect(api.rows.size).toBe(0);
    await context.setOffline(false);
    await waitForQueue(page, 0);
    expect(api.rows.size).toBe(1);
    expect(api.rows.get(row.localId)).toMatchObject({ userId: user.id, projectId: projects[0].id, date, hours: 8 });
    expect(api.attempts.every(request => request.requestKey === row.localId)).toBe(true);
  } finally { await context.setOffline(false).catch(() => {}); await api.close(); }
});

test('lost server receipt survives reopen and replays the original request', async ({ page, context }) => {
  const api = await fixture({ dropFirstReceipt: true });
  try {
    await prepare(page, api.origin);
    await page.getByRole('button', { name: 'Spara tidrad' }).click({ timeout: 8_000 });
    await expect.poll(() => api.rows.size).toBe(1);
    const [first] = api.attempts;
    await expect.poll(async () => (await queued(page))[0]?.syncErrorCode, { timeout: 10_000 }).toBe('SYNC_CONFIRMATION_MISSING');
    await context.setOffline(true);
    await page.goto(api.origin + '/time-entry?pending=' + first.requestKey);
    await expect(page.getByRole('textbox', { name: 'Antal timmar' })).toHaveValue('8');
    expect((await queued(page))[0].localId).toBe(first.requestKey);
    const originalId = api.rows.get(first.requestKey).id;
    api.allowReceipts();
    await context.setOffline(false);
    await waitForQueue(page, 0);
    expect(api.rows.size).toBe(1);
    expect(api.rows.get(first.requestKey)).toMatchObject({ id: originalId, userId: user.id, projectId: projects[0].id, date, hours: 8 });
    expect(api.attempts.length).toBeGreaterThanOrEqual(2);
    expect(api.attempts.every(request => JSON.stringify(request) === JSON.stringify(first))).toBe(true);
  } finally { await context.setOffline(false).catch(() => {}); await api.close(); }
});
