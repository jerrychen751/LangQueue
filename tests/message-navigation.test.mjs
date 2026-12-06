import test from 'node:test';
import assert from 'node:assert/strict';
import { comboFromEvent, formatCombo, getDefaultMessageShortcuts, matchesCombo } from '../src/library/key_combo.ts';
import { jumpToMessage, pickPromptIndex, whenJumpSettles } from '../src/content/message_navigation.ts';

function key(key, modifiers = {}) {
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...modifiers };
}

test('the default shortcuts use Command on a Mac and Ctrl elsewhere', () => {
  assert.deepEqual(getDefaultMessageShortcuts(true), { previousMessage: 'Meta+ArrowUp', nextMessage: 'Meta+ArrowDown' });
  assert.deepEqual(getDefaultMessageShortcuts(false), { previousMessage: 'Ctrl+ArrowUp', nextMessage: 'Ctrl+ArrowDown' });
});

test('a shortcut matches only its exact modifiers and key', () => {
  assert.equal(matchesCombo(key('ArrowUp', { metaKey: true }), 'Meta+ArrowUp'), true);
  assert.equal(matchesCombo(key('ArrowUp', { metaKey: true, shiftKey: true }), 'Meta+ArrowUp'), false);
  assert.equal(matchesCombo(key('ArrowUp'), 'Meta+ArrowUp'), false);
  assert.equal(matchesCombo(key('ArrowDown', { metaKey: true }), 'Meta+ArrowUp'), false);
  assert.equal(matchesCombo(key('j', { altKey: true }), 'Alt+J'), true);
});

test('a shortcut that is turned off or missing matches nothing', () => {
  assert.equal(matchesCombo(key('ArrowUp', { metaKey: true }), ''), false);
  assert.equal(matchesCombo(key('ArrowUp', { metaKey: true }), undefined), false);
});

test('recording a shortcut needs a real key and a modifier', () => {
  assert.equal(comboFromEvent(key('Meta', { metaKey: true })), null);
  assert.equal(comboFromEvent(key('j')), null);
  assert.equal(comboFromEvent(key('J', { shiftKey: true })), null);
  assert.equal(comboFromEvent(key('j', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+J');
  assert.equal(comboFromEvent(key('ArrowUp', { metaKey: true })), 'Meta+ArrowUp');
  assert.equal(comboFromEvent(key('F6')), 'F6');
  assert.equal(matchesCombo(key('j', { ctrlKey: true, shiftKey: true }), comboFromEvent(key('j', { ctrlKey: true, shiftKey: true }))), true);
});

test('a shortcut is shown with symbols on a Mac and words elsewhere', () => {
  assert.equal(formatCombo('Meta+ArrowUp', true), '⌘ ↑');
  assert.equal(formatCombo('Ctrl+Shift+J', false), 'Ctrl + Shift + J');
  assert.equal(formatCombo('', true), 'Off');
});

test('next picks the first prompt below the reading line and previous the last one above it', () => {
  const offsets = [-900, -300, 0, 400, 1200];
  assert.equal(pickPromptIndex(offsets, 'next'), 3);
  assert.equal(pickPromptIndex(offsets, 'previous'), 1);
  assert.equal(pickPromptIndex([-5, 6], 'next'), -1);
  assert.equal(pickPromptIndex([-5, 6], 'previous'), -1);
  assert.equal(pickPromptIndex([], 'next'), -1);
});

function createChat(tops, scrollTop) {
  const scroller = {
    parentElement: null,
    scrollTop,
    scrollHeight: 5800,
    clientHeight: 800,
    animating: false,
    scrolls: [],
    getBoundingClientRect: () => ({ top: 0 }),
    ended: [],
    addEventListener(_name, listener) { this.ended.push(listener); },
    endScroll() { for (const listener of this.ended.splice(0)) { listener(); } },
    // A smooth scroll that is still animating has not moved the chat yet
    scrollTo(options) { this.scrolls.push(options); if (!(this.animating && options.behavior === 'smooth')) { this.scrollTop = options.top; } },
  };
  const messages = tops.map(top => ({ offsetParent: {}, parentElement: scroller, getBoundingClientRect: () => ({ top: top - scroller.scrollTop }) }));
  globalThis.document = { body: {}, documentElement: {}, scrollingElement: {} };
  globalThis.getComputedStyle = () => ({ overflowY: 'auto' });
  return { scroller, adapter: { getPromptElements: () => messages } };
}

test('a jump puts the chosen message just below the top of the chat', () => {
  const { scroller, adapter } = createChat([100, 600, 1500, 2600], 528);
  assert.equal(jumpToMessage(adapter, 'next'), true);
  assert.deepEqual(scroller.scrolls, [{ top: 1428, behavior: 'smooth' }]);
  assert.equal(jumpToMessage(adapter, 'next'), true);
  assert.equal(scroller.scrollTop, 2528);
  assert.equal(jumpToMessage(adapter, 'previous'), true);
  assert.equal(scroller.scrollTop, 1428);
});

test('keys pressed during a smooth scroll count from where it is heading', () => {
  const { scroller, adapter } = createChat([100, 600, 1500, 2600], 528);
  scroller.animating = true;
  jumpToMessage(adapter, 'next');
  jumpToMessage(adapter, 'next');
  assert.deepEqual(scroller.scrolls.map(scroll => scroll.top), [1428, 2528]);
  jumpToMessage(adapter, 'previous');
  assert.equal(scroller.scrolls.at(-1).top, 1428);
  assert.equal(scroller.scrollTop, 528);
});

test('a scroll that ended is forgotten, so a chat the user moved by hand is measured where it is', () => {
  const { scroller, adapter } = createChat([100, 600, 1500, 2600], 528);
  scroller.animating = true;
  jumpToMessage(adapter, 'next');
  scroller.endScroll();
  scroller.scrollTop = 28;
  jumpToMessage(adapter, 'next');
  assert.equal(scroller.scrolls.at(-1).top, 528);
});

test('a jump never asks for a position past the end of the chat', () => {
  const { scroller, adapter } = createChat([100, 4900], 28);
  jumpToMessage(adapter, 'next');
  assert.equal(scroller.scrollTop, 4828);
  const short = createChat([100, 5500], 28);
  jumpToMessage(short.adapter, 'next');
  assert.equal(short.scroller.scrollTop, 5000);
});

test('a jump past the last message goes to the end of the chat and one before the first goes to its start', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { scroller, adapter } = createChat([100, 600], 528);
  jumpToMessage(adapter, 'next');
  context.mock.timers.tick(60);
  await whenJumpSettles();
  assert.equal(scroller.scrollTop, 5000);
  scroller.endScroll();
  scroller.scrollTop = 28;
  jumpToMessage(adapter, 'previous');
  context.mock.timers.tick(60);
  await whenJumpSettles();
  assert.equal(scroller.scrollTop, 0);
});

test('a jump pages onward until a site that drops distant messages shows the next one', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { scroller, adapter } = createChat([100, 600], 528);
  const shown = adapter.getPromptElements();
  const later = { offsetParent: {}, parentElement: scroller, getBoundingClientRect: () => ({ top: 3000 - scroller.scrollTop }) };
  // The first message leaves the page and a later one enters it once the chat has scrolled a screen down
  adapter.getPromptElements = () => (scroller.scrollTop > 1000 ? [shown[1], later] : shown);
  jumpToMessage(adapter, 'next');
  assert.equal(scroller.scrollTop, 1256);
  context.mock.timers.tick(60);
  await whenJumpSettles();
  assert.equal(scroller.scrollTop, 2928);
});

test('a newer jump stops an older one that is still paging', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { scroller, adapter } = createChat([100, 600], 528);
  jumpToMessage(adapter, 'next');
  const older = whenJumpSettles();
  jumpToMessage(adapter, 'previous');
  assert.equal(scroller.scrollTop, 528);
  context.mock.timers.tick(60);
  await older;
  assert.equal(scroller.scrollTop, 528);
});

test('a page without messages leaves the keys alone', () => {
  const { scroller, adapter } = createChat([], 0);
  assert.equal(jumpToMessage(adapter, 'next'), false);
  assert.equal(scroller.scrolls.length, 0);
});

test('from the bottom of the latest response, previous goes to the prompt that response answers', () => {
  // Prompts at 100, 1500 and 3000, with the chat scrolled to its end, far below the last prompt
  const { scroller, adapter } = createChat([100, 1500, 3000], 5000);
  jumpToMessage(adapter, 'previous');
  assert.equal(scroller.scrollTop, 2928);
  jumpToMessage(adapter, 'previous');
  assert.equal(scroller.scrollTop, 1428);
});

test('a prompt hidden under the top bar counts as above, so previous brings it into view', () => {
  // The prompt at 1500 sits 40 px below the top edge, above the reading line at 72
  const { scroller, adapter } = createChat([100, 1500, 3000], 1460);
  jumpToMessage(adapter, 'previous');
  assert.equal(scroller.scrollTop, 1428);
});
