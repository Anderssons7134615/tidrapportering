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
async function fixture({ dropFirstReceipt = false, allowed = [{ projectId: projects[0].id, hours: 8 }] } = {}) {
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
              !allowed.some(row => row.projectId === request.payload.projectId && row.hours === request.payload.hours) || request.payload.date !== date ||
              request.payload.activityId !== activity.id) {
            return json({ error: 'Unexpected synthetic write' }, 400);
          }
          const existing = rows.get(request.requestKey);
          const row = existing || { ...request.payload, id: 'fixture-row-' + (rows.size + 1), status: 'DRAFT', revision: 1, project: projects.find(project => project.id === request.payload.projectId), activity };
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

const queued = page => page.evaluate(() => {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  return keys.filter(key => key.startsWith('tidapp-offline:v4:row:')).map(key => {
    const id = key.slice('tidapp-offline:v4:row:'.length);
    if (localStorage.getItem('tidapp-offline:v4:terminal:' + id)) return null;
    const row = JSON.parse(localStorage.getItem(key)).entry;
    return { ...row, ...(JSON.parse(localStorage.getItem('tidapp-offline:v4:meta:' + id)) || {}) };
  }).filter(Boolean);
});
const waitForQueue = (page, count) => expect.poll(async () => (await queued(page)).length, { timeout: 15_000 }).toBe(count);
async function prepare(page, origin, project = projects[0], hours = 8) {
  await page.addInitScript(actor => {
    if (!localStorage.getItem('tidapp-auth')) localStorage.setItem('tidapp-auth', JSON.stringify({ state: { token: 'fixture-only', user: actor }, version: 0 }));
  }, user);
  await page.goto(origin + '/time-entry?date=' + date);
  await page.getByRole('heading', { name: 'Rapportera tid' }).waitFor();
  await page.getByRole('combobox', { name: 'Projekt' }).fill(project.name);
  await page.getByRole('option', { name: new RegExp(project.code + '.*' + project.name) }).click();
  await page.getByRole('button', { name: activity.name, exact: true }).click();
  await page.getByRole('textbox', { name: 'Antal timmar' }).fill(String(hours));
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

for (const disableLocks of [false, true]) test('two already-open offline tabs preserve both distinct reports after closing and reopening (Web Locks ' + (disableLocks ? 'disabled' : 'available') + ')', async ({ page, context }) => {
  const allowed = [{ projectId: projects[0].id, hours: 1 }, { projectId: projects[1].id, hours: 2 }];
  const api = await fixture({ allowed });
  if (disableLocks) await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  const second = await context.newPage();
  try {
    // Both independent React/Zustand instances are already loaded before either saves.
    await prepare(page, api.origin, projects[0], 1);
    await prepare(second, api.origin, projects[1], 2);
    expect(await page.evaluate(() => typeof navigator.locks?.request === 'function')).toBe(!disableLocks);
    await context.setOffline(true);
    await Promise.all([page.waitForFunction(() => !navigator.onLine), second.waitForFunction(() => !navigator.onLine)]);
    await page.getByRole('button', { name: 'Spara tidrad' }).click();
    await waitForQueue(page, 1);
    const first = (await queued(page))[0];
    await second.getByRole('button', { name: 'Spara tidrad' }).click();
    await waitForQueue(second, 2);
    const rows = await queued(second);
    expect(rows.map(row => ({ projectId: row.write.payload.projectId, hours: row.write.payload.hours })).sort((a, b) => a.hours - b.hours)).toEqual(allowed);
    expect(new Set(rows.map(row => row.localId)).size).toBe(2);
    expect(rows.some(row => row.localId === first.localId)).toBe(true);
    expect(api.rows.size).toBe(0);
    await page.close(); await second.close();
    const reopened = await context.newPage();
    await reopened.goto(api.origin + '/time-entry?pending=' + first.localId);
    await expect(reopened.getByRole('textbox', { name: 'Antal timmar' })).toHaveValue('1');
    await waitForQueue(reopened, 2);
    await context.setOffline(false);
    await waitForQueue(reopened, 0);
    expect(api.rows.size).toBe(2);
    for (const row of rows) {
      expect(api.rows.get(row.localId)).toMatchObject({ userId: user.id, date, projectId: row.write.payload.projectId, hours: row.write.payload.hours });
      expect(api.attempts.filter(request => request.requestKey === row.localId).length).toBeGreaterThanOrEqual(1);
    }
    await reopened.close();
  } finally { await context.setOffline(false).catch(() => {}); await api.close(); }
});

test('legacy review remains readable on phone and tablet, archives only after confirmation', async ({ page }) => {
  const api = await fixture();
  try {
    await page.addInitScript(actor => {
      if (!localStorage.getItem('tidapp-auth')) localStorage.setItem('tidapp-auth', JSON.stringify({ state: { token: 'fixture-only', user: actor }, version: 0 }));
      if (!localStorage.getItem('tidapp-offline')) localStorage.setItem('tidapp-offline', JSON.stringify({ version: 1, state: { pendingEntries: [{ localId: 'legacy-fixture', ownerUserId: actor.id, ownerCompanyId: actor.companyId, userId: actor.id, projectId: 'fixture-project-a', activityId: 'fixture-activity', hours: 2, billable: true, date: '2026-10-05', createdAt: '2026-10-05T05:00:00Z' }] } }));
    }, user);
    await page.goto(api.origin + '/time-entry?date=' + date);
    await page.getByRole('heading', { name: 'Rapportera tid' }).waitFor();
    const dismiss = page.getByRole('button', { name: 'Stäng uppdateringsmeddelande' });
    await dismiss.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => {});
    if (await dismiss.isVisible()) await dismiss.click();
    await page.getByText('Visa underlag för manuell kontroll', { exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Referens till kontrollerat serverunderlag' });
    const checkbox = page.getByRole('checkbox', { name: /Jag har stängt alla äldre/ });
    const button = page.getByRole('button', { name: 'Dokumentera manuell avstämning' });
    await expect(button).toBeDisabled();
    for (const width of [393, 768, 1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
      expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await field.fill('Testunderlag: serverrad 2026-10-05');
    await expect(button).toBeDisabled();
    await checkbox.check();
    await expect(button).toBeEnabled();
    await button.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('tidapp-offline:v4:terminal:legacy-fixture'))).toBe('reconciled');
    expect(api.attempts).toHaveLength(0);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('tidapp-offline:v4:review:legacy-fixture:')).length)).toBe(1);
  } finally { await api.close(); }
});
