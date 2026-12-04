import type { Adapter } from './adapters/adapter';
import type { AppSettings, Platform } from '../library/model';
import type { InsertPromptResult, TabRequests } from '../messaging/request_types';
import { listenForRequests, type RequestHandlers } from '../messaging/requests';
import { detectShortcutContext } from './shortcut_trigger';
import { getInputText, setInputText } from './composer/composer_text';
import { insertComposerPrompt } from './composer/insert_prompt';
import { createPromptEditor } from './prompt_editor/prompt_editor';
import { createShortcutSuggestions } from './shortcut_suggestions';
import { createQueue } from './execution/queue';
import { createExecutionCoordinator, getConversationHref, isConversationReady, toConversationHref } from './execution/step_execution';
import { createQueuePanel } from './execution/status_panel';
import { createChainExecutor } from './execution/chain_executor';
import { applyTweaks } from './page_tweaks';
import { jumpToMessage } from './message_navigation';
import { getDefaultMessageShortcuts, isMacPlatform, matchesCombo } from '../library/key_combo';
import { createPrompt, deletePrompt, getSettings, logUsage, searchPrompts, searchChains, updatePrompt } from './library_requests';

type InputElement = HTMLTextAreaElement | HTMLElement;

function mapPlatform(id: Adapter['id']): Platform {
  return id === 'chatgpt' || id === 'claude' || id === 'gemini' ? id : 'other';
}

export function initController(adapter: Adapter) {
  let settings: AppSettings = {};
  let settingsLoaded = false;
  let settingsRequest: Promise<boolean> | null = null;
  let settingsVersion = 0;
  let settingsErrorShown = false;
  let searchErrorShown = false;
  let activeInput: InputElement | null = null;
  let pendingSearchToken = 0;
  let readySent = false;
  let conversationHref = getConversationHref();
  const messageShortcuts = getDefaultMessageShortcuts(isMacPlatform(globalThis.navigator?.platform ?? ''));

  const promptEditor = createPromptEditor({
    onSave: async (draft) => {
      if (draft.id) {
        return updatePrompt(draft.id, draft.title, draft.content);
      }
      return createPrompt(draft.title, draft.content);
    },
    onDelete: async (id) => deletePrompt(id),
  });

  const shortcutSuggestions = createShortcutSuggestions({
    onSelect: (item) => {
      const chainVersion = item.kind === 'chain' ? chainExecutor.getCancellationVersion() : null;
      void (async () => {
        const expectedHref = getConversationHref();
        const expectedInput = adapter.getInputElement();
        const expectedText = expectedInput ? getInputText(expectedInput) : null;
        if (!await ensureSettingsLoaded()) {
          return;
        }
        if (chainVersion !== null && chainVersion !== chainExecutor.getCancellationVersion()) {
          return;
        }
        if (expectedHref !== getConversationHref()) {
          executionPanel.showMessage('You switched chats. Pick the prompt again.');
          return;
        }
        const input = adapter.getInputElement();
        if (!input || input !== expectedInput || getInputText(input) !== expectedText) {
          executionPanel.showMessage('Your draft changed. Pick the prompt again.');
          return;
        }
        if (item.kind === 'prompt') {
          const result = await insertComposerPrompt(adapter, coordinator, item.content,
            settings.multimodalEnabled === false ? [] : item.attachments || [], 'overwrite', false, expectedHref);
          if (!result.ok) {
            // Stop text insertion when the attachment or composer check fails
            executionPanel.showMessage(result.reason || 'Couldn\'t insert the prompt.');
            return;
          }
          shortcutSuggestions.hide();
          void logUsage(item.id, mapPlatform(adapter.id)).catch(() => {});
          return;
        }
        shortcutSuggestions.hide();
        if (chainExecutor.isRunning()) {
          return;
        }
        void chainExecutor.run(item.steps, settings, 'overwrite');
      })();
    },
    onEdit: (item) => {
      shortcutSuggestions.hide();
      if (item.kind === 'prompt') {
        promptEditor.open({ id: item.id, title: item.title, content: item.content, attachmentCount: item.attachments.length });
      }
    },
    onCreate: () => {
      shortcutSuggestions.hide();
      promptEditor.open({ title: '', content: '' });
    },
    onClose: () => {
      pendingSearchToken += 1;
    },
  });

  const coordinator = createExecutionCoordinator();
  const queue = createQueue(adapter, () => adapter.getInputElement(), coordinator);
  const chainExecutor = createChainExecutor(adapter, () => adapter.getInputElement(), coordinator);
  const executionPanel = createQueuePanel(queue, chainExecutor);

  function refreshInput() {
    const nextHref = getConversationHref();
    if (nextHref !== conversationHref) {
      conversationHref = nextHref;
      queue.stopForNavigation();
      chainExecutor.stopForNavigation();
      shortcutSuggestions.hide();
      pendingSearchToken += 1;
    }
    const next = adapter.getInputElement();
    if (next !== activeInput) {
      activeInput = next;
      if (next && !readySent) {
        readySent = true;
        chrome.runtime.sendMessage({ type: 'TEXTAREA_READY' });
      }
    }
  }

  function ensureSettingsLoaded(): Promise<boolean> {
    if (settingsLoaded) {
      return Promise.resolve(true);
    }
    if (settingsRequest) {
      return settingsRequest;
    }
    const version = settingsVersion;
    settingsRequest = (async () => {
      try {
        const next = await getSettings();
        if (version !== settingsVersion) {
          return settingsLoaded;
        }
        settings = next;
        settingsLoaded = true;
        applyTweaks(settings);
        if (settingsErrorShown) {
          executionPanel.showMessage('');
        }
        settingsErrorShown = false;
        return true;
      } catch {
        if (version === settingsVersion) {
          settingsLoaded = false;
          settingsErrorShown = true;
          executionPanel.showMessage('LangQueue couldn\'t load. Try again, or reload this page.');
        }
        return false;
      } finally {
        if (version === settingsVersion) {
          settingsRequest = null;
        }
      }
    })();
    return settingsRequest;
  }

  function suggestionsPositionFromRect(rect: DOMRect) {
    return { x: rect.left, top: rect.top, bottom: rect.bottom };
  }

  async function updateShortcutSuggestions() {
    const input = activeInput || adapter.getInputElement();
    if (!input) {
      pendingSearchToken += 1;
      shortcutSuggestions.hide();
      return;
    }
    const context = detectShortcutContext(input);
    if (!context) {
      pendingSearchToken += 1;
      shortcutSuggestions.hide();
      return;
    }
    const query = context.query || '';
    const token = ++pendingSearchToken;
    try {
      const [prompts, chains] = await Promise.all([
        searchPrompts(query),
        searchChains(query),
      ]);
      if (token !== pendingSearchToken) {
        return;
      }
      const items = [
        ...prompts.map((prompt) => ({
          kind: 'prompt' as const,
          id: prompt.id,
          title: prompt.title,
          content: prompt.content,
          attachments: prompt.attachments || [],
        })),
        ...chains.map((chain) => ({
          kind: 'chain' as const,
          id: chain.id,
          title: chain.title,
          steps: chain.steps,
        })),
      ];
      const label = query ? `$${query}` : '';
      shortcutSuggestions.show(suggestionsPositionFromRect(context.rect), items, label);
      if (searchErrorShown) {
        executionPanel.showMessage('');
      }
      searchErrorShown = false;
    } catch {
      if (token !== pendingSearchToken) {
        return;
      }
      shortcutSuggestions.hide();
      searchErrorShown = true;
      executionPanel.showMessage('LangQueue couldn\'t load. Try again, or reload this page.');
    }
  }

  function getEventInput(event: Event): InputElement | null {
    const target = event.target as Node | null;
    if (!target) {
      return null;
    }
    const input = activeInput || adapter.getInputElement();
    if (!input) {
      return null;
    }
    if (target === input) {
      return input;
    }
    if (input instanceof HTMLElement && input.contains(target)) {
      return input;
    }
    return null;
  }

  function isEditingText(event: Event): boolean {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      return target.value !== '';
    }
    if (target instanceof HTMLSelectElement) {
      return true;
    }
    const editable = target instanceof HTMLElement ? target.closest<HTMLElement>('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]') : null;
    return Boolean(editable && getInputText(editable).trim());
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!event.isTrusted) {
      return;
    }
    // IME candidate keys and modified keys stay with the editor
    if (shortcutSuggestions.isOpen() && !event.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Gemini still sends on Enter after preventDefault, so a key the list uses must not reach the page
      if (event.key === 'ArrowDown') {
        shortcutSuggestions.moveSelection(1);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'ArrowUp') {
        shortcutSuggestions.moveSelection(-1);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if ((event.key === 'Tab' || event.key === 'Enter') && shortcutSuggestions.getSelected()) {
        shortcutSuggestions.selectCurrent();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Escape') {
        shortcutSuggestions.hide();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Enter') {
        shortcutSuggestions.hide();
      }
    }

    if (!event.isComposing && event.keyCode !== 229 && !event.repeat) {
      const direction = matchesCombo(event, settings.shortcuts?.previousMessage ?? messageShortcuts.previousMessage) ? 'previous'
        : matchesCombo(event, settings.shortcuts?.nextMessage ?? messageShortcuts.nextMessage) ? 'next' : null;
      // The same keys move the caret in a text box, so they stay with any box that holds text
      if (direction && !isEditingText(event) && jumpToMessage(adapter, direction)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      const input = getEventInput(event);
      if (!input) {
        return;
      }
      if (!adapter.isGenerating()) {
        return;
      }
      const text = getInputText(input);
      if (!text.trim()) {
        return;
      }
      event.preventDefault();
      const expectedHref = getConversationHref();
      const queueVersion = queue.getCancellationVersion();
      void ensureSettingsLoaded().then((ready) => {
        if (!ready) {
          return;
        }
        if (queueVersion !== queue.getCancellationVersion()) {
          return;
        }
        if (getConversationHref() !== expectedHref || adapter.getInputElement() !== input || getInputText(input) !== text) {
          executionPanel.showMessage('Your draft changed. Press Enter again to queue it.');
          return;
        }
        setInputText(input, '');
        if (!queue.enqueue({ content: text })) {
          setInputText(input, text);
          executionPanel.showMessage(queue.getSnapshot().error === 'CONVERSATION_REQUIRED'
            ? 'Send the first message and let the chat load, then try again.'
            : 'Still cancelling. Try again in a moment.');
        }
      });
    }
  }

  function handleInput(event: Event) {
    if (!event.isTrusted) {
      return;
    }
    const input = getEventInput(event);
    if (!input) {
      return;
    }
    void updateShortcutSuggestions();
  }

  function handleFocus() {
    refreshInput();
  }

  function handlePointerDown(event: MouseEvent) {
    if (!event.isTrusted) {
      return;
    }
    if (!shortcutSuggestions.isOpen()) {
      return;
    }
    const input = activeInput || adapter.getInputElement();
    const target = event.target as Node | null;
    if (input instanceof HTMLElement && target && input.contains(target)) {
      return;
    }
    if (shortcutSuggestions.isEventInside(event)) {
      return;
    }
    shortcutSuggestions.hide();
  }

  function isInputActive(): boolean {
    const input = activeInput || adapter.getInputElement();
    if (!input) {
      return false;
    }
    const active = document.activeElement as Node | null;
    if (!active) {
      return false;
    }
    if (active === input) {
      return true;
    }
    if (input instanceof HTMLElement && input.contains(active)) {
      return true;
    }
    return false;
  }

  function handleFocusOut(event: FocusEvent) {
    if (!shortcutSuggestions.isOpen()) {
      return;
    }
    const related = event.relatedTarget as Node | null;
    if (shortcutSuggestions.isNodeInside(related)) {
      return;
    }
    setTimeout(() => {
      if (!shortcutSuggestions.isOpen()) {
        return;
      }
      if (isInputActive()) {
        return;
      }
      const active = document.activeElement as Node | null;
      if (shortcutSuggestions.isNodeInside(active)) {
        return;
      }
      shortcutSuggestions.hide();
    }, 0);
  }

  async function handleInsertRequest({ content, attachments = [], expectedHref: tabHref }: TabRequests['INJECT_PROMPT']['payload'], shouldSend: boolean): Promise<InsertPromptResult> {
    const expectedHref = toConversationHref(tabHref);
    if (!content && attachments.length === 0) {
      return { ok: false, sendAttempted: false, reason: 'No prompt text or attachments were provided.' };
    }
    const expectedInput = adapter.getInputElement();
    const expectedText = expectedInput ? getInputText(expectedInput) : null;
    if (!await ensureSettingsLoaded()) {
      return { ok: false, sendAttempted: false, reason: 'LangQueue couldn\'t load on that page. Try again, or reload it.' };
    }
    const input = adapter.getInputElement();
    if (input !== expectedInput || (input && getInputText(input) !== expectedText)) {
      return { ok: false, sendAttempted: false, reason: 'Your draft changed. Try again.' };
    }
    const mode = settings.insertionMode || 'overwrite';
    const contentWithNL = !content || content.endsWith('\n') ? content || '' : content + '\n';
    return insertComposerPrompt(adapter, coordinator, contentWithNL,
      settings.multimodalEnabled === false ? [] : attachments, mode, shouldSend, expectedHref);
  }

  const requestHandlers: RequestHandlers<TabRequests> = {
    COMPAT_CHECK: async () => ({ ready: Boolean(adapter.getInputElement()) }),
    INJECT_PROMPT: (payload) => handleInsertRequest(payload, false),
    INSERT_AND_SEND_PROMPT: (payload) => handleInsertRequest(payload, true),
    RUN_CHAIN: async ({ steps, expectedHref: tabHref, insertionModeOverride }) => {
      const expectedHref = toConversationHref(tabHref);
      const chainVersion = chainExecutor.getCancellationVersion();
      if (expectedHref !== getConversationHref()) {
        return { ok: false, reason: 'CONVERSATION_CHANGED' };
      }
      const expectedInput = adapter.getInputElement();
      const expectedText = expectedInput ? getInputText(expectedInput) : null;
      if (!await ensureSettingsLoaded()) {
        return { ok: false, reason: 'SETTINGS_UNAVAILABLE' };
      }
      if (chainVersion !== chainExecutor.getCancellationVersion()) {
        return { ok: false, reason: 'CANCELLED' };
      }
      if (expectedHref !== getConversationHref()) {
        return { ok: false, reason: 'CONVERSATION_CHANGED' };
      }
      const input = adapter.getInputElement();
      if (input !== expectedInput || (input && getInputText(input) !== expectedText)) {
        executionPanel.showMessage('Your draft changed. Run the chain again.');
        return { ok: false, reason: 'COMPOSER_CHANGED' };
      }
      if (!isConversationReady()) {
        void chainExecutor.run(steps, settings, insertionModeOverride);
        return { ok: false, reason: 'CONVERSATION_REQUIRED' };
      }
      if (coordinator.isBusy()) {
        return { ok: false, reason: 'COMPOSER_BUSY' };
      }
      void chainExecutor.run(steps, settings, insertionModeOverride);
      return { ok: true };
    },
    CANCEL_CHAIN: async () => {
      chainExecutor.cancel();
    },
  };


  // A site redesign shows first as a chat page with no chat box the adapter recognizes, so that is said once where a bug report can quote it
  setTimeout(() => {
    if (isConversationReady() && !adapter.getInputElement()) {
      console.warn(`[LangQueue] Can't find the chat box on this ${adapter.id} page. The site may have changed; prompts, the queue and chains won't work until LangQueue is updated.`);
    }
  }, 15000);

  const observer = new MutationObserver(() => refreshInput());
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', refreshInput);
  window.addEventListener('hashchange', refreshInput);
  document.addEventListener('input', handleInput, true);
  document.addEventListener('keydown', handleKeydown, true);
  document.addEventListener('focusin', handleFocus, true);
  document.addEventListener('focusout', handleFocusOut, true);
  document.addEventListener('mousedown', handlePointerDown, true);
  chrome.runtime.onMessage.addListener(listenForRequests<TabRequests>(requestHandlers));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') {
      return;
    }
    if (changes.langqueue_settings) {
      settingsVersion += 1;
      settingsLoaded = false;
      settingsRequest = null;
      void ensureSettingsLoaded();
    }
  });

  refreshInput();
  void ensureSettingsLoaded();
}
