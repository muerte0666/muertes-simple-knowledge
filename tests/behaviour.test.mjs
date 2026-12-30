// What already worked and has to stay that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { actor, as, call, check, entry, gm, messages, open, other, player, ready, reset, roll, rollCalls, rolls, settings, settle, show, tab, wait, warnings, world } from './foundry.mjs';

await ready();

test('the four results give the four texts', async () => {
  for (const [mod, text] of [[20, 'CRIT'], [10, 'TRUE'], [5, 'NOTHING'], [0, 'FALSE']]) {
    await reset(tab('t')); await roll(actor('Hero', { mod })); assert.match(messages[0].content, new RegExp(text));
  }
});
test('the DC adjustment of the tab counts', async () => {
  await reset(tab('t', { tabSettings: { showToPlayers: true, dcAdjust: 5 } })); await roll(actor('Hero')); assert.equal(rollCalls[0].dc, 25); assert.match(messages[0].content, /NOTHING/);
});
test('a player cannot tell false information from true information', async () => {
  await reset(tab('t')); await as(player, () => roll(actor('Hero', { mod: 0 }), { source: 'chat-card' })); const bad = messages[0];
  await reset(tab('t')); await as(player, () => roll(actor('Hero', { mod: 10 }), { source: 'chat-card' })); const good = messages[0];
  assert.equal(bad.content.replace('FALSE', 'TRUE'), good.content); assert.deepEqual(bad.flags, good.flags); assert.equal(rollCalls[0].card, false);
});
test('the result goes to the chosen people', async () => {
  for (const [mode, whisper] of [['public', []], ['whisper-gm-and-roller', ['gm', 'gm2', 'player']], ['gm-only', ['gm', 'gm2']]]) {
    await reset(tab('t')); settings.set('defaultResponseVisibility', mode); await as(player, () => roll(actor('Hero'))); assert.deepEqual(messages[0].whisper, whisper);
  }
});
test('GM notes, degree and DC go to the GMs only', async () => {
  await reset(tab('t', { encounters: [entry('e', { results: { successHtml: 'TRUE', successGmNoteHtml: 'the cult is near' } })] }));
  await as(player, () => roll(actor('Hero')));
  assert.equal(messages.length, 2); assert.doesNotMatch(JSON.stringify({ ...messages[0], author: null }), /cult|degree|total|"dc"/); assert.deepEqual(messages[1].whisper, ['gm', 'gm2']); assert.equal(messages[1].flags['muertes-simple-knowledge'].degree, 'success');
});
test('the character is found: assigned, then selected token, then the only one owned', async () => {
  await reset(); const a = actor('A'), b = actor('B'); actor('C', { owner: other }); game.user = player;
  assert.equal(rolls.resolveActorForUser(player), null); canvas.tokens.controlled = [{ actor: b }]; assert.equal(rolls.resolveActorForUser(player), b);
  player.character = a; assert.equal(rolls.resolveActorForUser(player), a);
});
test('a posted card can be rolled, once per click, also when the entry is hidden', async () => {
  await reset(tab('t', { tabSettings: { showToPlayers: false, dcAdjust: 0 } })); const g = await open(); await g.click('send-to-chat');
  player.character = actor('Hero'); const card = await show(messages[0]), button = card.querySelector('.msk-roll-btn');
  await as(player, () => Promise.all([button.fire('click'), button.fire('click')])); assert.equal(rollCalls.length, 1); assert.equal(button.disabled, false);
});
test('a card of a deleted entry only warns', async () => {
  await reset(tab('t')); const g = await open(); await g.click('send-to-chat'); world().tabs = [];
  const card = await show(messages[0]); await card.querySelector('.msk-roll-btn').fire('click'); assert.equal(rollCalls.length, 0); assert.match(warnings.at(-1), /available/);
});
test('hidden checks are not on the card', async () => {
  await reset(tab('t', { encounters: [entry('e', { checks: [check('open'), check('secret', { checkSettings: { showToPlayers: false } })] })] })); const g = await open(); await g.click('send-to-chat');
  assert.match(messages[0].content, /open/); assert.doesNotMatch(messages[0].content, /secret/);
});
test('names are text in chat and in the window', async () => {
  const bad = '<img src=x onerror=1>'; await reset(tab('t', { name: bad, title: bad, encounters: [entry('e', { title: bad, checks: [check('c', { skill: { type: 'lore', name: bad }, description: bad })] })] }));
  const g = await open(); await g.click('send-to-chat'); assert.doesNotMatch(messages[0].content, /<img/); assert.equal(g.element.querySelectorAll('img').length, 0);
  const p = await as(player, open); assert.equal(p.element.querySelectorAll('img').length, 0);
});
test('a player sees only what is shown, and no DC', async () => {
  await reset(tab('shown', { encounters: [entry('known'), entry('unknown', { encounterSettings: { showToPlayers: false } })] }), tab('locked', { tabSettings: { showToPlayers: false, dcAdjust: 0 } }));
  const text = (await as(player, open)).element.textContent; assert.match(text, /known/); assert.doesNotMatch(text, /unknown|locked|DC|TRUE|FALSE/);
});
test('hiding the description hides it', async () => {
  await reset(tab('t', { encounters: [entry('e', { encounterSettings: { showToPlayers: true, showDescriptionToPlayers: false } })] })); assert.doesNotMatch((await as(player, open)).element.textContent, /about e/);
});
test('the GM can add, change, hide and delete', async () => {
  await reset(); const g = await open(); await g.type('input[name="newTabName"]', 'Library'); await g.click('add-tab'); await g.click('add-encounter');
  g.$('[data-role="msk-dc"]').value = '18'; await g.click('add-check-from-builder'); await g.type('[data-action="edit-encounter-title"]', 'Old Books'); await wait(400);
  let t = world().tabs[0]; assert.equal(t.name, 'Library'); assert.equal(t.encounters[0].title, 'Old Books'); assert.equal(t.encounters[0].checks[0].dc, 18);
  await g.click('toggle-selected-tab-eye'); assert.equal(world().tabs[0].tabSettings.showToPlayers, true);
  await g.click('delete-check'); assert.equal(world().tabs[0].encounters[0].checks.length, 0); await g.click('delete-encounter'); assert.equal(world().tabs[0].encounters.length, 0); await g.click('delete-tab'); assert.equal(world().tabs.length, 0);
});
test('players cannot open the window when the GM forbids it, unless the GM opens it', async () => {
  await reset(tab('t')); const p = await as(player, open); p.rendered = false; settings.set('playersCanOpenApp', false); const n = p.renders;
  await as(player, () => p.openForCurrentUser({})); assert.equal(p.renders, n); await as(player, () => p.openForCurrentUser({ forced: true })); await settle(); assert.equal(p.renders, n + 1);
});
test('chat commands are taken out of the chat', async () => { await reset(); assert.equal(await call('chatMessage', null, '!msk help', {}), false); assert.equal(await call('chatMessage', null, 'hello', {}), undefined); });
