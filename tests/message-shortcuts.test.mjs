import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(resolve('package.json'));
const ts = require('typescript');

function compile(path) {
  return ts.transpileModule(readFileSync(resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

class Element { closest() { return null; } }
class Input extends Element { value = ''; }
class Editable extends Element {
  text = '';
  closest() { return this; }
}

// Runs the real controller and key matching with every other part replaced, so only the decision to jump is under test
async function createController(settings, platform = 'MacIntel') {
  const events = {};
  const jumps = [];
  const keyCombo = {};
  vm.runInNewContext(compile('src/library/key_combo.ts'), { exports: keyCombo });
  const dependencies = {
    './prompt_editor/prompt_editor': { createPromptEditor: () => ({}) },
    './shortcut_suggestions': { createShortcutSuggestions: () => ({ isOpen: () => false, hide() {} }) },
    './execution/queue': { createQueue: () => ({}) },
    './execution/chain_executor': { createChainExecutor: () => ({}) },
    './execution/status_panel': { createQueuePanel: () => ({ showMessage() {} }) },
    './execution/step_execution': { toConversationHref: href => href, getConversationHref: () => 'https://chatgpt.com/c/one', createExecutionCoordinator: () => ({}) },
    './library_requests': { getSettings: async () => settings },
    './page_tweaks': { applyTweaks() {} },
    './composer/composer_text': { getInputText: element => element.text ?? element.value ?? '' },
    './message_navigation': { jumpToMessage(_adapter, direction) { jumps.push(direction); return true; } },
    '../library/key_combo': keyCombo,
    '../messaging/requests': { listenForRequests: () => () => {} },
  };
  const exports = {};
  vm.runInNewContext(compile('src/content/controller.ts'), {
    exports, Error, navigator: { platform },
    HTMLElement: Element, HTMLInputElement: Input, HTMLTextAreaElement: Input, HTMLSelectElement: class {},
    document: { documentElement: {}, addEventListener(name, callback) { events[name] = callback; } },
    window: { addEventListener() {} }, setTimeout() {}, MutationObserver: class { observe() {} },
    chrome: { runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } }, storage: { onChanged: { addListener() {} } } },
    require: name => dependencies[name] || {},
  });
  exports.initController({ id: 'chatgpt', getInputElement: () => null, isGenerating: () => false });
  await new Promise(resolve => setImmediate(resolve));
  function press(key, values = {}) {
    const event = { isTrusted: true, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: new Element(), prevented: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {}, ...values };
    events.keydown(event);
    return event.prevented;
  }
  return { jumps, press };
}

test('Command with an arrow jumps between messages by default on a Mac', async () => {
  const { jumps, press } = await createController({});
  assert.equal(press('ArrowUp', { metaKey: true }), true);
  assert.equal(press('ArrowDown', { metaKey: true }), true);
  assert.deepEqual(jumps, ['previous', 'next']);
  assert.equal(press('ArrowDown'), false);
  assert.equal(press('ArrowDown', { ctrlKey: true }), false);
  assert.equal(jumps.length, 2);
});

test('Ctrl with an arrow is the default away from a Mac', async () => {
  const { jumps, press } = await createController({}, 'Win32');
  press('ArrowDown', { metaKey: true });
  press('ArrowDown', { ctrlKey: true });
  assert.deepEqual(jumps, ['next']);
});

test('the keys stay with a text box that holds text and jump from an empty one', async () => {
  const { jumps, press } = await createController({});
  const editor = new Editable();
  const field = new Input();
  assert.equal(press('ArrowUp', { metaKey: true, target: editor }), true);
  assert.equal(press('ArrowUp', { metaKey: true, target: field }), true);
  editor.text = 'a draft';
  field.value = 'a draft';
  assert.equal(press('ArrowUp', { metaKey: true, target: editor }), false);
  assert.equal(press('ArrowUp', { metaKey: true, target: field }), false);
  assert.equal(jumps.length, 2);
});

test('saved shortcuts replace the defaults, and an empty one is off', async () => {
  const { jumps, press } = await createController({ shortcuts: { previousMessage: 'Alt+K', nextMessage: '' } });
  press('ArrowUp', { metaKey: true });
  press('ArrowDown', { metaKey: true });
  assert.deepEqual(jumps, []);
  press('k', { altKey: true });
  assert.deepEqual(jumps, ['previous']);
});

test('a held key, an untrusted key, and an input-method key do not jump', async () => {
  const { jumps, press } = await createController({});
  press('ArrowDown', { metaKey: true, repeat: true });
  press('ArrowDown', { metaKey: true, isTrusted: false });
  press('ArrowDown', { metaKey: true, isComposing: true });
  assert.deepEqual(jumps, []);
});
