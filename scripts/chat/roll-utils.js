import { MSK } from '../utils/constants.js';


import { hexToRgba } from '../utils/color.js';
export function resolveActorForUser(user) {
  if (!user) return null;

  // 1) assigned/default character. Foundry versions expose this as either an
  // Actor document or an id on the user source data.
  const assigned = user.character;
  if (assigned?.uuid || assigned?.id) return assigned;

  const assignedId = assigned?.id ?? assigned ?? user._source?.character ?? user.characterId;
  if (assignedId) {
    const actor = game.actors?.get?.(assignedId);
    if (actor?.isOwner) return actor;
  }

  // 2) exactly one controlled token with owned actor.
  const tokens = canvas?.tokens?.controlled ?? [];
  const owned = tokens.map(t => t.actor).filter(a => a && a.isOwner);
  if (owned.length === 1) return owned[0];

  // 3) no token selected: if the player owns exactly one character actor, use it.
  const ownedCharacters = game.actors?.filter?.(actor => {
    if (!actor?.isOwner) return false;
    const type = String(actor.type ?? '').toLowerCase();
    return type === 'character' || type === 'pc' || type === 'player';
  }) ?? [];
  if (ownedCharacters.length === 1) return ownedCharacters[0];

  return null;
}

function titleCase(s) {
  return String(s ?? '').replace(/\b\w/g, c => c.toUpperCase());
}

function loreSlugify(name) {
  // The system drops apostrophes and keeps accents: "Dragon's Hoard" is dragons-hoard.
  const sluggify = game[game.system?.id]?.system?.sluggify ?? game.pf2e?.system?.sluggify;
  if (sluggify) return sluggify(String(name ?? ''));
  return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function getSkillLabel(chk) {
  const t = chk.skill?.type ?? 'skill';
  if (t === 'lore') {
    const name = String(chk.skill.name ?? '').trim();
    return `${name} Lore`.trim();
  }
  const slug = String(chk.skill?.slug ?? '').toLowerCase();
  if (t === 'save') {
    const saveMap = { fortitude: 'Fortitude', reflex: 'Reflex', will: 'Will' };
    return saveMap[slug] ?? titleCase(slug);
  }
  return titleCase(slug);
}

// Foundry 14 renamed the roll modes. The settings keep the old names, which older worlds have stored.
const MESSAGE_MODES = { publicroll: 'public', gmroll: 'gm', blindroll: 'blind', selfroll: 'self' };

function degreeFromDelta(delta) {
  if (delta >= 10) return 'criticalSuccess';
  if (delta >= 0) return 'success';
  if (delta <= -10) return 'criticalFailure';
  return 'failure';
}

function stepDegree(deg, steps) {
  const ladder = ['criticalFailure', 'failure', 'success', 'criticalSuccess'];
  let idx = ladder.indexOf(deg);
  if (idx < 0) idx = 1;
  idx = Math.max(0, Math.min(ladder.length - 1, idx + steps));
  return ladder[idx];
}

// The system's own result counts natural 1s and 20s, fortune and effects that change the degree.
// Foundry 14 has no global Die class to look the d20 up with.
function degreeOfRoll(roll, dc) {
  const degree = ['criticalFailure', 'failure', 'success', 'criticalSuccess'][roll.degreeOfSuccess];
  if (degree) return degree;
  const natural = roll.dice?.find(die => die.faces === 20)?.total;
  const steps = natural === 20 ? 1 : natural === 1 ? -1 : 0;
  return stepDegree(degreeFromDelta(Number(roll.total ?? 0) - dc), steps);
}

function resolveDefaults({ state, tab, enc, chk }) {
  const rollMode = chk.checkSettings?.rollMode ?? enc.encounterSettings?.defaultRollMode ?? tab.tabSettings?.defaultRollMode ?? game.settings.get(MSK.ID, 'defaultRollMode') ?? 'blindroll';
  const defaultResp = game.settings.get(MSK.ID, 'defaultResponseVisibility');
  const responseVisibility = chk.checkSettings?.responseVisibility ?? enc.encounterSettings?.defaultResponseVisibility ?? tab.tabSettings?.defaultResponseVisibility ?? defaultResp;

  const hideDCWorld = game.settings.get(MSK.ID, 'hideDCFromPlayers');
  const hideDC = chk.checkSettings?.hideDCFromPlayers ?? enc.encounterSettings?.hideDCFromPlayers ?? hideDCWorld;

  return { responseVisibility, hideDC, rollMode };
}

function getRecipients(responseVisibility, rollerUserId) {
  const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
  if (responseVisibility === 'public') return { whisper: [] };
  if (responseVisibility === 'gm-only') return { whisper: gmIds };
  // default: gm + roller
  const ids = Array.from(new Set([...gmIds, rollerUserId]));
  return { whisper: ids };
}

async function renderResponseCard({ header, body, gmNote = null }) {
  const _renderTemplate = foundry?.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate;
  return _renderTemplate(`modules/${MSK.ID}/templates/chat/response-card.hbs`, {
    moduleName: MSK.NAME,
    moduleVersion: game.modules.get(MSK.ID)?.version ?? 'unknown',
    header,
    body,
    gmNote,
    chatAccent: game.settings.get(MSK.ID, 'chatCardAccentColor'),
    chatFill: game.settings.get(MSK.ID, 'chatCardFillOpacity'),
    chatFillColor: hexToRgba(game.settings.get(MSK.ID, 'chatCardAccentColor'), game.settings.get(MSK.ID, 'chatCardFillOpacity')),
  });
}

async function getStatistic(actor, chk) {
  // Skill
  if (chk.skill?.type === 'skill') {
    const slug = chk.skill.slug;

    // PF2e perception is not a normal skill; expose separately.
    if (slug === 'perception') {
      const p = actor.perception ?? null;
      if (p?.roll) return p;
      if (p?.check?.roll) return { roll: (opts) => p.check.roll(opts) };
    }

    const stat = actor.skills?.[slug] ?? null;
    if (stat?.roll) return stat;
    // fallback to PF2e actor.getStatistic if present
    if (typeof actor.getStatistic === 'function') {
      const st = actor.getStatistic(slug);
      if (st?.check?.roll) {
        // statistic -> use st.check
        return { roll: (opts) => st.check.roll(opts) };
      }
      if (st?.roll) return st;
    }
  }


  // Save
  if (chk.skill?.type === 'save') {
    const slug = chk.skill.slug; // fortitude|reflex|will
    // PF2e actors typically expose saves at actor.saves.<slug>
    const stat = actor.saves?.[slug] ?? null;
    if (stat?.roll) return stat;
    if (stat?.check?.roll) return { roll: (opts) => stat.check.roll(opts) };

    // fallback to getStatistic if present
    if (typeof actor.getStatistic === 'function') {
      const st = actor.getStatistic(slug);
      if (st?.check?.roll) return { roll: (opts) => st.check.roll(opts) };
      if (st?.roll) return st;
    }
  }

  // Lore
  if (chk.skill?.type === 'lore') {
    const loreName = chk.skill.name ?? '';
    const loreSlug = loreSlugify(loreName);

    // The system always puts "lore" into the slug. The bare name can be a skill, as with Society Lore,
    // and a Lore that is only called "Lore" must not stand in for all others.
    const candidates = /\blore\b/.test(loreSlug) ? [loreSlug] : [`${loreSlug}-lore`];

    for (const key of candidates) {
      const stat = actor.skills?.[key];
      if (stat?.roll) return stat;
    }

    if (typeof actor.getStatistic === 'function') {
      for (const sel of candidates) {
        const st = actor.getStatistic(sel);
        if (st?.check?.roll) return { roll: (opts) => st.check.roll(opts) };
        if (st?.roll) return st;
      }
    }

    // Log the attempted slugs so GMs can diagnose mismatches between the
    // configured lore name and the actual PF2e skill key on the actor.
    const availableLoreKeys = Object.keys(actor.skills ?? {}).filter(k =>
      k.includes('lore') || k.includes(loreSlug)
    );
    console.warn(
      `[${MSK.ABBR}] Lore skill lookup failed for "${loreName}".`,
      `Tried candidates: [${candidates.join(', ')}].`,
      `Available lore-related skill keys on actor: [${availableLoreKeys.join(', ') || 'none found'}].`,
      `All actor skill keys:`, Object.keys(actor.skills ?? {})
    );
  }

  return null;
}

export async function runKnowledgeCheck({ state, tab, enc, chk, actor, source }) {
  const { responseVisibility, hideDC, rollMode } = resolveDefaults({ state, tab, enc, chk });
  const tabAdjust = Number(tab.tabSettings?.dcAdjust ?? 0);
  const baseDC = Number(chk.dc ?? 0);
  const effectiveDC = baseDC + tabAdjust;

  const stat = await getStatistic(actor, chk);
  if (!stat || typeof stat.roll !== 'function') {
    ui.notifications.warn(`${MSK.ABBR}: Could not find a valid statistic for this check.`);
    return;
  }

  // Do not let the system publish a degree/total card for secret checks.
  // Privacy must be enforced at creation, not by hiding rendered HTML later.
  const secret = rollMode === 'blindroll' || source === 'chat-card';
  const effectiveRollMode = secret ? 'blindroll' : rollMode;

  let roll;
  try {
    roll = await stat.roll({
      skipDialog: true,
      messageMode: MESSAGE_MODES[effectiveRollMode] ?? 'blind',
      dc: { value: effectiveDC },
      createMessage: !secret
    });
  } catch (err) {
    console.error(`[${MSK.ABBR}] roll error`, err);
    ui.notifications.error(`${MSK.ABBR}: Roll failed (see console).`);
    return;
  }

  if (!roll) {
    ui.notifications.warn(`${MSK.ABBR}: Roll canceled.`);
    return;
  }

  const total = Number(roll.total ?? 0);
  const degree = degreeOfRoll(roll, effectiveDC);

  const resultHtml =
    degree === 'criticalSuccess' ? enc.results?.criticalSuccessHtml :
    degree === 'success' ? enc.results?.successHtml :
    degree === 'failure' ? enc.results?.failureHtml :
    enc.results?.criticalFailureHtml;

  // GM-only notes per result degree
  const gmNoteHtml =
    degree === 'criticalSuccess' ? enc.results?.criticalSuccessGmNoteHtml :
    degree === 'success' ? enc.results?.successGmNoteHtml :
    degree === 'failure' ? enc.results?.failureGmNoteHtml :
    enc.results?.criticalFailureGmNoteHtml;

  const header = `${enc.title} — ${getSkillLabel(chk)}`;

  // Enrich result HTML
  const enriched = await foundry.applications.ux.TextEditor.implementation.enrichHTML(resultHtml ?? '', { async: true });

  // Knowledge text follows result visibility independently of roll privacy.
  // False information must look exactly like ordinary knowledge to the roller.
  const { whisper } = getRecipients(responseVisibility, game.user.id);
  const gmNote = gmNoteHtml
    ? await foundry.applications.ux.TextEditor.implementation.enrichHTML(gmNoteHtml, { async: true })
    : null;

  // Flags for post-processing (click handlers, debugging, etc.)
  const flags = {
    encId: enc.id,
    checkId: chk.id,
    actorUuid: actor.uuid,
    rollerUserId: game.user.id,
    source,
  };

  const speaker = ChatMessage.getSpeaker({ actor });
  const content = await renderResponseCard({
    header,
    body: enriched,
  });

  await ChatMessage.create({
    content,
    whisper,
    blind: responseVisibility === 'gm-only',
    speaker,
    flags: { [MSK.ID]: flags },
  });

  // Never include GM notes or outcome metadata in a player-readable document,
  // even inside a visually hidden fragment or module flag.
  if (gmNote) {
    await ChatMessage.create({
      content: await renderResponseCard({ header, body: gmNote }),
      whisper: getRecipients('gm-only', game.user.id).whisper,
      blind: true,
      speaker,
      flags: { [MSK.ID]: { ...flags, degree, total, dc: effectiveDC, dcHidden: hideDC } },
    });
  }
}
