import type { Adapter } from '../adapters/adapter';
import { isInputReady } from '../adapters/page_dom';
import { appendInputText, getInputText, isSameComposerText, setInputText } from '../composer/composer_text';
import { fetchAttachmentFiles } from '../library_requests';
import type { AttachmentRef } from '../../library/model';

export function createExecutionCoordinator() {
  let owner: 'queue' | 'chain' | 'manual' | null = null;
  let pending = 0;
  const listeners = new Set<() => void>();
  return {
    tryAcquire(next: 'queue' | 'chain' | 'manual') {
      if (owner || (next !== 'queue' && pending > 0)) {
        return false;
      }
      owner = next;
      return true;
    },
    release() {
      owner = null;
      for (const listener of listeners) {
        listener();
      }
    },
    setQueuePending(count: number) { pending = count; },
    getOwner() { return owner; },
    isBusy() { return owner !== null || pending > 0; },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// The path names the chat; the query and hash change within one chat, as when Claude opens an artifact beside it
export function toConversationHref(href: string) {
  return href.replace(/[?#].*$/, '');
}

export function getConversationHref() {
  return toConversationHref(globalThis.location?.href ?? '');
}

export function isConversationReady(href = getConversationHref()) {
  if (!href) {
    return false;
  }
  const { hostname, pathname } = new URL(href);
  if (/(^|\.)chatgpt\.com$/.test(hostname) || /(^|\.)chat\.openai\.com$/.test(hostname)) {
    // A new chat shows a temporary /c/local-chatgpt:<uuid> address until the server assigns its id, and the swap would look like a switch to another chat
    return /^\/(?:g\/[^/]+\/)?c\/(?!local-chatgpt(?::|%3A))[^/]+\/?$/i.test(pathname);
  }
  if (/(^|\.)claude\.ai$/.test(hostname)) {
    return /^\/chat\/[^/]+\/?$/.test(pathname);
  }
  if (/(^|\.)gemini\.google\.com$/.test(hostname)) {
    // Signed-in secondary accounts add /u/<n>, and Gem chats live at /gem/<gem>/<id>
    return /^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)\/[^/]+\/?$/.test(pathname);
  }
  return false;
}

export function assertExecutionContext(signal: AbortSignal, href: string) {
  signal.throwIfAborted();
  if (getConversationHref() !== href) {
    throw new Error('CONVERSATION_CHANGED');
  }
  if (!isConversationReady(href)) {
    throw new Error('CONVERSATION_REQUIRED');
  }
}

export type ExecutionStatus = 'waiting' | 'paused' | 'uploading' | 'sending' | 'awaiting_response';

export async function waitForExecutionDelay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', handleAbort);
      resolve();
    }, ms);
    function handleAbort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', handleAbort, { once: true });
  });
}

export async function sendPromptWhenReady(
  adapter: Adapter,
  input: HTMLTextAreaElement | HTMLElement,
  expectedText: string,
  href: string,
  onSend: () => void,
  signal = new AbortController().signal,
  timing = { timeoutMs: 5000, pollMs: 200 },
  sendNow = false,
) {
  let startedAt = Date.now();
  let stopped = false;
  let clicks = 0;
  function assertSendContext() {
    signal.throwIfAborted();
    if (getConversationHref() !== href) {
      throw new Error('CONVERSATION_CHANGED');
    }
    if (!input.isConnected || adapter.getInputElement() !== input) {
      throw new Error('COMPOSER_CHANGED: the chat input changed. Check your draft before retrying.');
    }
    if (!isSameComposerText(getInputText(input), expectedText)) {
      throw new Error('COMPOSER_CHANGED: save or clear your draft, then retry.');
    }
    if (!sendNow && adapter.isGenerating()) {
      throw new Error('A response started before this was sent. Check the chat, then retry.');
    }
  }
  while (true) {
    // Editors such as ProseMirror read a direct DOM write after the current task, so an immediate click submits the previous draft
    await waitForExecutionDelay(timing.pollMs, signal);
    assertSendContext();
    if (adapter.getSendButton(input as HTMLTextAreaElement)) {
      assertSendContext();
      onSend();
      let sent: boolean;
      try {
        sent = adapter.clickSend(input as HTMLTextAreaElement);
      } catch {
        throw new Error('SEND_UNCERTAIN: the prompt may have been sent.');
      }
      if (!sent) {
        throw new Error('SEND_FAILED');
      }
      if (!sendNow) {
        return;
      }
      // A page can ignore Send pressed mid-response or right after Stop, and the prompt still sitting in the chat box is the sign that it did
      await waitForExecutionDelay(Math.max(timing.pollMs, 1000), signal);
      if (!input.isConnected || !isSameComposerText(getInputText(input), expectedText)) {
        return;
      }
      clicks += 1;
      if (clicks >= 3) {
        throw new Error('SEND_FAILED');
      }
      if (!stopped && adapter.isGenerating()) {
        stopped = true;
        adapter.stopGenerating();
      }
      startedAt = Date.now();
      continue;
    }
    // A site that takes a new prompt mid-response shows Send over the draft; one that shows only Stop has to stop first
    if (sendNow && !stopped && adapter.isGenerating() && Date.now() - startedAt >= Math.min(1500, timing.timeoutMs / 2)) {
      stopped = true;
      adapter.stopGenerating();
      startedAt = Date.now();
      continue;
    }
    if (Date.now() - startedAt >= timing.timeoutMs) {
      throw new Error('SEND_FAILED');
    }
  }
}

export async function executeStep(
  adapter: Adapter,
  getInput: () => HTMLTextAreaElement | HTMLElement | null,
  item: { content: string; attachments?: AttachmentRef[] },
  mode: 'overwrite' | 'append',
  signal: AbortSignal,
  onStatus: (status: ExecutionStatus) => void,
  onSend: () => void,
  timing = { timeoutMs: 120000, startTimeoutMs: 15000, pollMs: 200, settleMs: 1000 },
  allowedInput?: string,
  href = getConversationHref(),
  sendNow = false,
) {
  assertExecutionContext(signal, href);
  const initialText = getInputText(getInput() || adapter.getInputElement());
  // Any step may write into an empty chat box, a queued item or later chain step also over the text it put there itself, and a chain's first step over the draft it started with
  function canReplaceDraft(text: string) {
    return isSameComposerText(text, '') || isSameComposerText(text, allowedInput ?? initialText);
  }
  let status: ExecutionStatus = 'waiting';
  onStatus(status);
  let startedAt = Date.now();
  let idleSince: number | null = null;
  // ChatGPT hides its Stop button while the chat box holds a draft or a quoted selection, leaving only busy markers that hand off to each other, so idle must hold before anything is written
  // Send now skips the wait for the response in progress, and the site queues the prompt or steers with it
  while (!sendNow) {
    assertExecutionContext(signal, href);
    const now = Date.now();
    if (adapter.isGenerating() || !isInputReady(adapter.getInputElement())) {
      idleSince = null;
      if (now - startedAt >= timing.timeoutMs) {
        throw new Error('MODEL_IDLE_TIMEOUT');
      }
    } else {
      // A pause for the user's draft can outlast the busy timeout, so only an unbroken busy stretch counts toward it
      startedAt = now;
      idleSince ??= now;
      const nextStatus = canReplaceDraft(getInputText(getInput() || adapter.getInputElement())) ? 'waiting' : 'paused';
      if (nextStatus !== status) {
        status = nextStatus;
        idleSince = now;
        onStatus(status);
      }
      if (status === 'waiting' && now - idleSince >= timing.settleMs) {
        break;
      }
    }
    await waitForExecutionDelay(timing.pollMs, signal);
  }
  assertExecutionContext(signal, href);
  if (item.attachments?.length) {
    onStatus('uploading');
    const files = await fetchAttachmentFiles(item.attachments);
    assertExecutionContext(signal, href);
    const attached = await adapter.attachFiles(files);
    if (!attached.ok) {
      throw new Error(attached.error || 'ATTACHMENT_UPLOAD_FAILED');
    }
    const uploaded = await adapter.waitForUploadsComplete({ timeoutMs: 120000, pollMs: timing.pollMs, files });
    assertExecutionContext(signal, href);
    if (!uploaded) {
      throw new Error('ATTACHMENT_UPLOAD_TIMEOUT');
    }
  }
  assertExecutionContext(signal, href);
  const input = getInput() || adapter.getInputElement();
  if (!input) {
    throw new Error('INPUT_NOT_FOUND');
  }
  const currentText = getInputText(input);
  if (!canReplaceDraft(currentText)) {
    throw new Error('COMPOSER_CHANGED: save or clear your draft, then retry.');
  }
  if (mode === 'append') {
    appendInputText(input, item.content);
  } else {
    setInputText(input, item.content);
  }
  const expectedText = (mode === 'append' && currentText ? `${currentText}\n${item.content}` : item.content).replace(/\r\n|\r/g, '\n');
  assertExecutionContext(signal, href);
  onStatus('sending');
  await sendPromptWhenReady(adapter, input, expectedText, href, onSend, signal, { timeoutMs: Math.min(5000, timing.startTimeoutMs), pollMs: timing.pollMs }, sendNow);
  onStatus('awaiting_response');
  startedAt = Date.now();
  while (!adapter.isGenerating()) {
    assertExecutionContext(signal, href);
    // A prompt sent into a response in progress may see that response end before this check, so there Send now only allows a moment for a new one
    if (sendNow && Date.now() - startedAt >= Math.min(3000, timing.startTimeoutMs)) {
      break;
    }
    if (Date.now() - startedAt >= timing.startTimeoutMs) {
      throw new Error('GENERATION_START_TIMEOUT');
    }
    await waitForExecutionDelay(timing.pollMs, signal);
  }
  startedAt = Date.now();
  while (adapter.isGenerating() || !isInputReady(adapter.getInputElement())) {
    assertExecutionContext(signal, href);
    if (Date.now() - startedAt >= timing.timeoutMs) {
      throw new Error('RESPONSE_TIMEOUT');
    }
    await waitForExecutionDelay(timing.pollMs, signal);
  }
  assertExecutionContext(signal, href);
}
