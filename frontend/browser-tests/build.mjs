import { build } from 'vite';
import { fileURLToPath } from 'node:url';

export default async function buildBrowserFixture() {
  // Never run these synthetic writes against a configured production API.
  process.env.VITE_API_URL = '/api';
  const root = fileURLToPath(new URL('../', import.meta.url));
  await build({ root, build: { outDir: '.browser-test-dist', emptyOutDir: true } });
}
