// A small stand-in for Foundry 14 with pf2e 8.7.2: a GM and players who share one world.
import { readFileSync } from 'node:fs';
import { El, $, escape, handlebars, parse } from './dom.mjs';
export const ID = 'muertes-simple-knowledge';
export const messages = [], warnings = [], emitted = [], rollCalls = [], writes = [], enriched = [], dialogs = [];
const hooks = new Map(), sockets = [];
const user = (id, isGM) => ({ id, name: id, isGM, active: true, character: null });
export const gm = user('gm', true), gm2 = user('gm2', true), player = user('player', false), other = user('other', false);
const users = [gm, gm2, player, other];
users.get = id => users.find(u => u.id === id);
Object.defineProperty(users, 'activeGM', { get: () => users.find(u => u.isGM && u.active) ?? null });
export const actors = [];
actors.get = id => actors.find(a => a.id === id);

export const settings = new Map(), defs = new Map();
let failNext = false; export const failNextSave = () => { failNext = true; };
globalThis.game = {
  user: gm, users, actors, release: { generation: 14 }, system: { id: 'pf2e' }, i18n: { localize: s => s },
  modules: new Map([[ID, { version: 'test' }]]),
  // pf2e: game.pf2e.system.sluggify
  pf2e: { system: { sluggify: t => String(t).replace(/(\p{Ll})(\p{Lu})/gu, '$1-$2').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}-]+/gu, ' ').trim().replace(/[-\s]+/g, '-') } },
  socket: { on: (_, f) => sockets.push(f), emit: (_, m) => emitted.push(structuredClone(m)) },
  settings: {
    register: (_m, k, d) => defs.set(k, d),
    get: (_m, k) => { if (!defs.has(k)) throw new Error(`${k} is not a registered game setting`); return structuredClone(settings.has(k) ? settings.get(k) : defs.get(k).default); },
    async set(_m, k, v) {
      if (defs.get(k).scope === 'world' && !game.user.isGM) throw new Error(`User ${game.user.name} lacks permission to update Setting`);
      const sent = structuredClone(v);
      await new Promise(r => setImmediate(r));   // the answer of the server
      if (failNext) { failNext = false; throw new Error('save failed'); }
      settings.set(k, sent); writes.push({ key: k, bytes: JSON.stringify(sent).length });
    },
  },
};
export const receive = (message, sender) => Promise.all(sockets.map(f => f(structuredClone(message), sender.id)));
globalThis.Hooks = { on: (k, f) => hooks.set(k, [...(hooks.get(k) ?? []), f]), once: (k, f) => hooks.set(k, [...(hooks.get(k) ?? []), f]) };
export const call = async (k, ...a) => { let last; for (const f of hooks.get(k) ?? []) last = await f(...a); return last; };
globalThis.CONFIG = { PF2E: { skills: { arcana: { label: 'Arcana' }, society: { label: 'Society' }, religion: { label: 'Religion' } } } };
const note = m => warnings.push(m);
globalThis.ui = { notifications: { warn: note, info: note, error: note } };
globalThis.Handlebars = { registerHelper() {} };
globalThis.HTMLElement = El; globalThis.$ = $;
globalThis.CSS = { escape: s => String(s) };
export const listeners = [];
let connected = false; // after the module files are loaded, Foundry opens its socket
globalThis.window = { addEventListener: (type, fn) => listeners.push({ type, fn, early: !connected }) };
globalThis.document = { body: new El('body'), activeElement: null, createElement: t => new El(t), querySelector: () => null };
globalThis.canvas = { tokens: { controlled: [] } };

const merge = (a, b) => { const out = { ...a }; for (const [k, v] of Object.entries(b ?? {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k], v) : v; return out; };
const template = p => readFileSync(new URL(`../${p.split(`${ID}/`)[1]}`, import.meta.url), 'utf8');
const renderTemplate = async (p, d) => handlebars(template(p), d);
class ApplicationV2 {
  static DEFAULT_OPTIONS = {};
  constructor(options = {}) { this.options = options; this.rendered = false; this.renders = 0; }
  bringToFront() {} _onRender() {}
  async render(options) {
    const force = options === true || options?.force;
    if (!this.rendered && !force) return this;
    const html = await renderTemplate(this.constructor.PARTS.main.template, await this._prepareContext({}));
    this.element ??= new El('div');
    const keep = (this.constructor.PARTS.main.scrollable ?? []).map(s => [s, this.element.querySelector(s)?.scrollTop ?? 0]);
    this.element.replaceChildren(...parse(html));    // Foundry replaces the part, so scroll position and focus go
    if (document.activeElement && !document.activeElement.closest('body')) document.activeElement = null;
    for (const [s, top] of keep) { const el = this.element.querySelector(s); if (el) el.scrollTop = top; }
    this.rendered = true; this.renders++; this._onRender({}, {}); return this;
  }
}
let answer = true; export const answerDialogs = a => { answer = a; };
class DialogV2 {
  constructor(options) { this.options = options; dialogs.push(this); }
  async render() { this.element = new El('div'); this.element.replaceChildren(...parse(`${this.options.content}<button type="submit" data-action="close">Close</button>`)); return this; }
  static async confirm() { return typeof answer === 'function' ? answer() : answer; }
}
globalThis.foundry = {
  utils: { deepClone: structuredClone, mergeObject: merge, escapeHTML: escape },
  applications: {
    handlebars: { renderTemplate },
    ux: { TextEditor: { implementation: { enrichHTML: async t => { enriched.push(t); return t; } } } },
    api: { HandlebarsApplicationMixin: B => B, ApplicationV2, DialogV2 },
  },
};
globalThis.ChatMessage = { getSpeaker: ({ actor } = {}) => ({ alias: actor?.name }), async create(d) { const m = { ...structuredClone(d), author: game.user }; messages.push(m); return m; } };
/** Foundry builds the message on every client and then calls this hook. */
export async function show(message) { const li = new El('li', { class: 'chat-message' }); li.replaceChildren(...parse(message.content)); await call('renderChatMessageHTML', message, li, {}); return li; }

const MODES = ['public', 'gm', 'blind', 'self', 'ic'];
let dice = []; export const nextDice = (...d) => { dice = d; };
export function actor(name, { owner = player, type = 'character', mod = 10, skills = [], adjust = 0 } = {}) {
  const stat = slug => ({ slug, async roll(o) {
    const thrown = [dice.shift() ?? 10].flat(), kept = thrown.at(-1), total = kept + mod, dc = o.dc.value;
    // pf2e reads messageMode only. A name it does not know means the user's own default, here public.
    rollCalls.push({ actor: name, slug, dc, mode: MODES.includes(o.messageMode) ? o.messageMode : 'public', card: o.createMessage ?? true });
    await null;
    let degree = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1; if (kept === 20) degree++; if (kept === 1) degree--;
    return { total, terms: [], degreeOfSuccess: Math.min(3, Math.max(0, degree + adjust)) };
  } });
  const table = Object.fromEntries(['arcana', 'society', 'religion', ...skills].map(s => [s, stat(s)]));
  const a = { id: name, uuid: `Actor.${name}`, name, type, skills: table, perception: stat('perception'), saves: { will: stat('will') },
    get isOwner() { return game.user.isGM || game.user === owner; }, getStatistic: s => table[s] ?? null };
  actors.push(a); return a;
}

export const check = (id, patch = {}) => ({ id, skill: { type: 'skill', slug: 'arcana' }, dc: 20, sort: 100, checkSettings: { showToPlayers: true }, ...patch });
export const entry = (id, patch = {}) => ({ id, title: id, descriptionHtml: `about ${id}`, sort: 100, encounterSettings: { showToPlayers: true }, checks: [check('c1')],
  results: { criticalSuccessHtml: 'CRIT', successHtml: 'TRUE', failureHtml: 'NOTHING', criticalFailureHtml: 'FALSE' }, ...patch });
export const tab = (id, patch = {}) => ({ id, name: id, title: '', sort: 100, tabSettings: { showToPlayers: true, dcAdjust: 0 }, encounters: [entry('e1')], ...patch });

await import('../scripts/init.js');
connected = true;
await call('init');
export const storage = await import('../scripts/utils/storage.js');
export const rolls = await import('../scripts/chat/roll-utils.js');
const { MSKApp } = await import('../scripts/app/msk-app.js');
export const world = () => settings.get('worldState');
export async function as(who, fn) { const before = game.user; game.user = who; try { return await fn(); } finally { game.user = before; } }
/** The real start of the module, once for all tests. */
export async function ready(who = gm) { await as(who, () => call('ready')); }

export async function reset(...tabs) {
  game.user = gm; for (const u of users) { u.active = true; u.character = null; }
  for (const l of [messages, warnings, emitted, rollCalls, writes, enriched, dialogs, actors]) l.length = 0;
  settings.clear(); dice = []; answer = true; failNext = false; canvas.tokens.controlled = []; document.activeElement = null; game.msk = {};
  settings.set('worldState', storage.ensureMigratedState({ schemaVersion: 2, uiState: { lastTabId: tabs[0]?.id ?? null, lastEncounterIdByTab: {}, tabsCollapsed: false }, tabs: structuredClone(tabs) }));
  delete settings.get('worldState').__didMigrate;
}
/** An open window of the current user. */
export async function open() {
  const app = new MSKApp(); game.msk.app = app; await app.openForCurrentUser({ focus: false, forced: true }); await settle();
  app.$ = sel => app.element.querySelector(sel);
  app.click = async (action, more = '') => { await app.$(`[data-action="${action}"]${more}`).fire('click'); await settle(); };
  app.type = async (sel, value, event = 'input') => { const el = app.$(sel); el.value = value; await el.fire(event); };
  return app;
}
export const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
export const wait = ms => new Promise(r => setTimeout(r, ms));
export const roll = (a, { e = 0, c = 0, source = 'app' } = {}) => { const state = world(), t = state.tabs[0], enc = t.encounters[e]; return rolls.runKnowledgeCheck({ state, tab: t, enc, chk: enc.checks[c], actor: a, source }); };
