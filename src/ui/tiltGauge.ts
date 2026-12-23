// A plumb line that shows where down is, while gravity is tilted or about to be.

import type { AppState } from '../app/appState';
import type { SettingsStore } from '../app/settingsStore';
import type { Vec3 } from '../contracts/simulation';
import { el, svg } from './dom';

const LINE = 15;

export function createTiltGauge(store: SettingsStore, state: AppState) {
  const dial = svg('-24 -24 48 48', '<circle r="21" opacity=".25"/><path d="M0-24v4M0 24v-4M-24 0h4M24 0h-4" opacity=".5"/>'
    + '<line class="line"/><circle class="solid weight"/><circle class="solid" r="1.5"/>', 'dial');
  const line = dial.querySelector('.line')!;
  const weight = dial.querySelector('.weight')!;
  const text = el('span', { class: 'degrees' });
  const level = el('button', { type: 'button', class: 'text-button' }, 'Level');
  level.addEventListener('click', () => store.patch({ 'world.tiltX': 0, 'world.tiltZ': 0 }));
  const element = el('div', { class: 'gauge surface', role: 'group', 'aria-label': 'Tilt' }, dial, text, level);
  let shown = false;

  const show = () => {
    const [forward, sideways] = [store.values['world.tiltX'], store.values['world.tiltZ']];
    const tilted = forward !== 0 || sideways !== 0;
    shown = tilted || state.values.tool === 'tilt';
    element.classList.toggle('gone', !shown);
    element.inert = !shown;
    level.setAttribute('aria-disabled', String(!tilted));
    text.textContent = tilted ? `Forward ${forward}°, sideways ${sideways}°` : 'Drag the scene to tilt it';
  };
  store.subscribe((changed) => (changed.has('world.tiltX') || changed.has('world.tiltZ')) && show());
  state.watch(show);

  return {
    element,
    /** The weight grows as it swings toward the viewer. */
    frame([right, up, toward]: Vec3): void {
      if (!shown) return;
      const [x, y] = [right * LINE, -up * LINE];
      line.setAttribute('x2', x.toFixed(2));
      line.setAttribute('y2', y.toFixed(2));
      weight.setAttribute('cx', x.toFixed(2));
      weight.setAttribute('cy', y.toFixed(2));
      weight.setAttribute('r', (3.6 + 1.6 * toward).toFixed(2));
    },
  };
}
