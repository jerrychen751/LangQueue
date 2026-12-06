// What LangQueue must keep doing on each site. The same scenarios run against the controller loaded as a page script (npm test) and against the built extension (npm run e2e).
import assert from 'node:assert/strict';

export const SITES = ['chatgpt', 'claude', 'gemini'];

/** Reads LangQueue's queue panel, which sits in a closed shadow root that page scripts and Playwright locators cannot reach */
export async function readPanel(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const attribute = (node, name) => {
      const index = node.attributes?.indexOf(name) ?? -1;
      return index >= 0 && index % 2 === 0 ? node.attributes[index + 1] : null;
    };
    const walk = function* (node) {
      yield node;
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        yield* walk(child);
      }
    };
    const text = node => [...walk(node)].filter(entry => entry.nodeType === 3).map(entry => entry.nodeValue).join('');
    const host = [...walk(root)].find(node => attribute(node, 'id') === 'langqueue-execution');
    if (!host) {
      return { shown: false, state: '', message: '', rows: [] };
    }
    const nodes = [...walk(host)];
    const byClass = name => nodes.find(node => attribute(node, 'class')?.split(' ').includes(name));
    const rows = nodes.filter(node => node.nodeName === 'LI').map(row => {
      const inRow = [...walk(row)];
      return {
        text: text(inRow.find(node => node.nodeName === 'P')),
        sendNow: inRow.find(node => attribute(node, 'class') === 'send-now')?.nodeId ?? null,
        remove: inRow.find(node => attribute(node, 'class') === 'remove')?.nodeId ?? null,
      };
    });
    return { shown: attribute(host, 'hidden') === null, state: text(byClass('state')), message: text(byClass('message')), rows };
  } finally {
    await session.detach();
  }
}

/** Clicks a queued prompt's Send now button with a real mouse click, which the panel requires */
export async function clickSendNow(page, text) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const attribute = (node, name) => {
      const index = node.attributes?.indexOf(name) ?? -1;
      return index >= 0 && index % 2 === 0 ? node.attributes[index + 1] : null;
    };
    const walk = function* (node) {
      yield node;
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        yield* walk(child);
      }
    };
    const button = [...walk(root)].find(node => attribute(node, 'class') === 'send-now' && attribute(node, 'aria-label') === `Send now: ${text}`);
    assert.ok(button, `no Send now button for ${JSON.stringify(text)}`);
    const { model } = await session.send('DOM.getBoxModel', { nodeId: button.nodeId });
    const [x1, y1, , , x3, y3] = model.content;
    await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
  } finally {
    await session.detach();
  }
}

const mock = (page, read) => page.evaluate(read);
const sent = page => mock(page, () => window.mock.sent.slice());

async function until(page, check, message, timeoutMs = 8000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await check();
    if (last) {
      return last;
    }
    await page.waitForTimeout(100);
  }
  assert.fail(`${message} (waited ${timeoutMs} ms)`);
}

async function type(page, text) {
  await page.locator('[data-composer]').click();
  await page.keyboard.type(text);
}

/** Sends a first prompt the normal way, so a response is running */
async function startResponse(page) {
  await type(page, 'first prompt');
  await page.keyboard.press('Enter');
  await until(page, () => mock(page, () => window.mock.generating), 'the mock never started its response');
}

/** Types a prompt during a response and presses Enter, which LangQueue turns into a queue entry */
async function queue(page, text) {
  await type(page, text);
  await page.keyboard.press('Enter');
  await until(page, async () => (await readPanel(page)).rows.some(row => row.text === text), `${JSON.stringify(text)} never showed in the queue`);
}

export const scenarios = [
  {
    name: 'Enter during a response queues the prompt, and it sends when the response ends',
    async run(page) {
      await startResponse(page);
      await queue(page, 'queued prompt');
      assert.deepEqual(await sent(page), ['first prompt']);
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 2, 'the queued prompt was never sent');
      assert.deepEqual(await sent(page), ['first prompt', 'queued prompt']);
      // A prompt that is in the chat leaves the list while its response still runs
      assert.deepEqual((await readPanel(page)).rows, []);
      await mock(page, () => window.mock.finish());
      await until(page, async () => !(await readPanel(page)).shown, 'the panel stayed open after the queue emptied');
    },
  },
  {
    name: 'Send now sends a queued prompt during the response, stopping it only where the site offers no Send',
    async run(page, site) {
      await startResponse(page);
      await queue(page, 'prompt A');
      await queue(page, 'prompt B');
      await clickSendNow(page, 'prompt B');
      await until(page, async () => (await sent(page)).includes('prompt B'), 'Send now never sent the prompt');
      assert.deepEqual(await sent(page), ['first prompt', 'prompt B']);
      assert.equal(await mock(page, () => window.mock.stops), site === 'gemini' ? 1 : 0);
      assert.deepEqual((await readPanel(page)).rows.map(row => row.text), ['prompt A']);
      await until(page, () => mock(page, () => window.mock.generating), 'no response was running after Send now');
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 3, 'the remaining prompt was never sent');
      assert.deepEqual(await sent(page), ['first prompt', 'prompt B', 'prompt A']);
    },
  },
  {
    name: 'the jump shortcut scrolls straight to the previous prompt',
    async run(page) {
      await mock(page, () => window.mock.seed(6));
      const modifier = await page.evaluate(() => /mac/i.test(navigator.platform)) ? 'Meta' : 'Control';
      // The prompt resting just under the top of the chat, where a jump leaves its target
      const atTop = () => page.evaluate(() => {
        const scroller = document.querySelector('#scroller');
        const line = scroller.getBoundingClientRect().top + 72;
        const prompts = Array.from(document.querySelectorAll('#thread > *')).filter(node => /^Question \d+$/.test(node.innerText.trim()));
        return prompts.find(node => Math.abs(node.getBoundingClientRect().top - line) < 40)?.innerText.trim() ?? null;
      });
      await page.evaluate(() => { const scroller = document.querySelector('#scroller'); scroller.scrollTop = scroller.scrollHeight; document.activeElement?.blur(); });
      // From the bottom of the last response, one press reaches the prompt it answers, and the next passes over a whole response
      await page.keyboard.press(`${modifier}+ArrowUp`);
      await until(page, async () => (await atTop()) === 'Question 6', 'Up from the end of the chat did not land on the latest prompt');
      await page.waitForTimeout(700);
      await page.keyboard.press(`${modifier}+ArrowUp`);
      await until(page, async () => (await atTop()) === 'Question 5', 'Up did not go straight to the prompt before');
      await page.waitForTimeout(700);
      await page.keyboard.press(`${modifier}+ArrowDown`);
      await until(page, async () => (await atTop()) === 'Question 6', 'Down did not go straight to the next prompt');
    },
  },
  {
    name: 'a writing block above the composer is not mistaken for the chat box',
    sites: ['chatgpt'],
    async run(page) {
      await mock(page, () => window.mock.addWritingBlock('An essay the page lets the user edit.'));
      await startResponse(page);
      await queue(page, 'queued prompt');
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 2, 'the queue never sent with a writing block on the page');
      assert.notEqual((await readPanel(page)).state, 'Paused');
    },
  },
  {
    name: 'an artifact opening beside the chat does not stop the queue',
    sites: ['claude'],
    async run(page) {
      await startResponse(page);
      await queue(page, 'prompt A');
      await queue(page, 'prompt B');
      await mock(page, () => window.mock.openArtifact('521e43af-69e0-4311-a4d7-7cc9637cc564'));
      await page.waitForTimeout(600);
      assert.equal((await readPanel(page)).message, '');
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 2, 'the queue stopped after an artifact opened');
      // The pane opens again for the queued prompt's own response, after that prompt was sent
      await mock(page, () => window.mock.openArtifact('6a4afb8a-0f9d-422e-ab2c-c5b254024cf6'));
      await page.waitForTimeout(600);
      assert.deepEqual((await readPanel(page)).rows.map(row => row.text), ['prompt B']);
      assert.equal((await readPanel(page)).message, '');
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 3, 'the second queued prompt was never sent');
      assert.deepEqual(await sent(page), ['first prompt', 'prompt A', 'prompt B']);
    },
  },
  {
    name: 'a chain sends each step after the previous response ends',
    // The popup starts a chain, so only the page-script run can start one without it
    needsPageController: true,
    async run(page) {
      const started = page.evaluate(() => LangQueuePage.request('RUN_CHAIN', { steps: [{ content: 'step one' }, { content: 'step two' }], expectedHref: location.href }));
      await until(page, async () => (await sent(page)).length === 1, 'the chain never sent its first step');
      await page.waitForTimeout(500);
      assert.deepEqual(await sent(page), ['step one']);
      await mock(page, () => window.mock.finish());
      await until(page, async () => (await sent(page)).length === 2, 'the chain never sent its second step');
      await mock(page, () => window.mock.finish());
      assert.equal((await started).result?.ok ?? (await started).ok, true);
    },
  },
];
