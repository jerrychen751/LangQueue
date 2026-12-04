import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import * as requests from '../src/messaging/requests.ts';

const require = createRequire(resolve('package.json'));
const ts = require('typescript');

function createFixture(path, dependencies = {}) {
  const nodes = [];
  class Element {
    listeners = new Map();
    children = [];
    style = {};
    dataset = {};
    shadowRoot = null;
    value = '';
    constructor(tag) { this.tagName = tag; nodes.push(this); }
    setAttribute(name, value) { this[name] = value; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.append(child); }
    replaceChildren(...children) { this.children = children; }
    attachShadow({ mode }) {
      const root = new Element('shadow');
      if (mode === 'open') {
        this.shadowRoot = root;
      }
      return root;
    }
    addEventListener(type, listener) { const list = this.listeners.get(type) || []; list.push(listener); this.listeners.set(type, list); }
    dispatch(type, values = {}) {
      for (const listener of this.listeners.get(type) || []) {
        listener({ isTrusted: false, target: this, button: 0, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...values });
      }
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || new Element(selector); }
    querySelectorAll(selector) { return this.children.flatMap(child => [child, ...child.querySelectorAll(selector)]).filter(child => selector.startsWith('.') ? child.className?.split(' ').includes(selector.slice(1)) : child.tagName === selector); }
    getBoundingClientRect() { return { height: 50 }; }
    scrollIntoView() {}
    focus() {}
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  }
  const document = new Element('document');
  document.documentElement = new Element('html');
  document.createElement = tag => new Element(tag);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, document, navigator: { userAgent: 'Mac' }, HTMLElement: Element,
    CSSStyleSheet: class { replaceSync() {} }, setTimeout() {},
    window: { addEventListener() {} }, setTimeout() {}, MutationObserver: class { observe() {} },
    chrome: { runtime: { sendMessage: async () => {}, onMessage: { addListener(listener) { document.receive = listener; } } }, storage: { onChanged: { addListener() {} } } },
    require(name) { return dependencies[name] || {}; },
  });
  return { exports, document, nodes, Element };
}

test('shortcut suggestions hide their shadow root and ignore synthetic selection and edit actions', () => {
  let selected = 0;
  let edited = 0;
  let created = 0;
  const fixture = createFixture('src/content/shortcut_suggestions.ts');
  const shortcutSuggestions = fixture.exports.createShortcutSuggestions({ onSelect() { selected++; }, onEdit() { edited++; }, onCreate() { created++; }, onClose() {} });
  shortcutSuggestions.show({ x: 10, top: 100, bottom: 120 }, [{ kind: 'chain', id: 'chain', title: 'Chain', steps: [{ content: 'private' }] }, { kind: 'prompt', id: 'prompt', title: 'Prompt', content: 'private' }], '');
  assert.equal(fixture.document.documentElement.children[0].shadowRoot, null);
  for (const node of fixture.nodes) { node.dispatch('mousedown'); node.dispatch('click'); }
  assert.deepEqual([selected, edited, created], [0, 0, 0]);
  fixture.nodes.find(node => node.tagName === 'li').dispatch('click', { isTrusted: true });
  assert.equal(selected, 1);
});

test('prompt promptEditor ignores synthetic save, delete, and keyboard shortcuts', async () => {
  let saves = 0;
  let deletes = 0;
  const fixture = createFixture('src/content/prompt_editor/prompt_editor.ts');
  const promptEditor = fixture.exports.createPromptEditor({ onSave() { saves++; return true; }, onDelete() { deletes++; return true; } });
  promptEditor.open({ id: 'prompt', title: 'Prompt', content: 'private' });
  assert.equal(fixture.document.documentElement.children[0].shadowRoot, null);
  for (const node of fixture.nodes) {
    node.dispatch('click');
  }
  fixture.document.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  fixture.document.dispatch('keydown', { key: 'Escape' });
  assert.deepEqual([saves, deletes, promptEditor.isOpen()], [0, 0, true]);
  fixture.nodes.find(node => node.textContent === 'Save').dispatch('click', { isTrusted: true });
  await Promise.resolve();
  assert.equal(saves, 1);
});

test('queue controls ignore synthetic retry, cancellation, and removal', () => {
  let actions = 0;
  const fixture = createFixture('src/content/execution/status_panel.ts');
  fixture.exports.createQueuePanel({
    getSnapshot: () => ({ items: [{ id: 'item', content: 'private' }], status: 'failed', canRetry: true }),
    subscribe(callback) { callback(); }, retry() { actions++; }, cancel() { actions++; }, remove() { actions++; }, clearError() { actions++; },
  }, { getSnapshot: () => ({ totalSteps: 0 }), isRunning: () => false, subscribe() {}, cancel() { actions++; } });
  assert.equal(fixture.document.documentElement.children[0].shadowRoot, null);
  for (const node of fixture.nodes) {
    node.dispatch('click');
  }
  assert.equal(actions, 0);
});

test('queue panel drops a sent prompt from the list while its response runs and offers Send now on the rest', () => {
  let sentNow = null;
  let snapshot = { running: true, status: 'awaiting_response', items: [{ id: 'sent', content: 'already in the chat', sent: true }, { id: 'next', content: 'still waiting', canSendNow: true }] };
  let render;
  const fixture = createFixture('src/content/execution/status_panel.ts');
  fixture.exports.createQueuePanel({
    getSnapshot: () => snapshot, subscribe(callback) { render = callback; callback(); }, sendNow(id) { sentNow = id; }, remove() {}, retry() {}, cancel() {}, clearError() {},
  }, { getSnapshot: () => ({ totalSteps: 0 }), isRunning: () => false, subscribe() {}, cancel() {} });
  const host = fixture.document.documentElement.children[0];
  const list = fixture.nodes.find(node => node.tagName === 'ol');
  assert.deepEqual(list.children.map(row => row.children[0].textContent), ['still waiting']);
  const button = list.children[0].children.find(node => node.className === 'send-now');
  assert.equal(button.title, 'Send now');
  assert.equal(button['aria-label'], 'Send now: still waiting');
  button.dispatch('click');
  assert.equal(sentNow, null);
  button.dispatch('click', { isTrusted: true });
  assert.equal(sentNow, 'next');
  snapshot = { running: true, status: 'awaiting_response', items: [{ id: 'sent', content: 'already in the chat', sent: true }] };
  render();
  assert.equal(list.children.length, 0);
  assert.equal(host.hidden, true);
  // A queue that stopped on a prompt it may have sent still shows it, so the user can clear it
  snapshot = { running: false, status: 'failed', error: 'RESPONSE_TIMEOUT', items: [{ id: 'sent', content: 'already in the chat', sent: true }] };
  render();
  assert.equal(list.children.length, 1);
  assert.equal(host.hidden, false);
});

test('controller ignores synthetic library input and selection but keeps runtime operations available', async () => {
  let selected = 0;
  let searched = 0;
  let inserted = 0;
  const fixture = createFixture('src/content/controller.ts', {
    './prompt_editor/prompt_editor': { createPromptEditor: () => ({}) },
    './shortcut_suggestions': { createShortcutSuggestions: () => ({ isOpen: () => true, getSelected: () => ({}), selectCurrent() { selected++; } }) },
    './execution/queue': { createQueue: () => ({}) },
    './execution/chain_executor': { createChainExecutor: () => ({}) },
    './execution/status_panel': { createQueuePanel: () => ({}) },
    './execution/step_execution': { toConversationHref: href => href, getConversationHref: () => 'https://chatgpt.com/c/one', createExecutionCoordinator: () => ({}) },
    './library_requests': { getSettings: async () => ({}), searchPrompts() { searched++; return []; } },
    './page_tweaks': { applyTweaks() {} },
    './message_navigation': { jumpToMessage: () => false },
    '../library/key_combo': { getDefaultMessageShortcuts: () => ({}), isMacPlatform: () => true, matchesCombo: () => false },
    './composer/composer_text': { getInputText: element => element.value },
    './composer/insert_prompt': { async insertComposerPrompt() { inserted++; return { ok: true }; } },
    '../messaging/requests': requests,
  });
  const input = new fixture.Element('textarea');
  fixture.exports.initController({ getInputElement: () => input, getText: element => element.value });
  fixture.document.dispatch('input', { target: input });
  fixture.document.dispatch('keydown', { key: 'Enter', target: input });
  assert.deepEqual([selected, searched], [0, 0]);
  fixture.document.dispatch('keydown', { key: 'Enter', target: input, isTrusted: true });
  assert.equal(selected, 1);
  fixture.document.receive({ type: 'INJECT_PROMPT', payload: { content: 'prompt', expectedHref: 'https://chatgpt.com/c/one' } }, {}, () => {});
  await Promise.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inserted, 1);
});

test('shortcut list keys stop at the list, and Enter with no match or a modifier stays with the editor', async () => {
  let selected = 0;
  let hidden = 0;
  let suggestion = {};
  const fixture = createFixture('src/content/controller.ts', {
    './prompt_editor/prompt_editor': { createPromptEditor: () => ({}) },
    './shortcut_suggestions': { createShortcutSuggestions: () => ({ isOpen: () => true, getSelected: () => suggestion, selectCurrent() { selected++; }, hide() { hidden++; } }) },
    './execution/queue': { createQueue: () => ({}) },
    './execution/chain_executor': { createChainExecutor: () => ({}) },
    './execution/status_panel': { createQueuePanel: () => ({}) },
    './execution/step_execution': { toConversationHref: href => href, getConversationHref: () => 'https://chatgpt.com/c/one', createExecutionCoordinator: () => ({}) },
    './library_requests': { getSettings: async () => ({}), searchPrompts: () => [] },
    './page_tweaks': { applyTweaks() {} },
    './message_navigation': { jumpToMessage: () => false },
    '../library/key_combo': { getDefaultMessageShortcuts: () => ({}), isMacPlatform: () => true, matchesCombo: () => false },
    './composer/composer_text': { getInputText: element => element.value },
    './composer/insert_prompt': { async insertComposerPrompt() { return { ok: true }; } },
    '../messaging/requests': requests,
  });
  const input = new fixture.Element('textarea');
  fixture.exports.initController({ getInputElement: () => input, isGenerating: () => false });
  let stopped = 0;
  const dispatchKeydown = values => fixture.document.dispatch('keydown', { key: 'Enter', target: input, isTrusted: true, stopImmediatePropagation() { stopped++; }, ...values });
  dispatchKeydown({});
  assert.deepEqual([selected, stopped], [1, 1]);
  dispatchKeydown({ shiftKey: true });
  dispatchKeydown({ isComposing: true });
  assert.deepEqual([selected, stopped], [1, 1]);
  suggestion = undefined;
  dispatchKeydown({});
  assert.deepEqual([selected, stopped, hidden], [1, 1, 1]);
});

test('prompt promptEditor allows file-only edits and resets attachment state for new prompts', async () => {
  let saves = 0;
  const fixture = createFixture('src/content/prompt_editor/prompt_editor.ts');
  const promptEditor = fixture.exports.createPromptEditor({ onSave() { saves++; return true; }, onDelete() { return true; } });
  promptEditor.open({ id: 'files', title: 'Files', content: '', attachmentCount: 1 });
  const save = fixture.nodes.find(node => node.textContent === 'Save');
  save.dispatch('click', { isTrusted: true });
  await Promise.resolve();
  assert.equal(saves, 1);
  promptEditor.open({ title: 'Empty', content: '' });
  save.dispatch('click', { isTrusted: true });
  await Promise.resolve();
  assert.equal(saves, 1);
});
