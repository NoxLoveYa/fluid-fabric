// The three kinds of control: number, colour and choice. Each one shows the store and writes to it.

import { choicePatch, defaultOf, snap, type SettingsStore } from '../../app/settingsStore';
import {
  SETTINGS_SCHEMA, type ChoiceDef, type ColorDef, type FluidId, type HexColor, type NumberDef, type SettingKey,
  type SettingsPatch,
} from '../../contracts/settings';
import { el, svg, uniqueId } from '../dom';
import { radioGroup } from '../radioGroup';
import { parseHex, toHex, toHsv, type Hsv } from './colourMath';
import { labelOf, optionLabel, tileLabel, unitOf } from './layout';
import { visualOf } from './visuals';

export interface Control {
  readonly element: HTMLElement;
  /** Shows the value in the store. */
  readonly update: () => void;
}
interface Parts {
  readonly key: SettingKey;
  readonly store: SettingsStore;
  /** What the setting belongs to, for screen readers: "Speed" alone could be anything. */
  readonly context: string;
  readonly drop: (fluid: FluidId) => HTMLCanvasElement;
}

export function createControl(parts: Parts): Control {
  const def = SETTINGS_SCHEMA[parts.key];
  const control = def.kind === 'number' ? numberControl(parts, def)
    : def.kind === 'color' ? colourControl(parts, def)
    : choiceControl(parts, def);
  control.element.dataset.setting = parts.key;
  control.update();
  return control;
}

/** The button at the end of a row. It is there only while the value differs from the default. */
function resetButton({ key, store }: Parts, name: string) {
  const button = el('button', { type: 'button', class: 'row-reset', 'aria-label': `Default for ${name}` },
    svg('0 0 16 16', '<path d="M4 4.500H9.500a3.250 3.250 0 0 1 0 6.500H5"/><path d="M6.200 2 3.700 4.500l2.500 2.500"/>', 'icon'));
  const restore = () => store.patch({ [key]: defaultOf(key, store.values) });
  button.addEventListener('click', () => {
    // The button hides with the default, and would take the focus of the keyboard with it.
    const row = document.activeElement === button ? button.parentElement : null;
    restore();
    row?.querySelector('input')?.focus();
  });
  return {
    button, restore,
    update: () => button.classList.toggle('off', store.values[key] === defaultOf(key, store.values)),
  };
}

function numberControl(parts: Parts, def: NumberDef): Control {
  const { key, store, context } = parts;
  const name = labelOf(key);
  const fullName = `${name}, ${context}`;
  const unit = unitOf(key);
  const digits = Math.max(0, -Math.floor(Math.log10(def.step)));
  const format = (value: number) => value.toFixed(digits) + unit;
  const place = (value: number) => String((value - def.min) / (def.max - def.min));

  const id = uniqueId('range');
  const range = el('input', { type: 'range', id, min: def.min, max: def.max, step: def.step, 'aria-label': fullName });
  const track = el('div', { class: 'track' }, range);
  const field = el('input', {
    type: 'text', class: 'value', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `${fullName}, value`,
  });
  const reset = resetButton(parts, fullName);
  const element = el('div', { class: 'row number' }, el('label', { for: id }, name), track, field, reset.button);

  const write = (value: number) => store.patch({ [key]: snap(def, value) });
  const showPlace = (value: number) => {
    track.style.setProperty('--at', place(value));
    range.setAttribute('aria-valuetext', format(value));
  };
  // A setting that rebuilds the simulation waits until the slider is let go.
  range.addEventListener('input', () => {
    if (def.apply === 'live') write(range.valueAsNumber);
    else {
      showPlace(range.valueAsNumber);
      field.value = format(range.valueAsNumber);
    }
  });
  range.addEventListener('change', () => write(range.valueAsNumber));
  element.addEventListener('dblclick', (event) => event.target !== field && reset.restore());

  const commit = () => {
    const value = Number.parseFloat(field.value.replace(',', '.'));
    if (Number.isFinite(value)) write(value);
    update();
  };
  field.addEventListener('focus', () => field.select());
  field.addEventListener('blur', commit);
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') commit();
    else if (event.key === 'Escape') update();
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      write(store.values[key] as number + (event.key === 'ArrowUp' ? 1 : -1) * def.step * (event.shiftKey ? 10 : 1));
    } else return;
    event.preventDefault();
    event.stopPropagation();
    field.select();
  });

  function update(): void {
    const value = store.values[key] as number;
    range.value = String(value);
    field.value = format(value);
    showPlace(value);
    track.style.setProperty('--default', place(defaultOf(key, store.values) as number));
    reset.update();
  }
  return { element, update };
}

function choiceControl(parts: Parts, def: ChoiceDef<string>): Control {
  const { key, store, context, drop } = parts;
  const name = labelOf(key);
  const { options } = def;
  const picture = (option: string) => (key === 'pour.fluid' ? drop(option as FluidId) : visualOf(key, option));
  const pictures = options.map(picture);
  const illustrated = pictures.some((found) => found !== null);
  const group = radioGroup({
    label: `${name}, ${context}`,
    className: illustrated ? 'tiles' : 'segments',
    options: options.map((option, i) => ({
      value: option, label: optionLabel(option),
      content: [...(pictures[i] ? [pictures[i]] : []), el('span', { class: 'label' }, tileLabel(option))],
    })),
    // The chosen option again would put its own defaults over what was changed since.
    onSelect: (option) => option !== store.values[key] && store.patch(choicePatch(key, option)),
    onRelease: def.apply === 'rebuild',
  });
  group.element.style.setProperty('--count', String(options.length));
  return {
    element: el('div', { class: 'row choice' }, group.element),
    update: () => group.show(store.values[key] as string),
  };
}

function colourControl(parts: Parts, _def: ColorDef): Control {
  const { key, store, context } = parts;
  const name = labelOf(key);
  const fullName = `${name}, ${context}`;
  const pickerId = uniqueId('picker');
  const swatch = el('button', {
    type: 'button', class: 'colour-swatch', 'aria-label': `${fullName}: open the picker`, 'aria-expanded': 'false', 'aria-controls': pickerId,
  });
  const field = el('input', {
    type: 'text', class: 'value hex', spellcheck: 'false', autocomplete: 'off', maxlength: 7, 'aria-label': `${fullName}, hex value`,
  });
  const reset = resetButton(parts, fullName);
  const area = el('div', {
    class: 'colour-area', role: 'slider', tabindex: 0, 'aria-label': `${fullName}, saturation and brightness`,
    'aria-valuemin': 0, 'aria-valuemax': 100,
  }, el('i'));
  const hue = el('input', { type: 'range', class: 'hue', min: 0, max: 359, step: 1, 'aria-label': `${fullName}, hue` });
  const picker = el('div', { class: 'picker', id: pickerId, hidden: true }, area, hue);
  const element = el('div', { class: 'row colour' }, el('span', { class: 'name' }, name), swatch, field, reset.button, picker);

  // Grey has no hue and black no saturation, so the picker remembers where it was.
  let hsv: Hsv = toHsv(store.values[key] as HexColor);
  const write = (next: Hsv) => {
    hsv = next;
    store.patch({ [key]: toHex(hsv) } as SettingsPatch);
    update();
  };
  const within = (value: number) => Math.min(1, Math.max(0, value));

  swatch.addEventListener('click', () => {
    picker.hidden = !picker.hidden;
    swatch.setAttribute('aria-expanded', String(!picker.hidden));
    if (!picker.hidden) picker.scrollIntoView({ block: 'nearest' });
  });
  const pick = (event: PointerEvent) => {
    const { left, top, width, height } = area.getBoundingClientRect();
    write({ h: hsv.h, s: within((event.clientX - left) / width), v: within(1 - (event.clientY - top) / height) });
  };
  area.addEventListener('pointerdown', (event) => {
    area.setPointerCapture(event.pointerId);
    pick(event);
  });
  area.addEventListener('pointermove', (event) => area.hasPointerCapture(event.pointerId) && pick(event));
  area.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const [s, v] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key] ?? [0, 0];
    if (s === 0 && v === 0) return;
    event.preventDefault();
    write({ h: hsv.h, s: within(hsv.s + s!), v: within(hsv.v + v!) });
  });
  hue.addEventListener('input', () => write({ ...hsv, h: hue.valueAsNumber }));

  const commit = () => {
    const colour = parseHex(field.value);
    if (colour) store.patch({ [key]: colour } as SettingsPatch);
    update();
  };
  field.addEventListener('focus', () => field.select());
  field.addEventListener('blur', commit);
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') commit();
    else if (event.key === 'Escape') update();
    else return;
    event.stopPropagation();
    field.select();
  });

  function update(): void {
    const colour = store.values[key] as HexColor;
    if (toHex(hsv) !== colour) hsv = toHsv(colour);
    element.style.setProperty('--colour', colour);
    element.style.setProperty('--hue', `hsl(${hsv.h} 100% 50%)`);
    area.style.setProperty('--s', `${hsv.s * 100}%`);
    area.style.setProperty('--v', `${(1 - hsv.v) * 100}%`);
    const [s, v] = [Math.round(hsv.s * 100), Math.round(hsv.v * 100)];
    area.setAttribute('aria-valuenow', String(s));
    area.setAttribute('aria-valuetext', `Saturation ${s}%, brightness ${v}%`);
    hue.value = String(Math.round(hsv.h));
    if (document.activeElement !== field) field.value = colour;
    reset.update();
  }
  return { element, update };
}
