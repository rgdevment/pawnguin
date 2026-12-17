type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.replace(/^on/, '').toLowerCase(), value);
    else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

export function logo(): HTMLElement {
  const wrap = h('a', { href: '/', class: 'flex items-center gap-2.5', 'aria-label': 'Pawnguin, inicio' });
  wrap.innerHTML =
    '<span class="flex size-10 items-center justify-center rounded-xl bg-accent"><svg width="26" height="26" viewBox="0 0 40 40" aria-hidden="true"><path d="M11 34h19v-3H11z M13 31c0-6 4-9 6-13-3 1-5 0-6-2l7-8c3-1 7 0 9 4 2 5 2 11 0 19z" fill="#fff"/><circle cx="23" cy="12" r="1.6" fill="#c8352a"/></svg></span><span class="font-display text-xl font-bold sm:text-2xl">Pawnguin</span>';
  return wrap;
}

export function header(right?: Node): HTMLElement {
  return h(
    'header',
    { class: 'border-b border-line' },
    h(
      'div',
      { class: 'mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6' },
      logo(),
      right ?? h('p', { class: 'text-sm text-muted' }, 'Juegos de mesa para grupos, sin instalar nada'),
    ),
  );
}
