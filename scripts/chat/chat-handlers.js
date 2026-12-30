import { MSK } from '../utils/constants.js';
import { bindChatCardRollHandler, handleChatCardRollClick, resolveCheckFromState } from './chat-click-utils.js';

function htmlToElement(html) {
  if (html instanceof HTMLElement) return html;
  if (html?.[0] instanceof HTMLElement) return html[0];
  if (html?.element instanceof HTMLElement) return html.element;
  if (html?.element?.[0] instanceof HTMLElement) return html.element[0];
  return null;
}

// Everybody can read the whole message, so a hidden DC is not in it. Each GM's browser adds it on its own.
function showHiddenDCs(card) {
  // Cards posted by 14.1.12 and older still carry it.
  if (!game.user.isGM) {
    for (const dc of card.querySelectorAll('.msk-btn-dc.gm-only')) dc.remove();
    return;
  }

  const buttons = Array.from(card.querySelectorAll('.msk-roll-btn')).filter(btn => !btn.querySelector('.msk-btn-dc'));
  if (!buttons.length) return;
  const state = game.settings.get(MSK.ID, 'worldState') ?? {};
  for (const btn of buttons) {
    const { tab, chk } = resolveCheckFromState(state, { tabId: btn.dataset.mskTabId, encounterId: btn.dataset.mskEncounterId, checkId: btn.dataset.mskCheckId });
    if (!chk) continue;
    const dc = document.createElement('span');
    dc.className = 'msk-btn-dc gm-only';
    dc.textContent = `(DC ${Number(chk.dc ?? 0) + Number(tab.tabSettings?.dcAdjust ?? 0)})`;
    (btn.querySelector('.msk-btn-line') ?? btn).appendChild(dc);
  }
}

export function registerChatHandlers() {
  if (document.body?.dataset?.mskChatRollDelegate !== '1') {
    document.body.dataset.mskChatRollDelegate = '1';
    document.body.addEventListener('click', handleChatCardRollClick, true);
  }

  // v13+ sometimes swaps out the chat log container; bind both at the log level and per-message.
  Hooks.on('renderChatLog', (_app, html) => {
    const el = htmlToElement(html);
    if (!el) return;
    if (el.dataset.mskBound === '1') return;
    el.dataset.mskBound = '1';

    bindChatCardRollHandler(el);
  });

  // v13+: renderChatMessage is deprecated in v14+; use renderChatMessageHTML when on v14+.
  // We check game.release.generation (a stable public API) rather than inspecting
  // Hooks.events, which is undocumented and may change between Foundry versions.
  const isV14Plus = Number(game.release?.generation ?? 0) >= 14;
  const hookName = isV14Plus ? 'renderChatMessageHTML' : 'renderChatMessage';

  Hooks.on(hookName, (message, html) => {
    const el = htmlToElement(html);
    if (!el) return;

    // The roller's browser writes the GM-only messages, so the roller is their author.
    // Foundry can show authors their own whispers, and these hold GM notes and the degree.
    if (message?.blind && message.flags?.[MSK.ID] && !game.user.isGM) {
      el.replaceChildren();
      el.style.display = 'none';
      return;
    }

    // Fallback click binding directly on the message node
    if (!el.querySelector('.msk-roll-btn')) return;
    if (el.dataset.mskBound === '1') return;
    el.dataset.mskBound = '1';

    bindChatCardRollHandler(el);

    const card = el.querySelector('.msk-chat-card');
    if (card) showHiddenDCs(card);
  });
}
