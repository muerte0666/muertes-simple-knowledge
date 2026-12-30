// Tests for the bugs we fixed. A few guard against breaking something with a fix; they pass on 14.1.12 too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ID, actor, answerDialogs, as, call, check, dialogs, emitted, enriched, entry, failNextSave, gm, gm2, messages, nextDice, open, player, ready, receive, reset, roll, rollCalls, settings, settle, show, storage, listeners, tab, wait, warnings, world, writes } from './foundry.mjs';

await ready();

test('a natural 20 and a natural 1 move the result by one step', async () => {
  for (const [mod, die, text] of [[0, 20, 'CRIT'], [-5, 20, 'TRUE'], [19, 1, 'NOTHING'], [30, 1, 'TRUE']]) {
    await reset(tab('t')); nextDice(die); await roll(actor('Hero', { mod })); assert.match(messages[0].content, new RegExp(text));
  }
});
test('an effect of pf2e that improves the result counts', async () => {
  await reset(tab('t')); await roll(actor('Hero', { mod: 5, adjust: 1 })); assert.match(messages[0].content, /TRUE/);
});
test('a check is rolled as private as the setting says', async () => {
  for (const [setting, mode] of [['publicroll', 'public'], ['gmroll', 'gm'], ['blindroll', 'blind'], ['selfroll', 'self']]) {
    await reset(tab('t')); settings.set('defaultRollMode', setting); await as(player, () => roll(actor('Hero'))); assert.equal(rollCalls[0].mode, mode);
  }
});
const lore = name => tab('t', { encounters: [entry('e', { checks: [check('c', { skill: { type: 'lore', name } })] })] });
test('a Lore is not mixed up with the skill of the same name', async () => {
  await reset(lore('Society')); await roll(actor('Hero', { skills: ['society-lore'] })); assert.equal(rollCalls[0].slug, 'society-lore');
  await reset(lore('Society')); await roll(actor('Hero')); assert.equal(rollCalls.length, 0);
});
test('a Lore with an apostrophe or an accent is found', async () => {
  await reset(lore("Dragon's Hoard")); await roll(actor('Hero', { skills: ['dragons-hoard-lore'] })); assert.equal(rollCalls.length, 1);
  await reset(lore('Café Lore')); await roll(actor('Hero', { skills: ['café-lore'] })); assert.equal(rollCalls.length, 1);
});
test('an unnamed Lore does not stand in for every other', async () => {
  await reset(lore('Ruins')); await roll(actor('Hero', { skills: ['lore'] })); assert.equal(rollCalls.length, 0); assert.match(warnings[0], /statistic/);
});
test('the result card names the Lore like the button does', async () => {
  for (const [name, title] of [['Ruins Lore', 'e — Ruins Lore<'], ['Ruins', 'e — Ruins Lore<'], ['Lore', 'e — Lore<']]) {
    await reset(lore(name)); await roll(actor('Hero', { skills: ['ruins-lore', 'lore'] })); assert.ok(messages[0].content.includes(title), messages[0].content);
  }
});
test('a hidden DC is not in the message, only the GMs see it on the card', async () => {
  await reset(tab('t')); const g = await open(); await g.click('send-to-chat'); assert.doesNotMatch(messages[0].content, /DC/);
  assert.match((await show(messages[0])).textContent, /\(DC 20\)/); assert.doesNotMatch((await as(player, () => show(messages[0]))).textContent, /DC/);
  world().tabs[0].tabSettings.dcAdjust = 2; assert.match((await show(messages[0])).textContent, /\(DC 22\)/);
});
test('a DC that is not hidden is on the card for everybody', async () => {
  await reset(tab('t')); settings.set('hideDCFromPlayers', false); const g = await open(); await g.click('send-to-chat');
  assert.match((await as(player, () => show(messages[0]))).textContent, /\(DC 20\)/); assert.equal((await show(messages[0])).textContent.match(/DC/g).length, 1);
});
test('old cards lose the hidden DC when a player sees them', async () => {
  await reset(tab('t')); const old = { content: '<div class="msk-chat-card"><button class="msk-roll-btn"><span class="msk-btn-line"><span class="msk-btn-dc gm-only">(DC 20)</span></span></button></div>', flags: {} };
  assert.doesNotMatch((await as(player, () => show(old))).textContent, /DC/); assert.equal((await show(old)).textContent.match(/DC/g).length, 1);
});
test('the player who rolled does not see the GM note, although the message is theirs', async () => {
  await reset(tab('t', { encounters: [entry('e', { results: { successHtml: 'TRUE', successGmNoteHtml: 'the cult is near' } })] })); await as(player, () => roll(actor('Hero')));
  const seen = await as(player, () => Promise.all(messages.map(show))); assert.match(seen[0].textContent, /TRUE/); assert.doesNotMatch(seen[1].textContent, /cult/); assert.equal(seen[1].style.display, 'none');
  assert.match((await show(messages[1])).textContent, /cult/);
});
test('the module starts for a player when the GM has not opened the new version yet', async () => {
  await reset(); settings.set('worldState', { schemaVersion: 1, tabs: [{ id: 'old', name: 'Old', encounters: [] }] });
  await ready(player); assert.ok(game.msk.app); assert.equal(writes.length, 0);
  await ready(gm); assert.equal(world().schemaVersion, 2); assert.equal(writes.length, 1);
});
test('a double click in the window rolls once', async () => {
  await reset(tab('t')); player.character = actor('Hero'); const p = await as(player, open), button = p.$('[data-action="player-roll"]');
  await as(player, () => Promise.all([button.fire('click'), button.fire('click')])); assert.equal(rollCalls.length, 1);
  await as(player, () => button.fire('click')); assert.equal(rollCalls.length, 2);
});
const big = () => [tab('a', { encounters: [entry('a1', { descriptionHtml: 'x'.repeat(50000) }), entry('a2')] }), tab('b', { sort: 200, encounters: [entry('b1')] })];
test('looking around in the window does not send all the texts to everybody', async () => {
  await reset(...big()); const g = await open(); await g.click('select-tab', '[data-tab-id="b"]'); await g.click('select-tab', '[data-tab-id="a"]'); await g.click('select-encounter', '[data-encounter-id="a2"]'); await g.click('toggle-tabs-collapse');
  assert.ok(writes.reduce((n, w) => n + w.bytes, 0) < 2000, JSON.stringify(writes)); assert.equal(emitted.length, 0);
  const again = await open(); assert.deepEqual(again.selected, { tabId: 'a', encounterId: 'a2' }); assert.match(again.$('.msk-sidebar').className, /msk-tabsCollapsed/);
});
test('the place stored by older versions is still used', async () => {
  await reset(...big()); world().uiState = { lastTabId: 'b', lastEncounterIdByTab: { b: 'b1' }, tabsCollapsed: true }; const g = await open(); assert.deepEqual(g.selected, { tabId: 'b', encounterId: 'b1' });
});
test("a player's folded tab list stays folded when the GM changes something", async () => {
  await reset(...big()); const p = await as(player, open); await as(player, () => p.click('toggle-tabs-collapse')); await as(player, () => p.reloadAndRerender()); await settle(); assert.match(p.$('.msk-sidebar').className, /msk-tabsCollapsed/);
});
test('two GMs who write at the same time both keep their work', async () => {
  await reset(...big()); const one = await open(), two = await as(gm2, open);
  await as(gm2, () => two.type('[data-action="edit-tab-name"]', 'From two')); await one.type('[data-action="edit-encounter-title"]', 'From one'); await one.click('add-encounter');
  await as(gm2, () => two.reloadAndRerender()); await wait(450); await settle();
  const a = world().tabs[0]; assert.equal(a.name, 'From two'); assert.equal(a.encounters[0].title, 'From one'); assert.equal(a.encounters.length, 3);
});
test('a save that crossed the one of another GM is put back', async () => {
  await reset(...big()); const g = game.msk.app = await open(), old = structuredClone(world());
  const theirs = change => { const s = structuredClone(old); change(s.tabs[0]); settings.set('worldState', s); return call('updateSetting', { key: `${ID}.worldState` }, {}, {}, gm2.id); };
  await g.click('add-encounter'); assert.equal(world().tabs[0].encounters.length, 3);
  await theirs(t => { t.name = 'From two'; }); await settle(); await wait(20);
  assert.equal(world().tabs[0].name, 'From two'); assert.equal(world().tabs[0].encounters.length, 3); assert.equal(g.mskState.tabs[0].encounters.length, 3);
  const count = writes.length; await call('updateSetting', { key: `${ID}.worldState` }, {}, {}, gm2.id); await settle(); assert.equal(writes.length, count);
});
test('something another GM deleted stays deleted, something new stays', async () => {
  await reset(...big()); const one = await open(), two = await as(gm2, open);
  one.mskState.tabs = one.mskState.tabs.filter(t => t.id !== 'b'); await one._commitImmediate('x'); await as(gm2, () => two.click('add-encounter'));
  assert.deepEqual(world().tabs.map(t => t.id), ['a']); assert.equal(world().tabs[0].encounters.length, 3);
});
test('changes in quick succession are all kept, also after a failed save', async () => {
  await reset(...big()); const g = await open(), enc = () => g.mskState.tabs[0].encounters[0];
  enc().title = 'first'; const a = g._commitImmediate('x'); enc().descriptionHtml = 'second'; const b = g._commitImmediate('x'); await Promise.all([a, b]);
  assert.equal(world().tabs[0].encounters[0].title, 'first'); assert.equal(world().tabs[0].encounters[0].descriptionHtml, 'second');
  failNextSave(); enc().title = 'third'; await g._commitImmediate('x').catch(() => {}); enc().descriptionHtml = 'fourth'; await g._commitImmediate('x'); assert.equal(world().tabs[0].encounters[0].title, 'third');
});
test('an entry is deleted although the window was refreshed during the question', async () => {
  await reset(...big()); const g = await open(); answerDialogs(async () => { await g.reloadAndRerender(); return true; }); await g.click('delete-encounter', '[data-encounter-id="a1"]'); assert.deepEqual(world().tabs[0].encounters.map(e => e.id), ['a2']);
});
test('the window stays where it was scrolled to', async () => {
  await reset(...big()); const g = await open(); g.$('.msk-body').scrollTop = 300; await g.click('toggle-check-eye'); assert.equal(g.$('.msk-body').scrollTop, 300);
});
test('a refresh by somebody else does not disturb typing', async () => {
  await reset(...big()); const g = await open(); const box = '[data-result-key="failureHtml"]'; g.$(box).focus(); await g.type(box, 'half a sent'); g.$(box).setSelectionRange(4, 4);
  await g.reloadAndRerender(); await settle(); assert.equal(g.$(box).value, 'half a sent'); assert.equal(document.activeElement, g.$(box)); assert.equal(g.$(box).selectionStart, 4);
});
test('a refresh while the typed text is being saved shows that text', async () => {
  await reset(...big()); const g = await open(); const box = '[data-result-key="failureHtml"]'; await g.type(box, 'new text');
  const saving = g._commitImmediate('x'); await g.reloadAndRerender(); await saving; await settle(); assert.equal(g.$(box).value, 'new text');
});
test('viewing as a player never shows an empty window, and leads back', async () => {
  await reset(tab('hidden', { tabSettings: { showToPlayers: false, dcAdjust: 0 } }), tab('shown', { sort: 200, encounters: [entry('e9')] })); const g = await open(); assert.equal(g.selected.tabId, 'hidden');
  await g.click('toggle-gm-view-as-player'); assert.match(g.$('.msk-right').textContent, /e9/); await g.click('toggle-gm-view-as-player'); assert.equal(g.selected.tabId, 'hidden');
});
test('no tab can be added, and lost, while viewing as a player', async () => {
  await reset(tab('t')); const g = await open(); await g.click('toggle-gm-view-as-player'); assert.equal(g.$('[data-action="add-tab"]'), null); assert.ok(g.$('[data-action="toggle-gm-view-as-player"]'));
});
const tools = async app => { await app.click('json-tools'); const root = dialogs.at(-1).element; return { root, async run(action, data) { if (data !== undefined) root.querySelector('textarea[name="json"]').value = typeof data === 'string' ? data : JSON.stringify(data); const e = await root.querySelector(`button[data-action="${action}"]`).fire('click'); await settle(); return e; }, text: () => root.querySelector('textarea[name="json"]').value }; };
test('two imports from the same window are both kept', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g); await w.run('imp-append', tab('x', { name: 'One' })); await w.run('imp-append', tab('x', { name: 'Two' }));
  assert.deepEqual(world().tabs.map(t => t.name), ['t', 'One', 'Two']); assert.equal(new Set(world().tabs.map(t => t.id)).size, 3);
});
test('the export shows what is there now', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g); await g.reloadAndRerender(); await settle(); await g.type('[data-action="edit-tab-name"]', 'New'); await w.run('exp-tab'); assert.equal(JSON.parse(w.text()).name, 'New'); await w.run('exp-all'); assert.equal(JSON.parse(w.text()).tabs[0].name, 'New');
});
test('importing a copy of another tab does not give two tabs the same id', async () => {
  await reset(...big()); const g = await open(), w = await tools(g); await w.run('imp-tab', world().tabs[1]); assert.deepEqual(world().tabs.map(t => [t.id, t.name, t.sort]), [['a', 'b', 100], ['b', 'b', 200]]);
  assert.match(g.$('.msk-right').textContent, /b1|Checks/); assert.equal(g.selected.encounterId, 'b1');
});
test('the window shows a tab after everything was replaced', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g); await w.run('imp-all', { tabs: [tab('fresh')] }); assert.equal(g.selected.tabId, 'fresh'); assert.match(g.$('.msk-right').textContent, /Checks/);
});
test('a broken file is refused and changes nothing', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g), before = JSON.stringify(world());
  for (const [action, data] of [['imp-all', { tabs: [null] }], ['imp-all', { tabs: [{ name: 'x' }] }], ['imp-append', 'null'], ['imp-append', { tabs: [{ encounters: [null] }] }], ['imp-tab', 'null'], ['imp-tab', { encounters: [{ checks: [null] }] }]]) { warnings.length = 0; await w.run(action, data); assert.match(warnings[0] ?? '', /JSON/, action); }
  assert.equal(JSON.stringify(world()), before);
});
test('imported tabs and entries without an id get one', async () => {
  const strip = ({ id, ...rest }) => rest; await reset(tab('t')); const g = await open(), w = await tools(g); await w.run('imp-all', { tabs: [strip(tab('x', { encounters: [strip(entry('y', { checks: [strip(check('z'))] }))] })), strip(tab('x2'))] });
  const [a, b] = world().tabs; assert.ok(a.id && b.id && a.id !== b.id && a.encounters[0].id && a.encounters[0].checks[0].id);
});
test('the import window can be closed with its button and has its width', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g); const e = await w.run('close', 'no json'); assert.equal(e.defaultPrevented, false); assert.deepEqual(warnings, []); assert.equal(dialogs[0].options.position?.width, 620);
});
test('only a GM can open the window for others', async () => {
  await reset(tab('t')); await ready(player); let opened = 0; game.msk.app = { openForCurrentUser: async () => { opened++; } };
  const ask = (reason, fromUserId) => ({ event: 'MSK:OPEN_APP', data: { target: 'all', reason, fromUserId } });
  await as(player, async () => { await receive(ask('gm-push', 'gm'), player); await receive(ask('anything', 'player'), player); assert.equal(opened, 0); await receive(ask('gm-push', 'gm'), gm); assert.ok(opened > 0); });
});
test('showing the window to a player prepares only what is shown', async () => {
  await reset(tab('t')); await as(player, open); assert.deepEqual(enriched, ['about e1']); enriched.length = 0; await open(); assert.deepEqual(enriched, []);
});
test('other chat messages get no listeners', async () => {
  await reset(); const li = await show({ content: '<p>hello</p>', flags: {} }); assert.equal(li.listeners.length, 0);
});
test('an import is saved also while the GM views as a player', async () => {
  await reset(tab('t')); const g = await open(), w = await tools(g); await g.click('toggle-gm-view-as-player'); await w.run('imp-append', tab('x', { name: 'One' })); assert.equal(world().tabs.length, 2);
});

test('text typed right before the page closes is saved', async () => {
  await reset(tab('t', { encounters: [entry('e')] })); const g = await open(); await g.type('[data-action="edit-encounter-title"]', 'Last words');
  // Foundry's socket closes itself in this event. Only listeners from before the connection run in time.
  for (const l of listeners) if (l.type === 'beforeunload' && l.early) l.fn();
  await settle(); assert.equal(world().tabs[0].encounters[0].title, 'Last words');
});

test('the manifest asks Foundry for a socket, or the server drops every message of the module', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['module.json', 'manifest.json']) assert.equal(JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).socket, true, file);
});
