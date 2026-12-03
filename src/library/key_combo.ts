// A key combination is stored as modifier names and one key joined by `+`, such as `Meta+ArrowUp`. An empty string turns a shortcut off.

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'OS', 'AltGraph', 'CapsLock', 'Fn']);

// A lone letter would fire while the user reads with the page focused, so a recorded combination needs a modifier unless its key is a function key
export function comboFromEvent(event: KeyEventLike): string | null {
  if (!event.key || MODIFIER_KEYS.has(event.key) || event.key === 'Dead' || event.key === 'Unidentified') {
    return null;
  }
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const modifiers = [event.metaKey && 'Meta', event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift'].filter(Boolean);
  const needsNoModifier = /^F\d{1,2}$/.test(key);
  if (!needsNoModifier && !event.metaKey && !event.ctrlKey && !event.altKey) {
    return null;
  }
  return [...modifiers, key === ' ' ? 'Space' : key].join('+');
}

export function matchesCombo(event: KeyEventLike, combo: string | undefined): boolean {
  if (!combo) {
    return false;
  }
  const parts = combo.split('+');
  const key = parts.pop();
  const pressed = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return pressed === key
    && event.metaKey === parts.includes('Meta')
    && event.ctrlKey === parts.includes('Ctrl')
    && event.altKey === parts.includes('Alt')
    && event.shiftKey === parts.includes('Shift');
}

const MAC_SYMBOLS: Record<string, string> = { Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
const KEY_SYMBOLS: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

export function formatCombo(combo: string | undefined, isMac: boolean): string {
  if (!combo) {
    return 'Off';
  }
  return combo.split('+').map(part => (isMac ? MAC_SYMBOLS[part] : part === 'Meta' ? 'Win' : undefined) ?? KEY_SYMBOLS[part] ?? part).join(isMac ? ' ' : ' + ');
}

export function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

export function getDefaultMessageShortcuts(isMac: boolean): { previousMessage: string; nextMessage: string } {
  const modifier = isMac ? 'Meta' : 'Ctrl';
  return { previousMessage: `${modifier}+ArrowUp`, nextMessage: `${modifier}+ArrowDown` };
}
