import { after, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { buildPageController } from '../scripts/build-site-probe.mjs';
import { MOCK_URLS, mockChatPage } from './mock-chat/page.mjs';
import { SITES, scenarios } from './mock-chat/scenarios.mjs';

// Each site's mock page is served at a real chat address, and the content script's controller runs in it as a page script
const controller = await buildPageController();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
after(() => browser.close());

// The scenarios wait on LangQueue's own timers, so they run side by side to keep `npm test` quick
describe('mock chat', { concurrency: 8 }, () => {
for (const site of SITES) {
  for (const scenario of scenarios.filter(entry => !entry.sites || entry.sites.includes(site))) {
    test(`${site}: ${scenario.name}`, { timeout: 60000 }, async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      try {
        await page.route('**/*', route => route.request().isNavigationRequest()
          ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: mockChatPage(site) })
          : route.abort());
        await page.goto(MOCK_URLS[site]);
        await page.evaluate(controller);
        await scenario.run(page, site);
      } finally {
        await page.close();
      }
    });
  }
}
});
