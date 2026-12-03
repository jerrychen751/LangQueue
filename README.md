## LangQueue

Tired of syncing the same prompts and workflows across different LLM web applications? LangQueue allows you to save multi-step prompt workflows (local to your device's Chrome extension storage) and access them via shortcut commands similar to utilizing Skills in coding agents.

Supports:
- 3 common LLM websites (more to come in the future): ChatGPT, Claude, and Gemini.
- Multimodal attachments such as PDFs and images.
- Message queueing (may be deprecated soon as queueing is now more widely supported among LLM websites).

Convenience Features:
- Use Cmd/Ctrl + Up and Cmd/Ctrl + Down keys to jump to anchors, which are previous/future messages that were sent in the chat. Customizable via settings.
- Import/Export from skills libraries used with other AI providers such as Claude Code or Codex.

Instructions:
- Inserting Prompts from the Database: Type $ in the chat box to search your saved prompts, then press Tab or click to insert one.
- Editing Prompts or Multi-Step Workflow Chains: Click the extension icon for the popup editor or begin typing in the skill name and edit from the suggestions menu that pops up near your cursor.

Your prompt library and saved attachments are stored locally in your browser. Prompts and attachments used in a chat are handled by the AI service you choose.

Issues, suggestions, or contributions are welcome.

<p align="center">
  <img src="docs/demo.gif" alt="LangQueue prompt library and shortcut menu inserting a saved prompt into ChatGPT." width="900">
</p>

<p align="center">
  <em>Choose a saved prompt from LangQueue's $ shortcut menu and insert it into the ChatGPT composer.</em>
</p>

<p align="center">
  <img alt="LangQueue marquee: your prompts, already saved, on ChatGPT, Gemini, and Claude" src="marketing/store-interface/marquee-1400x560.jpg" />
</p>

<p align="center">
  <img width="32%" alt="Prompt library popup beside a saved prompt card" src="marketing/store-interface/01-library-1280x800.jpg" />
  <img width="32%" alt="Prompt editor with requirements.md attached to a prompt" src="marketing/store-interface/02-attachments-1280x800.jpg" />
  <img width="32%" alt="Prompt chain editor with audit, revise, and verify steps" src="marketing/store-interface/03-chains-1280x800.jpg" />
</p>

### Capabilities

- **Shortcut suggestions**: Type `$` in supported chats to search saved prompts; insert with Tab or click. The suggestions anchor above the input to stay out of the way.
- **Prompt editor**: Edit or delete prompts from the shortcut suggestions in a centered dialog without opening the extension popup.
- **Prompt insertion**: Replaces the entire input with the saved prompt for predictable, clean insertion.
- **Queue while generating**: Press Enter during generation to queue the prompt and auto‑send once the model is idle.
- **Prompt chains**: Run multi‑step sequences with optional delays and auto‑send.
- **Page tweaks**: Optional behavior changes like preventing auto‑scroll on submit.
- **Import from Claude or ChatGPT skills**: Bring skills folders from Claude Code or Codex, plus any Markdown prompt files, into the library from the first‑run page or from Settings. Each `SKILL.md` becomes one prompt titled from its frontmatter `name`.
- **Privacy**: All data stays in local Chrome storage; no external services.

### Supported sites

- ChatGPT (`chat.openai.com`, `chatgpt.com`)
- Claude (`claude.ai`)
- Google Gemini (`gemini.google.com`)

### Tech stack

- TypeScript, React 18, Vite, `@crxjs/vite-plugin`
- Tailwind CSS for popup UI; Shadow DOM for shortcut suggestions and prompt editor isolation
- Chrome Extension Manifest V3, content scripts, service worker background, Chrome storage APIs

### Architecture

LangQueue is content‑script‑first. The in‑page controller handles shortcut trigger detection, shortcut suggestions, the prompt editor, prompt insertion, queueing, chain execution, and page tweaks. The background service worker stays thin and only coordinates storage and messaging. The popup is a lightweight library surface rather than the primary interaction model.

- Content script: `src/content` (shortcut trigger detection, shortcut suggestions, prompt editor, insertion, queue, chains, tweaks).
- Site adapters: `src/content/adapters` (ChatGPT, Claude, Gemini DOM heuristics and send/generate detection).
- Background: `src/background/index.ts` (settings, prompt search, usage logging, updates/deletes).
- Prompt library: `src/library` (prompt, chain, settings, and attachment storage, plus Markdown prompt file parsing).
- Messaging: `src/messaging` (request types and the send and listen helpers shared by the popup, worker, and content script).
- Popup UI: `src/popup` (library view and minimal settings).
- Onboarding page: `src/onboarding` (first‑run welcome and Markdown import).
