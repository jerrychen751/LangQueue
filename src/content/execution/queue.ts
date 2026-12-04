import type { Adapter } from '../adapters/adapter';
import type { AttachmentRef } from '../../library/model';
import { createExecutionCoordinator, executeStep, getConversationHref, isConversationReady, type ExecutionStatus } from './step_execution';

type InputElement = HTMLTextAreaElement | HTMLElement;

export type QueueItem = {
  content: string;
  attachments?: AttachmentRef[];
  promptId?: string;
};

export function createQueue(adapter: Adapter, getInput: () => InputElement | null, coordinator = createExecutionCoordinator()) {
  const items: (QueueItem & { id: string; sent: boolean; attachmentAttempted: boolean; preparedContent: string; href: string })[] = [];
  let running = false;
  let cancellationVersion = 0;
  let status: ExecutionStatus | 'idle' | 'failed' | 'cancelled' = 'idle';
  let error: string | null = null;
  let controller: AbortController | null = null;
  let urgentId: string | null = null;
  let restarting = false;
  const listeners = new Set<(snapshot: ReturnType<typeof getSnapshot>) => void>();

  function getSnapshot() {
    return { status, running, items: items.map(item => ({ ...item, canSendNow: canSendNow(item.id) })), error, canRetry: !running && status === 'failed' && !!items.length && !items[0].sent && !items[0].attachmentAttempted && items[0].href === getConversationHref() };
  }

  function publish() {
    coordinator.setQueuePending(items.length);
    for (const listener of listeners) {
      listener(getSnapshot());
    }
  }

  async function flush() {
    if (running || !items.length || status === 'failed' || status === 'cancelled') {
      return;
    }
    if (!coordinator.tryAcquire('queue')) {
      status = 'waiting';
      publish();
      return;
    }
    running = true;
    controller = new AbortController();
    try {
      while (items.length) {
        const item = items[0];
        const sendNow = urgentId === item.id;
        urgentId = null;
        try {
          await executeStep(adapter, getInput, item, 'overwrite', controller.signal, next => {
          status = next;
          if (next === 'uploading') {
            item.attachmentAttempted = true;
          }
          if (next === 'sending') {
            item.preparedContent = item.content;
          }
          publish();
        }, () => { item.sent = true; publish(); }, { timeoutMs: 1800000, startTimeoutMs: 15000, pollMs: 200, settleMs: 1000 }, item.preparedContent, item.href, sendNow);
        } catch (cause) {
          // Send now aborts the step in progress to start over with the chosen item in front
          if (!restarting) {
            throw cause;
          }
          restarting = false;
          controller = new AbortController();
          continue;
        }
        items.shift();
        publish();
      }
      status = 'idle';
    } catch (cause) {
      const changedConversation = cause instanceof Error && cause.message === 'CONVERSATION_CHANGED';
      status = controller.signal.aborted && !changedConversation ? 'cancelled' : 'failed';
      error = changedConversation ? 'CONVERSATION_CHANGED' : controller.signal.aborted ? 'QUEUE_CANCELLED' : cause instanceof Error ? cause.message : 'EXECUTION_FAILED';
      // A prompt that reached the chat before the user left for another one has nothing left to do
      if (changedConversation && items[0]?.sent) {
        items.shift();
        if (!items.length) {
          status = 'idle';
          error = null;
        }
      }
      if (error === 'SEND_FAILED' && items[0]) {
        items[0].sent = false;
      }
      if (controller.signal.aborted && !changedConversation && !items[0]?.sent) {
        const cancelledItem = items.shift();
        if (cancelledItem?.attachmentAttempted) {
          error = 'QUEUE_CANCELLED_ATTACHMENTS';
        }
      }
    } finally {
      running = false;
      controller = null;
      publish();
      coordinator.release();
    }
  }

  function enqueue(item: QueueItem) {
    if (!isConversationReady()) {
      error = 'CONVERSATION_REQUIRED';
      if (!running) {
        status = 'failed';
      }
      publish();
      return false;
    }
    if (controller?.signal.aborted) {
      return false;
    }
    items.push({ ...item, id: crypto.randomUUID(), sent: false, attachmentAttempted: false, preparedContent: '', href: getConversationHref() });
    if ((status === 'cancelled' || status === 'failed') && items.length === 1) { status = 'idle'; error = null; }
    publish();
    void flush();
    return true;
  }

  function remove(id: string) {
    const index = items.findIndex(item => item.id === id);
    if (index < 0 || (running && index === 0)) {
      return;
    }
    items.splice(index, 1);
    if (!items.length || index === 0) { status = 'idle'; error = null; }
    publish();
    void flush();
  }

  function canSendNow(id: string) {
    const item = items.find(candidate => candidate.id === id);
    return !!item && !item.sent && running && !controller?.signal.aborted && (status === 'waiting' || status === 'paused' || status === 'awaiting_response');
  }

  function sendNow(id: string) {
    if (!canSendNow(id)) {
      return;
    }
    // The first item's prompt is already in the chat when it only waits on its response, so it leaves the queue
    if (items[0].sent) {
      items.shift();
    }
    const [item] = items.splice(items.findIndex(candidate => candidate.id === id), 1);
    items.unshift(item);
    urgentId = id;
    restarting = true;
    controller?.abort();
    publish();
  }

  function retry() {
    if (!getSnapshot().canRetry) {
      return;
    }
    status = 'idle';
    error = null;
    void flush();
  }

  function cancel() {
    cancellationVersion += 1;
    restarting = false;
    controller?.abort();
    if (running) {
      items.splice(1);
    } else {
      items.splice(0);
    }
    status = 'cancelled';
    error = 'QUEUE_CANCELLED';
    publish();
  }

  function stopForNavigation() {
    cancellationVersion += 1;
    restarting = false;
    controller?.abort(new Error('CONVERSATION_CHANGED'));
    if (items.length) { status = 'failed'; error = 'CONVERSATION_CHANGED'; }
    publish();
  }

  function clearError() {
    if (running || items.length) {
      return;
    }
    error = null;
    status = 'idle';
    publish();
  }

  function subscribe(listener: (snapshot: ReturnType<typeof getSnapshot>) => void) {
    listeners.add(listener);
    listener(getSnapshot());
    return () => { listeners.delete(listener); };
  }

  coordinator.subscribe(() => { void flush(); });
  return { enqueue, flush, size: () => items.length, getSnapshot, getCancellationVersion: () => cancellationVersion, subscribe, remove, sendNow, retry, cancel, stopForNavigation, clearError };
}
