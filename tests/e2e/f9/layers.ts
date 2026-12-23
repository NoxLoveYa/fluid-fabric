// Keeps every scene that three.js makes, so that the page can hide a layer. Import this before the stage.

import type { Scene } from 'three/webgpu';

export const scenes: Scene[] = [];
const devtools = new EventTarget();
devtools.addEventListener('observe', (event) => {
  const { detail } = event as CustomEvent<Scene & { readonly isScene?: boolean }>;
  if (detail.isScene) scenes.push(detail);
});
Object.assign(window, { __THREE_DEVTOOLS__: devtools });
