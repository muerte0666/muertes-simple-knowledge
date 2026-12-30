// Just enough HTML, Handlebars and jQuery to run the module's real templates and listeners in Node.
const VOID = new Set(['input', 'br', 'img', 'hr']);
const unescape = s => s.replace(/&(lt|gt|quot|#x27|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#x27': "'", amp: '&' })[e]);
export const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]);
const camel = s => s.replace(/-(\w)/g, (_, c) => c.toUpperCase()), kebab = s => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);

export class El {
  constructor(tag = 'div', attrs = {}) {
    Object.assign(this, { tagName: tag.toUpperCase(), attrs, childNodes: [], parentElement: null, listeners: [], style: {}, scrollTop: 0, disabled: false });
    this.dataset = new Proxy({}, { get: (_, k) => attrs[`data-${kebab(k)}`], set: (_, k, v) => { attrs[`data-${kebab(k)}`] = String(v); return true; } });
    const list = () => (attrs.class ?? '').split(/\s+/).filter(Boolean);
    this.classList = { contains: c => list().includes(c), add: (...c) => { attrs.class = [...new Set([...list(), ...c])].join(' '); },
      toggle: (c, on = !list().includes(c)) => { attrs.class = list().filter(x => x !== c).concat(on ? c : []).join(' '); } };
    this.value = attrs.value ?? ''; this.checked = 'checked' in attrs;
  }
  get className() { return this.attrs.class ?? ''; } set className(v) { this.attrs.class = v; }
  get children() { return this.childNodes.filter(n => n instanceof El); }
  get textContent() { return this.childNodes.map(n => (n instanceof El ? n.textContent : n)).join(''); }
  set textContent(v) { this.childNodes = [String(v)]; }
  set innerHTML(v) { this.replaceChildren(...parse(v)); }
  getAttribute(n) { return this.attrs[n] ?? null; } setAttribute(n, v) { this.attrs[n] = String(v); }
  append(...nodes) { for (const n of nodes) { if (n instanceof El) n.parentElement = this; this.childNodes.push(n); } }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  contains(el) { let e = el; while (e && e !== this) e = e.parentElement; return Boolean(e); }
  remove() { const p = this.parentElement; if (p) p.childNodes = p.childNodes.filter(n => n !== this); this.parentElement = null; }
  matches(sel) { return sel.split(',').some(s => matchChain(this, s.trim().split(/\s+/))); }
  querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { let e = this; while (e && !e.matches(sel)) e = e.parentElement; return e; }
  addEventListener(type, fn, capture = false) { this.listeners.push({ type, fn, capture: Boolean(capture) }); }
  focus() { document.activeElement = this; }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  /** Runs the listeners in the browser's order, and waits for all of them. */
  async fire(type) {
    if (this.disabled && type === 'click') return null;
    const path = []; for (let e = this; e; e = e.parentElement) path.push(e);
    let stopped = false; const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
    const waiting = [];
    for (const [els, capture] of [[[...path].reverse(), true], [path, false]]) for (const e of els) {
      if (stopped) break;
      for (const l of e.listeners) if (l.type === type && l.capture === capture) { event.currentTarget = e; waiting.push(l.fn.call(e, event)); }
    }
    await Promise.all(waiting); return event;
  }
}
function matchChain(el, parts) {
  if (!simple(el, parts.at(-1))) return false;
  if (parts.length === 1) return true;
  for (let p = el.parentElement; p; p = p.parentElement) if (matchChain(p, parts.slice(0, -1))) return true;
  return false;
}
function simple(el, sel) {
  const tag = /^[\w-]+/.exec(sel)?.[0];
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  for (const m of sel.matchAll(/\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    if (m[1] && !el.classList.contains(m[1])) return false;
    if (m[2] && el.attrs.id !== m[2]) return false;
    if (m[3] && (!(m[3] in el.attrs) || (m[4] != null && el.attrs[m[3]] !== m[4]))) return false;
  }
  return true;
}
export function parse(html) {
  const root = new El('root'); let at = root;
  for (const m of String(html).replace(/<!--[^]*?-->/g, '').matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+|<)/g)) {
    if (m[4] != null) { at.append(unescape(m[4])); continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) { let e = at; while (e !== root && e.tagName !== tag.toUpperCase()) e = e.parentElement; if (e !== root) at = e.parentElement; if (tag === 'textarea') e.value = e.textContent; continue; }
    const el = new El(tag, Object.fromEntries([...m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(a => [a[1], unescape(a[2] ?? '')])));
    at.append(el); if (!VOID.has(tag)) at = el;
  }
  for (const c of root.children) c.parentElement = null;
  return root.childNodes;
}

// Handlebars: if, unless, each with a block name, else, else if, eq, or, paths with ../
export function handlebars(source, data) {
  const tokens = source.replace(/\{\{!--[^]*?--\}\}/g, '').split(/(\{\{\{[^}]*\}\}\}|\{\{[^}]*\}\})/);
  const words = s => s.match(/\([^)]*\)|\S+/g) ?? [];
  const value = (expr, scopes) => {
    if (expr.startsWith('(')) { const [fn, ...args] = words(expr.slice(1, -1)); const v = args.map(a => value(a, scopes)); return fn === 'eq' ? v[0] === v[1] : v.some(Boolean); }
    let depth = scopes.length - 1; while (expr.startsWith('../')) { expr = expr.slice(3); depth--; }
    const [first, ...rest] = expr.split('.');
    return rest.reduce((o, k) => o?.[k], scopes[depth][first]);
  };
  const truthy = v => Boolean(v) && !(Array.isArray(v) && !v.length);
  let i = 0;
  const block = scopes => {                       // reads up to the next else or end tag
    const nodes = [];
    while (i < tokens.length) {
      const t = tokens[i++], tag = /^\{\{([^{][^]*)\}\}$/.exec(t)?.[1].trim();
      if (t.startsWith('{{{')) { const e = t.slice(3, -3).trim(); nodes.push(s => String(value(e, s) ?? '')); }
      else if (tag == null) nodes.push(() => t);
      else if (tag.startsWith('else') || tag.startsWith('/')) return { nodes, end: tag };
      else if (tag.startsWith('#')) nodes.push(open(tag.slice(1)));
      else nodes.push(s => escape(value(tag, s)));
    }
    return { nodes, end: '' };
  };
  const run = (nodes, s) => nodes.map(n => n(s)).join('');
  const open = head => {
    const [kind, expr, , name] = words(head); const body = block();
    let other = [];
    if (body.end.startsWith('else if')) other = [open(body.end.slice(5))];
    else if (body.end === 'else') other = block().nodes;
    if (kind === 'each') return s => (value(expr, s) ?? []).map(e => run(body.nodes, [...s, { ...e, [name.replace(/\|/g, '')]: e }])).join('');
    return s => run(truthy(value(expr, s)) === (kind === 'if') ? body.nodes : other, s);
  };
  return run(block().nodes, [data]);
}

export const $ = els => {
  const list = [els].flat().filter(Boolean);
  return Object.assign([...list], {
    find: sel => $(list.flatMap(e => e.querySelectorAll(sel))),
    on(type, fn) { for (const e of list) e.addEventListener(type, ev => { const own = { ...ev, currentTarget: e, preventDefault: () => ev.preventDefault(), stopPropagation: () => ev.stopPropagation() }; return fn.call(e, own); }); return this; },
    val(v) { if (v === undefined) return list[0]?.tagName === 'SELECT' ? (list[0].value || list[0].querySelector('option')?.value) : list[0]?.value; for (const e of list) e.value = v; return this; },
    text(v) { for (const e of list) e.textContent = v; return this; }, attr(k, v) { for (const e of list) e.setAttribute(k, v); return this; },
    prop: k => list[0]?.[k], toggleClass(c, on) { for (const e of list) e.classList.toggle(c, on); return this; },
  });
};
