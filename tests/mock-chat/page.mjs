// A stand-in for each chat site, built from the parts of the real pages the adapters rely on. A test drives it through `window.mock`.

export const MOCK_URLS = {
  chatgpt: 'https://chatgpt.com/c/11111111-2222-4333-8444-555555555555',
  claude: 'https://claude.ai/chat/11111111-2222-4333-8444-555555555555',
  gemini: 'https://gemini.google.com/app/1a2b3c4d5e6f7a8b',
};

const COMPOSERS = {
  chatgpt: `<form data-chatgpt-composer="" class="composer">
    <div id="prompt-textarea" class="ProseMirror" contenteditable="true" role="textbox" data-composer><p><br></p></div>
    <button type="button" id="composer-submit-button" data-testid="send-button" aria-label="Send message" data-send>Send</button>
    <button type="button" data-testid="stop-button" aria-label="Stop streaming" data-stop>Stop</button>
  </form>`,
  claude: `<div data-cds="ChatComposer" class="composer">
    <div data-testid="chat-input" class="tiptap ProseMirror" contenteditable="true" role="textbox" data-composer><p><br></p></div>
    <button type="button" aria-label="Send message" data-send>Send</button>
    <button type="button" aria-label="Stop response" data-testid="chat-input-stop" data-stop>Stop</button>
  </div>`,
  gemini: `<input-area-v2 class="composer">
    <rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt for Gemini" data-composer><p><br></p></div></rich-textarea>
    <button type="button" class="send-button" aria-label="Send message" data-send>Send</button>
  </input-area-v2>`,
};

// Runs in the page. Kept as source text so the mock needs no build step.
function behave(site) {
  const composer = document.querySelector('[data-composer]');
  const send = document.querySelector('[data-send]');
  const stop = document.querySelector('[data-stop]');
  const thread = document.querySelector('#thread');
  const scroller = document.querySelector('#scroller');
  const mock = { site, sent: [], stops: 0, generating: false, responses: 0 };
  window.mock = mock;

  function addMessage(role, text) {
    let node;
    if (site === 'chatgpt') {
      node = document.createElement('article');
      node.innerHTML = `<h4 data-conversation-role="${role}"></h4><div class="text"></div>`;
    } else if (site === 'claude') {
      node = document.createElement('div');
      node.setAttribute('data-testid', role === 'user' ? 'user-message' : 'assistant-message');
      node.innerHTML = '<div class="text"></div>';
    } else {
      node = document.createElement(role === 'user' ? 'user-query' : 'model-response');
      node.innerHTML = '<div class="text"></div>';
    }
    node.classList.add('message');
    node.querySelector('.text').textContent = text;
    thread.append(node);
    scroller.scrollTop = scroller.scrollHeight;
    return node;
  }

  let busy = null;
  function render() {
    const draft = composer.innerText.trim().length > 0;
    if (site === 'gemini') {
      // Gemini's one button turns into Stop for the whole response, draft or not
      send.classList.toggle('stop', mock.generating);
      send.setAttribute('aria-label', mock.generating ? 'Stop response' : 'Send message');
      send.disabled = !mock.generating && !draft;
      return;
    }
    // ChatGPT and Claude put Send back over a draft typed during a response
    // The real pages take Stop out of the document when no response runs, and Claude's adapter relies on that
    if (!mock.generating || draft) {
      stop.remove();
    } else {
      send.after(stop);
    }
    send.hidden = mock.generating && !draft;
    send.disabled = !draft;
  }

  function startResponse() {
    mock.generating = true;
    busy = addMessage('assistant', '');
    if (site === 'chatgpt') {
      busy.setAttribute('data-talvt-turn-state', 'in_progress');
    } else if (site === 'claude') {
      busy.setAttribute('data-is-streaming', 'true');
    }
    render();
  }

  function submit() {
    const text = composer.innerText.trim();
    if (!text) {
      return;
    }
    mock.sent.push(text);
    addMessage('user', text);
    composer.innerHTML = '<p><br></p>';
    if (!mock.generating) {
      startResponse();
    }
    render();
  }

  mock.finish = (text = 'Done.') => {
    if (!mock.generating) {
      return;
    }
    mock.generating = false;
    mock.responses += 1;
    busy.querySelector('.text').textContent = text;
    busy.removeAttribute('data-talvt-turn-state');
    busy.removeAttribute('data-is-streaming');
    busy = null;
    render();
  };
  // Fills the chat with finished turns so there is something to scroll through
  mock.seed = (turns) => {
    for (let index = 0; index < turns; index++) {
      addMessage('user', `Question ${index + 1}`);
      addMessage('assistant', `Answer ${index + 1}`).style.minHeight = '700px';
    }
  };
  // Claude opens an artifact beside the chat and adds it to the address without leaving the chat
  mock.openArtifact = (id) => {
    history.replaceState(null, '', `${location.pathname}?artifact=${id}`);
    let pane = document.querySelector('#artifact');
    if (!pane) {
      pane = document.createElement('aside');
      pane.id = 'artifact';
      document.body.append(pane);
    }
    pane.textContent = `Artifact ${id}`;
    history.replaceState(null, '', `${location.pathname}?artifact=${id}#${id.slice(0, 4)}`);
  };
  // ChatGPT shows some responses as a writing block, an editable text box above the composer
  mock.addWritingBlock = (text) => {
    const block = document.createElement('div');
    block.className = 'ProseMirror writing-block';
    block.setAttribute('contenteditable', 'true');
    block.setAttribute('role', 'textbox');
    block.innerHTML = '<p></p>';
    block.firstChild.textContent = text;
    thread.append(block);
  };

  composer.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.defaultPrevented) {
      event.preventDefault();
      // Gemini ignores Enter while it responds; the other two take the prompt
      if (site !== 'gemini' || !mock.generating) {
        submit();
      }
    }
  });
  composer.addEventListener('input', render);
  new MutationObserver(render).observe(composer, { childList: true, subtree: true, characterData: true });
  send.addEventListener('click', () => {
    if (site === 'gemini' && mock.generating) {
      mock.stops += 1;
      mock.finish('Stopped.');
      return;
    }
    submit();
  });
  stop?.addEventListener('click', () => {
    mock.stops += 1;
    mock.finish('Stopped.');
  });
  render();
}

export function mockChatPage(site) {
  const scroller = site === 'gemini' ? 'infinite-scroller' : 'div';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Mock ${site}</title>
<style>
  html, body { margin: 0; height: 100%; font: 14px/1.4 sans-serif; }
  body { display: flex; flex-direction: column; }
  #scroller { display: block; flex: 1; min-height: 0; overflow-y: auto; }
  .message { display: block; padding: 12px 16px; border-bottom: 1px solid #ddd; }
  .composer { display: flex; gap: 8px; padding: 12px; border-top: 1px solid #999; }
  [data-composer] { display: block; flex: 1; min-height: 24px; border: 1px solid #999; padding: 6px; }
  [data-composer] p { margin: 0; }
  rich-textarea { display: block; flex: 1; }
  #artifact { position: fixed; top: 0; right: 0; width: 240px; height: 120px; background: #eef; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<${scroller} id="scroller" class="chat-history"><div id="thread"></div></${scroller}>
${COMPOSERS[site]}
<script>(${behave.toString()})(${JSON.stringify(site)});</script>
</body>
</html>`;
}
