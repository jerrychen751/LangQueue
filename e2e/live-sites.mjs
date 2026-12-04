// What the live checks need to know about each site. Shared by `npm run live:login` and `npm run e2e:live`.
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The dedicated browser profile, kept outside the repository because it holds the test account's sessions */
export const PROFILE = process.env.LANGQUEUE_LIVE_PROFILE || join(homedir(), 'Library', 'Application Support', 'LangQueue-e2e-profile');

// Playwright starts Chromium with these on macOS, and cookies saved without them cannot be read with them
export const KEYCHAIN_ARGS = ['--use-mock-keychain', '--password-store=basic'];

export const SITES = [
  {
    name: 'ChatGPT',
    url: 'https://chatgpt.com/',
    tabs: 'https://chatgpt.com/*',
    composer: '#prompt-textarea, form [contenteditable="true"]',
    chat: /^\/(?:g\/[^/]+\/)?c\/(?!local-chatgpt)[^/]+/,
    signedIn: () => !document.querySelector('[data-testid="login-button"], [data-testid="signup-button"]') && !document.querySelector('#mobile-composer-prompt') && Boolean(document.querySelector('form [contenteditable="true"]')),
    responding: () => Boolean(document.querySelector('button[data-testid="stop-button"], button[aria-label="Stop streaming"], form button[aria-label="Stop"], [role="status"][aria-busy="true"], [data-talvt-turn-state="in_progress"], .streaming-animation')),
  },
  {
    name: 'Claude',
    url: 'https://claude.ai/new',
    tabs: 'https://claude.ai/*',
    composer: '[data-testid="chat-input"]',
    chat: /^\/chat\/[^/]+/,
    signedIn: () => !/^\/(login|logout)/.test(location.pathname) && Boolean(document.querySelector('[data-testid="chat-input"]')),
    responding: () => Boolean(document.querySelector('button[aria-label="Stop response"], button[data-testid="chat-input-stop"], [data-is-streaming="true"]')),
  },
  {
    name: 'Gemini',
    url: 'https://gemini.google.com/app',
    tabs: 'https://gemini.google.com/*',
    composer: 'rich-textarea [contenteditable="true"]',
    chat: /^\/(?:u\/\d+\/)?app\/[^/]+/,
    signedIn: () => !document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[aria-label="Sign in"]') && Boolean(document.querySelector('rich-textarea [contenteditable="true"]')),
    responding: () => Boolean(document.querySelector('button[aria-label="Stop response"], .send-button.stop')),
  },
];

/** A reason the page cannot be checked, or null. A bot check or a sign-in page is reported, never worked around. */
export async function findWall(page, site, timeoutMs = 25000) {
  const started = Date.now();
  let challenge = false;
  // A check that passes on its own takes a few seconds, so the page gets time to settle before it counts as blocked
  while (Date.now() - started < timeoutMs) {
    if (await page.evaluate(site.signedIn).catch(() => false)) {
      return null;
    }
    challenge = await page.evaluate(() => Boolean(document.querySelector('#challenge-form, iframe[src*="challenges.cloudflare.com"], [name="cf-turnstile-response"]')) || /just a moment|verify you are human/i.test(document.title)).catch(() => false);
    if (!challenge && Date.now() - started >= 8000) {
      break;
    }
    await page.waitForTimeout(1000);
  }
  return challenge ? 'BOT_CHECK' : 'SIGNED_OUT';
}
