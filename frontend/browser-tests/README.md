# Offline browser regression tests

Run from `frontend` after `npm ci`: `npx playwright install --only-shell chromium`, then `npm run test:browser`. The Playwright setup builds a separate production-like bundle with the API URL forced to `/api`. The test serves it from a disposable loopback HTTP server with invented employee, company and project IDs; no production API or credentials are used.

The tests exercise the mobile interface with a real Chromium service worker. They verify that an offline report is saved immediately, survives reopening, and syncs once; and that a saved report whose server receipt is lost replays the original request key and result. The server fixture models idempotent writes; this does not replace the separately available backend Postgres tests or a physical iPhone test. The GitHub quality workflow runs these tests for the frontend before release.
