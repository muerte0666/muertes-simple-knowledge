import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../scripts/chat/roll-utils.js', import.meta.url), 'utf8');
const code = source.replace(/^import .*;\r?\n/gm, '') + '\n';
globalThis.MSK = { ID: 'msk', NAME: 'MSK' };
globalThis.hexToRgba = () => '';
globalThis.Die = class Die {};
const { runKnowledgeCheck } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
let count = 0;
for (const visibility of ['public', 'whisper-gm-and-roller', 'gm-only']) {
for (const withNotes of [false, true]) {
for (const isGM of [false, true]) {
  for (const entry of ['app', 'chat-card']) {
    for (const total of [1, 13, 20, 30]) {
      const messages = [];
      globalThis.game = {
        user: { id: isGM ? 'gm' : 'player', isGM },
        users: [{ id: 'gm', isGM: true }, { id: 'player', isGM: false }],
        settings: { get: (_id, key) => ({ defaultRollMode: 'blindroll', defaultResponseVisibility: visibility, hideDCFromPlayers: true })[key] },
        modules: new Map(),
      };
      globalThis.foundry = { applications: {
        handlebars: { renderTemplate: async (_path, data) => JSON.stringify(data) },
        ux: { TextEditor: { implementation: { enrichHTML: async text => text } } },
      } };
      globalThis.ChatMessage = { getSpeaker: () => ({}), create: async data => messages.push(data) };
      globalThis.ui = { notifications: { warn: assert.fail, error: assert.fail } };
      const actor = { uuid: 'Actor.test', skills: { religion: { roll: async options => {
        assert.equal(options.createMessage, false, 'secret checks must not publish a native roll card');
        assert.equal(options.rollMode, 'blindroll');
        assert.equal(options.messageMode, 'blindroll');
        assert.equal(options.blind, true);
        return { total, terms: [] };
      } } } };
      const note = withNotes ? 'PRIVATE GM NOTE' : '';
      await runKnowledgeCheck({ state: {}, tab: {}, enc: { title: 'Runes', results: { criticalFailureHtml: 'False information', failureHtml: 'No information', successHtml: 'True information', criticalSuccessHtml: 'More information', criticalFailureGmNoteHtml: note, failureGmNoteHtml: note, successGmNoteHtml: note, criticalSuccessGmNoteHtml: note } }, chk: { dc: 19, skill: { type: 'skill', slug: 'religion' } }, actor, source: entry });
      assert.equal(messages.length, withNotes ? 2 : 1);
      assert.deepEqual(messages[0].whisper, visibility === 'public' ? [] : visibility === 'gm-only' || isGM ? ['gm'] : ['gm', 'player']);
      assert.equal(messages[0].blind, visibility === 'gm-only', 'knowledge delivery must follow result visibility');
      const card = JSON.parse(messages[0].content);
      assert.equal(card.body, total === 1 ? 'False information' : total === 13 ? 'No information' : total === 20 ? 'True information' : 'More information');
      assert.equal(card.gmNote, null);
      for (const key of ['degree', 'total', 'dc']) assert.equal(key in messages[0].flags.msk, false);
      assert.equal(messages[0].content.includes('PRIVATE GM NOTE'), false);
      if (withNotes) {
        assert.deepEqual(messages[1].whisper, ['gm']);
        assert.equal(messages[1].blind, true);
        assert.equal(JSON.parse(messages[1].content).body, note);
      }
      count++;
    }
  }
}
}
}
console.log(`Passed ${count} cases covering knowledge delivery, roll privacy, all outcomes, visibility settings, and GM notes.`);
