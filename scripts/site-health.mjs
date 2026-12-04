// Opens each live site and reports which of the page parts LangQueue depends on its adapter still finds. It types a draft to check the send button and never sends anything.
// `npm run health` uses a fresh signed-out browser profile, which reaches the ChatGPT and Gemini composers; Claude shows only its sign-in page there.
// `npm run health -- --profile <folder>` reuses a browser profile you signed in to yourself, which adds Claude and, with `--chat <url>` per site, the message anchors of an open chat.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { buildSiteProbe } from './build-site-probe.mjs';

const SITES = [
  { site: 'chatgpt', url: 'https://chatgpt.com/', adapter: 'src/content/adapters/chatgpt.ts' },
  { site: 'claude', url: 'https://claude.ai/new', adapter: 'src/content/adapters/claude.ts' },
  { site: 'gemini', url: 'https://gemini.google.com/app', adapter: 'src/content/adapters/gemini.ts' },
];
const PARTS = { composer: 'getInputElement', send: 'getSendButton', messages: 'getMessageElements' };

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const chats = args.flatMap((arg, index) => arg === '--chat' ? [args[index + 1]] : []);
const temporary = option('--profile') ? null : await mkdtemp(join(tmpdir(), 'langqueue-health-'));
const probe = await buildSiteProbe();
const context = await chromium.launchPersistentContext(option('--profile') ? resolve(option('--profile')) : temporary, {
  channel: 'chrome',
  headless: args.includes('--headless'),
  viewport: { width: 1200, height: 850 },
});
const results = [];
try {
  for (const { site, url, adapter } of SITES) {
    const chat = chats.find(candidate => new URL(candidate).hostname === new URL(url).hostname);
    const page = await context.newPage();
    const result = { site, url: chat || url, broken: [], skipped: [] };
    results.push(result);
    try {
      await page.goto(chat || url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(7000);
      const wall = await page.evaluate(() => ({
        challenge: Boolean(document.querySelector('#challenge-form, iframe[src*="challenges.cloudflare.com"], [name="cf-turnstile-response"]')) || /just a moment|verify you are human/i.test(document.title),
        signIn: /\/(login|signin)|accounts\.google\.com/.test(location.href),
      }));
      if (wall.challenge || wall.signIn) {
        // A bot check or a sign-in page says nothing about the adapter, and this script does not try to get past either
        result.skipped.push(wall.challenge ? 'the site showed a bot check' : 'the site asked to sign in');
        continue;
      }
      await page.evaluate(probe);
      const idle = await page.evaluate(() => LangQueueProbe.health());
      if (!idle.composer) {
        result.broken.push('composer');
      } else {
        await page.evaluate(() => LangQueueProbe.typeText('LangQueue health check, not sent'));
        await page.waitForTimeout(1500);
        const typed = await page.evaluate(() => ({ health: LangQueueProbe.health(), kept: LangQueueProbe.hasComposerText('LangQueue health check, not sent') }));
        if (!typed.kept) {
          result.broken.push('composer');
        }
        if (!typed.health.send) {
          result.broken.push('send');
        }
        await page.evaluate(() => LangQueueProbe.typeText(''));
      }
      if (chat && !idle.messages) {
        result.broken.push('messages');
      } else if (!chat) {
        result.skipped.push('message anchors need --chat with an open chat');
      }
      result.adapter = adapter;
    } catch (error) {
      result.skipped.push(`the page did not load: ${String(error.message).split('\n')[0]}`);
    } finally {
      await page.close();
    }
  }
} finally {
  await context.close();
  if (temporary) {
    await rm(temporary, { recursive: true, force: true });
  }
}

for (const result of results) {
  const state = result.broken.length ? 'BROKEN' : result.adapter ? 'ok' : 'not checked';
  console.log(`${result.site}: ${state}`);
  for (const part of result.broken) {
    console.log(`  ${part} not found. Fix ${PARTS[part]}() in ${result.adapter}.`);
  }
  for (const note of result.skipped) {
    console.log(`  skipped: ${note}`);
  }
}
if (args.includes('--json')) {
  console.log(JSON.stringify(results));
}
process.exitCode = results.some(result => result.broken.length) ? 1 : 0;
