// Runs the content script's controller as a page script on a mock chat page or a live site, with a stand-in for the extension's messaging
import { initController } from '../src/content/controller';
import { createChatGPTAdapter } from '../src/content/adapters/chatgpt';
import { createClaudeAdapter } from '../src/content/adapters/claude';
import { createGeminiAdapter } from '../src/content/adapters/gemini';

type Listener = (message: unknown, sender: unknown, respond: (response: unknown) => void) => void;
const listeners: Listener[] = [];
const host = globalThis as unknown as Record<string, unknown>;
// A test or a live check can set these before a search to fill the $ menu
const library: { prompts: unknown[]; chains: unknown[] } = { prompts: [], chains: [] };

host.__lqChrome = {
  runtime: {
    sendMessage: async (message: { type?: string }) => {
      if (message?.type === 'GET_SETTINGS') {
        return { ok: true, result: {} };
      }
      if (message?.type === 'PROMPT_SEARCH') {
        return { ok: true, result: library.prompts };
      }
      if (message?.type === 'CHAIN_SEARCH') {
        return { ok: true, result: library.chains };
      }
      return { ok: true, result: null };
    },
    onMessage: { addListener: (listener: Listener) => { listeners.push(listener); } },
  },
  storage: { onChanged: { addListener: () => {} } },
};

const adapter = [createChatGPTAdapter(), createClaudeAdapter(), createGeminiAdapter()].find(entry => entry.matchesAdapterDomain());
if (adapter) {
  initController(adapter);
}

export { adapter, library };

/** Sends the controller a request the popup would send, such as RUN_CHAIN */
export function request(type: string, payload: unknown) {
  return new Promise(resolve => {
    for (const listener of listeners) {
      listener({ type, payload }, {}, resolve);
    }
  });
}
