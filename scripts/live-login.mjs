// Opens the dedicated test profile with the three sites so you can sign in to each by hand, then reports which ones are signed in.
// Run with `npm run live:login`. Sign in, close the browser window, and read the result here. Nothing is typed or stored by this script.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { KEYCHAIN_ARGS, PROFILE, SITES, findWall } from '../e2e/live-sites.mjs';

await mkdir(PROFILE, { recursive: true });
console.log(`Profile: ${PROFILE}`);

if (!process.argv.includes('--check')) {
  console.log('Sign in to ChatGPT, Claude and Gemini in the window that opens, then close the window.');
  // The browser is started plainly, not under automation, because sign-in pages refuse an automated browser
  const browser = spawn(chromium.executablePath(), [`--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', ...KEYCHAIN_ARGS, ...SITES.map(site => site.url)], { stdio: 'ignore' });
  await new Promise(resolve => browser.on('exit', resolve));
}

console.log('Checking each site…');
const context = await chromium.launchPersistentContext(PROFILE, { channel: 'chromium', headless: false, viewport: { width: 1200, height: 850 } });
let missing = 0;
try {
  for (const site of SITES) {
    const page = await context.newPage();
    try {
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const wall = await findWall(page, site);
      missing += wall ? 1 : 0;
      console.log(`${site.name}: ${wall === 'SIGNED_OUT' ? 'NOT signed in' : wall === 'BOT_CHECK' ? 'showed a bot check, so it could not be checked' : 'signed in'}`);
    } catch (error) {
      missing += 1;
      console.log(`${site.name}: did not load (${String(error.message).split('\n')[0]})`);
    } finally {
      await page.close();
    }
  }
} finally {
  await context.close();
}
console.log(missing ? 'Run `npm run live:login` again for the sites above.' : 'All three are signed in. `npm run e2e:live` can run now.');
process.exitCode = missing ? 1 : 0;
