import type { Adapter } from './adapters/adapter';
import { isVisible } from './adapters/page_dom';

// Space kept above a prompt so a site's top bar does not cover its first line
const TOP_GAP = 72;
// A prompt this close to the reading line counts as the one on screen, since scrolling rarely lands on a whole pixel
const TOLERANCE = 8;

/** Picks the index of the prompt to jump to from each prompt's distance below the reading line, in page order. */
export function pickPromptIndex(offsets: number[], direction: 'previous' | 'next'): number {
  if (direction === 'next') {
    return offsets.findIndex(offset => offset > TOLERANCE);
  }
  for (let index = offsets.length - 1; index >= 0; index--) {
    if (offsets[index] < -TOLERANCE) {
      return index;
    }
  }
  return -1;
}

function findScroller(element: Element): Element {
  for (let node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
  }
  return document.scrollingElement || document.documentElement;
}

let jumpCount = 0;
// Where the last smooth scroll is heading, so a key pressed before it arrives counts from there and not from a point partway
let heading: { scroller: Element; top: number; at: number } | null = null;

function scrollSmoothly(scroller: Element, top: number) {
  const target = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
  const next = { scroller, top: target, at: Date.now() };
  heading = next;
  // The scroll also ends early when the user scrolls by hand, and the chat is then wherever they left it
  scroller.addEventListener('scrollend', () => {
    if (heading === next) {
      heading = null;
    }
  }, { once: true });
  scroller.scrollTo({ top: target, behavior: 'smooth' });
}

let lastJump: Promise<void> = Promise.resolve();

/** Resolves when the latest jump has stopped scrolling. */
export function whenJumpSettles(): Promise<void> {
  return lastJump;
}

/** Scrolls the chat to the nearest prompt above or below the top of the screen, passing over the responses between. Returns false when the page has no prompts. */
export function jumpToMessage(adapter: Adapter, direction: 'previous' | 'next'): boolean {
  const first = adapter.getPromptElements().find(isVisible);
  if (!first) {
    return false;
  }
  const jump = ++jumpCount;
  const scroller = findScroller(first);
  const isPage = scroller === document.scrollingElement || scroller === document.documentElement;
  const line = (isPage ? 0 : scroller.getBoundingClientRect().top) + TOP_GAP;
  const underway = heading && heading.scroller === scroller && Date.now() - heading.at < 1000 && Math.abs(scroller.scrollTop - heading.top) > 2;
  const start = underway ? heading!.top : scroller.scrollTop;
  // Offsets are measured from where the jump began, so a prompt that scrolls past the line while the search pages onward still counts
  function findTarget() {
    const messages = adapter.getPromptElements().filter(isVisible);
    const offsets = messages.map(message => message.getBoundingClientRect().top - line + scroller.scrollTop - start);
    const index = pickPromptIndex(offsets, direction);
    return { messages, top: index >= 0 ? start + offsets[index] : null };
  }
  const end = () => (direction === 'next' ? scroller.scrollHeight : 0);
  const found = findTarget();
  if (found.top !== null) {
    scrollSmoothly(scroller, found.top);
    return true;
  }
  heading = null;
  // ChatGPT only keeps the messages near the screen in the page, so the search steps one screen at a time, without animation, until the next one appears. A page that shows every message goes straight to the end of the chat
  lastJump = (async () => {
    let known = found.messages;
    for (let step = 0; step < 40 && jump === jumpCount; step++) {
      const before = scroller.scrollTop;
      scroller.scrollTo({ top: before + (direction === 'next' ? 1 : -1) * Math.max(scroller.clientHeight - TOP_GAP, 200), behavior: 'instant' });
      await new Promise(resolve => setTimeout(resolve, 60));
      if (jump !== jumpCount) {
        return;
      }
      const next = findTarget();
      if (next.top !== null) {
        scrollSmoothly(scroller, next.top);
        return;
      }
      const sameMessages = next.messages.length === known.length && next.messages.every((message, index) => message === known[index]);
      if (sameMessages || scroller.scrollTop === before) {
        scrollSmoothly(scroller, end());
        return;
      }
      known = next.messages;
    }
  })();
  return true;
}
