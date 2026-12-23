/** Creates an element. Props are attributes; `false`, null and undefined leave the attribute out. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Record<string, string | number | boolean | null | undefined> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === false || value === null || value === undefined) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  element.append(...children);
  return element;
}

export function svg(viewBox: string, content: string, className = ''): SVGSVGElement {
  const holder = document.createElement('div');
  holder.innerHTML = `<svg viewBox="${viewBox}" fill="none" aria-hidden="true" class="${className}">${content}</svg>`;
  return holder.firstElementChild as SVGSVGElement;
}

let count = 0;
export const uniqueId = (name: string) => `${name}-${++count}`;
