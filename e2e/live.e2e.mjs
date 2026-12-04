// Runs the built extension against the live ChatGPT, Claude and Gemini sites with short throwaway prompts, in the dedicated test profile that `npm run live:login` signs in.
// Run with `npm run e2e:live` after `npm run build`. A signed-out site fails with SIGNED_OUT and a site that shows a bot check is skipped with BOT_CHECK; neither is worked around.
// The browser window has to be visible, because the sites treat a headless browser as a bot.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { clickSendNow, readPanel } from '../tests/mock-chat/scenarios.mjs';
import { PROFILE, SITES, findWall } from './live-sites.mjs';

const dist = resolve('dist');
let context;
let worker;

before(async () => {
  assert.ok(existsSync(join(dist, 'manifest.json')), 'dist/ is missing. Run `npm run build` first.');
  assert.ok(existsSync(PROFILE), `SIGNED_OUT: the test profile does not exist. Run \`npm run live:login\` first. (${PROFILE})`);
  context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium',
    headless: false,
    viewport: { width: 1200, height: 850 },
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
});

after(() => context?.close());

for (const site of SITES) {
  describe(site.name, () => {
    let page;
    let wall;

    async function until(check, message, timeoutMs) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const value = await check();
        if (value) {
          return value;
        }
        await page.waitForTimeout(250);
      }
      // What LangQueue's panel and the chat box hold at that moment usually names the cause
      const panel = await readPanel(page).catch(() => null);
      const draft = await page.evaluate(selector => document.querySelector(selector)?.innerText ?? null, site.composer).catch(() => null);
      assert.fail(`${site.name}: ${message} (waited ${timeoutMs} ms). Panel: ${JSON.stringify(panel && { state: panel.state, message: panel.message, rows: panel.rows.map(row => row.text) })}. Chat box: ${JSON.stringify(draft)}`);
    }
    const responding = () => page.evaluate(site.responding);
    const settled = () => until(async () => !(await responding()), 'the response never finished', 180000);
    // True once the text is in the chat itself, which leaves out a copy still sitting in the chat box
    const inChat = text => page.evaluate(([text, selector]) => {
      const draft = document.querySelector(selector)?.innerText.includes(text) ? 1 : 0;
      return document.body.innerText.split(text).length - 1 > draft;
    }, [text, site.composer]);
    async function send(text) {
      await page.locator(site.composer).first().click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    }
    async function queue(text) {
      await send(text);
      await until(async () => (await readPanel(page)).rows.some(row => row.text === text), `${JSON.stringify(text)} never showed in the queue`, 8000);
    }
    /** Starts a response long enough to queue prompts behind */
    async function startLongResponse(prompt) {
      await send(prompt);
      // A new chat gets its own address a moment after its first prompt, and LangQueue queues only into a chat that has one
      await until(() => page.evaluate(pattern => new RegExp(pattern).test(location.pathname), site.chat.source), 'the chat never got its own address', 45000);
      await until(responding, 'no response was running when the test tried to queue', 20000);
    }
    // A bot check is the site refusing an automated browser, so its tests are skipped and named, never worked around; a signed-out site fails
    function requireSite(t) {
      if (wall === 'BOT_CHECK') {
        t.skip(`BOT_CHECK: ${site.name} showed a bot check, so it was not tested`);
        return false;
      }
      assert.equal(wall, null, `${wall}: ${site.name} is not signed in. Run \`npm run live:login\`.`);
      return true;
    }

    before(async () => {
      page = await context.newPage();
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      wall = await findWall(page, site);
    });
    after(() => page?.close());

    test('Enter during a response queues the prompt, and it sends when the response ends', { timeout: 300000 }, async (t) => {
      if (!requireSite(t)) {
        return;
      }
      await startLongResponse('LangQueue test: write the numbers 1 to 500, one per line, no other text');
      await queue('LangQueue test A: reply with the letter A only');
      assert.equal(await inChat('LangQueue test A'), false);
      await until(() => inChat('LangQueue test A'), 'the queued prompt was never sent', 200000);
      await settled();
      await until(async () => !(await readPanel(page)).shown, 'the panel stayed open after the queue emptied', 15000);
    });

    test('Send now sends the chosen prompt during the response, and the rest follow', { timeout: 300000 }, async (t) => {
      if (!requireSite(t)) {
        return;
      }
      await startLongResponse('LangQueue test: write the numbers 1 to 500 again, one per line, no other text');
      await queue('LangQueue test B: reply with the letter B only');
      await queue('LangQueue test C: reply with the letter C only');
      await clickSendNow(page, 'LangQueue test C: reply with the letter C only');
      await until(() => inChat('LangQueue test C'), 'Send now never sent the prompt', 25000);
      assert.equal(await inChat('LangQueue test B'), false, 'the prompt that was not chosen went first');
      await until(() => inChat('LangQueue test B'), 'the remaining prompt was never sent', 200000);
      await settled();
    });

    test('a chain sends each step after the previous response ends', { timeout: 300000 }, async (t) => {
      if (!requireSite(t)) {
        return;
      }
      // The popup starts a chain by messaging the tab, so the service worker sends the same message
      const started = await worker.evaluate(async ([steps, tabs]) => {
        const [tab] = await chrome.tabs.query({ url: tabs });
        return chrome.tabs.sendMessage(tab.id, { type: 'RUN_CHAIN', payload: { steps, expectedHref: tab.url } });
      }, [[{ content: 'LangQueue test chain 1: reply with the digit 1 only' }, { content: 'LangQueue test chain 2: reply with the digit 2 only' }], site.tabs]);
      assert.equal(started?.result?.ok ?? started?.ok, true, `the chain did not start: ${JSON.stringify(started)}`);
      await until(() => inChat('LangQueue test chain 1'), 'the chain never sent its first step', 30000);
      assert.equal(await inChat('LangQueue test chain 2'), false);
      await until(() => inChat('LangQueue test chain 2'), 'the chain never sent its second step', 200000);
      await settled();
    });

    test('the jump shortcut scrolls to the previous prompt or response', { timeout: 60000 }, async (t) => {
      if (!requireSite(t)) {
        return;
      }
      const top = () => page.evaluate(() => Math.max(...Array.from(document.querySelectorAll('*'), node => node.scrollTop)));
      const modifier = await page.evaluate(() => /mac/i.test(navigator.platform)) ? 'Meta' : 'Control';
      await page.evaluate(() => document.activeElement?.blur());
      const start = await top();
      await page.keyboard.press(`${modifier}+ArrowUp`);
      await until(async () => (await top()) < start - 20, 'the jump shortcut did not scroll up', 8000);
    });

    // An upload needs a saved prompt with a file, which only the popup can create; the upload tests, the page captures and the manual check cover it
    test('uploads', t => t.skip('not covered by the live run yet'));
  });
}
