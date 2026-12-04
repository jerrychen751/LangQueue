// Loads the built extension into Chromium and runs the mock chat scenarios through the real content script, service worker and popup.
// Run with `npm run e2e` after `npm run build`. Chrome itself no longer loads unpacked extensions from the command line, so this needs Playwright's Chromium: `npx playwright-core install chromium`.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { MOCK_URLS, mockChatPage } from '../tests/mock-chat/page.mjs';
import { SITES, scenarios } from '../tests/mock-chat/scenarios.mjs';

const dist = resolve('dist');
let context;
let profile;
let extensionId;

before(async () => {
  assert.ok(existsSync(join(dist, 'manifest.json')), 'dist/ is missing. Run `npm run build` first.');
  profile = await mkdtemp(join(tmpdir(), 'langqueue-e2e-'));
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: process.env.LANGQUEUE_CHROMIUM ? undefined : 'chromium',
      executablePath: process.env.LANGQUEUE_CHROMIUM || undefined,
      headless: process.env.LANGQUEUE_E2E_HEADED !== '1',
      viewport: { width: 1200, height: 800 },
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
  } catch (cause) {
    throw new Error(`Couldn't start Chromium with the extension. Install it with \`npx playwright-core install chromium\`, or point LANGQUEUE_CHROMIUM at a Chromium binary.\n${cause.message}`);
  }
  // Every chat address answers with that site's mock page, so nothing reaches the real sites
  await context.route(url => url.protocol === 'https:', route => {
    const site = SITES.find(name => new URL(MOCK_URLS[name]).hostname === new URL(route.request().url()).hostname);
    return site && route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: mockChatPage(site) })
      : route.abort();
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  extensionId = new URL(worker.url()).hostname;
});

after(async () => {
  await context?.close();
  if (profile) {
    await rm(profile, { recursive: true, force: true });
  }
});

describe('built extension', () => {
  test('the service worker starts and the popup opens', async () => {
    const popup = await context.newPage();
    try {
      const errors = [];
      popup.on('pageerror', error => errors.push(error.message));
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      await popup.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0, null, { timeout: 10000 });
      assert.deepEqual(errors, []);
    } finally {
      await popup.close();
    }
  });

  for (const site of SITES) {
    for (const scenario of scenarios.filter(entry => !entry.needsPageController && (!entry.sites || entry.sites.includes(site)))) {
      test(`${site}: ${scenario.name}`, { timeout: 60000 }, async () => {
        const page = await context.newPage();
        try {
          await page.goto(MOCK_URLS[site]);
          await page.bringToFront();
          // The content script loads after the page settles, and its first job is to find the composer
          await page.waitForTimeout(500);
          await scenario.run(page, site);
        } finally {
          await page.close();
        }
      });
    }
  }
});
