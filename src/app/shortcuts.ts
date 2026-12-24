// One key for each action. Part F6 adds D, P and V with `addShortcuts`.

/** Keys as they are printed, in lower case. Digits also work on layouts where they need Shift. */
export type Shortcuts = Readonly<Record<string, () => void>>;

const REPEATING = new Set(['[', ']']);
/** Controls that need Space and the arrows for themselves while the keyboard has brought the focus to them. */
const USES_SPACE = 'button, summary, a, [role="radio"]';
const TEXT_FIELD = 'input:not([type="range"]), textarea, [contenteditable]';

export function addShortcuts(shortcuts: Shortcuts): void {
  addEventListener('keydown', (event) => {
    // A stopped app takes no commands, and neither does the page behind an open window.
    if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
    const key = nameOf(event);
    const action = Object.hasOwn(shortcuts, key) ? shortcuts[key] : undefined;
    if (!action) return;
    // AltGr counts as Ctrl and Alt, and some layouts need it for the brackets.
    if (!REPEATING.has(key) && (event.ctrlKey || event.metaKey || event.altKey)) return;
    if (event.repeat && !REPEATING.has(key)) return;
    const focused = document.activeElement;
    if (focused?.matches(TEXT_FIELD)) return;
    if (key === ' ' && focused?.matches(USES_SPACE)) return;
    event.preventDefault();
    action();
  });
}

function nameOf({ key, code }: KeyboardEvent): string {
  const digit = /^Digit(\d)$/.exec(code)?.[1];
  // With AltGr a digit key writes another character, such as a bracket.
  if (digit !== undefined && key !== '[' && key !== ']') return digit;
  if (code === 'BracketLeft') return '[';
  if (code === 'BracketRight') return ']';
  return key.toLowerCase();
}
