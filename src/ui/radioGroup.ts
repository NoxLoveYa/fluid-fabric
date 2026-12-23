// One choice out of several, with the keyboard behaviour of native radio buttons.

import { el } from './dom';

export interface RadioOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly content: readonly (Node | string)[];
  /** The key that chooses it from anywhere, for screen readers. */
  readonly shortcut?: string | undefined;
}
export interface RadioGroup<T extends string> {
  readonly element: HTMLElement;
  show(value: T): void;
}

interface Parts<T extends string> {
  readonly label: string;
  readonly className: string;
  readonly options: readonly RadioOption<T>[];
  readonly onSelect: (value: T) => void;
  /** The arrow keys only mark an option, and the choice is made when the key goes up. */
  readonly onRelease?: boolean;
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function radioGroup<T extends string>({ label, className, options, onSelect, onRelease }: Parts<T>): RadioGroup<T> {
  const buttons = options.map(({ value, label: name, content, shortcut }) => el('button', {
    type: 'button', role: 'radio', 'aria-label': name, 'data-value': value, 'aria-keyshortcuts': shortcut,
  }, ...content));
  const element = el('div', { role: 'radiogroup', 'aria-label': label, class: className }, ...buttons);
  let waiting: T | null = null;

  function show(value: T): void {
    // Without a chosen option the first one still has to be reachable with Tab.
    const chosen = Math.max(0, options.findIndex((option) => option.value === value));
    buttons.forEach((button, i) => {
      button.setAttribute('aria-checked', String(options[i]!.value === value));
      button.tabIndex = i === chosen ? 0 : -1;
    });
  }
  function commit(): void {
    if (waiting === null) return;
    const value = waiting;
    waiting = null;
    onSelect(value);
  }

  buttons.forEach((button, i) => button.addEventListener('click', () => {
    waiting = null;
    onSelect(options[i]!.value);
  }));
  element.addEventListener('keydown', (event) => {
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const step = STEPS[event.key];
    if (at < 0 || !step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const next = (at + step + buttons.length) % buttons.length;
    waiting = options[next]!.value;
    show(waiting);
    buttons[next]!.focus();
    if (!onRelease) commit();
  });
  element.addEventListener('keyup', (event) => event.key in STEPS && commit());
  element.addEventListener('focusout', (event) => {
    if (!element.contains(event.relatedTarget as Node | null)) commit();
  });
  return { element, show };
}
