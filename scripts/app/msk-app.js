import { MSK } from '../utils/constants.js';
import { getWorldState, setWorldState, ensureMigratedState, mergeChanges } from '../utils/storage.js';
import { emitStateUpdated } from '../utils/sockets.js';
import { buildAppData } from './msk-app-context.js';
import {
  getCurrentUiSelection,
  getSelectedTab,
  getSelectedEncounter,
  getSelectedCheck,
  visibleTabsForUser,
  visibleEncountersForUser,
  applySelectionFallbacks,
} from './msk-app-state.js';
import {
  promptHtmlEditor,
  sendEncounterToChat,
  openJsonToolsDialog,
} from './msk-app-dialogs.js';
import { activateMSKAppListeners } from './msk-app-listeners.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

// Foundry's socket closes itself in its own "beforeunload" listener, and the browser calls these in the order they
// were added. So this one is added while the module loads, before Foundry connects.
const closing = new Set();
window.addEventListener('beforeunload', () => { for (const save of closing) save(); });

export class MSKApp extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(options = {}) {
    super(options);
    this.HOME_TAB_ID = '__home__';
    this.mskState = null;
    this._savedState = null;
    this._saving = Promise.resolve();
    this._lastWrite = null;
    this.selected = { tabId: null, encounterId: null };
    this._commitTimeout = null;

    // Flush any pending debounced write before the page unloads so the GM
    // doesn't lose the last few keystrokes if they close the window quickly.
    this._beforeUnloadHandler = () => {
      if (this._commitTimeout !== null && this._isGMOriginal() && this.mskState) {
        clearTimeout(this._commitTimeout);
        this._commitTimeout = null;
        // game.settings.set is async; fire-and-forget is the best we can do
        // inside a synchronous beforeunload callback.
        this._writeChanges().catch(() => {});
      }
    };
    closing.add(this._beforeUnloadHandler);
  }

  _isGMOriginal() {
    return Boolean(game.user?.isGM);
  }

  _isGMEffective() {
    return this._isGMOriginal() && !this._gmViewAsPlayer;
  }

  _requireGM(action = 'this action') {
    if (!this._isGMEffective()) {
      console.warn(`[${MSK.ABBR}] blocked non-GM: ${action}`);
      return false;
    }
    return true;
  }

  async _prepareContext(options) {
    return await this.getData(options);
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const html = $(this.element);

    try {
      const enabled = game.user?.isGM && game.settings.get(MSK.ID, 'layoutDebug');
      html.toggleClass('msk-debug', Boolean(enabled));
    } catch {
      // ignore
    }

    this.activateListeners(html);
  }

  static PARTS = {
    main: {
      template: `modules/${MSK.ID}/templates/msk-app.hbs`,
      scrollable: ['.msk-body'],
    },
  };

  static get DEFAULT_OPTIONS() {
    return foundry.utils.mergeObject(super.DEFAULT_OPTIONS, {
      id: 'msk-app',
      classes: ['msk-chase', 'msk-app'],
      tag: 'div',
      window: {
        title: MSK.NAME,
        resizable: true,
      },
      position: {
        width: 980,
        height: 720,
      },
    }, { inplace: false });
  }

  getCurrentUiSelection() {
    return getCurrentUiSelection.call(this);
  }

  async openForCurrentUser({ forced = false, focus = true, ui: requestedUi = null } = {}) {
    if (!game.user.isGM) {
      const allowed = game.settings.get(MSK.ID, 'playersCanOpenApp');
      if (!allowed && !forced) {
        globalThis.ui.notifications.warn(`${MSK.ABBR}: You don’t have access to open this.`);
        return;
      }
    }

    await this.reloadState();
    this._pendingStateUpdate = false;

    if (requestedUi?.tabId) this.selected.tabId = requestedUi.tabId;
    if (requestedUi?.encounterId) this.selected.encounterId = requestedUi.encounterId;

    this._applySelectionFallbacks();
    this.render({ force: true });

    if (focus) {
      setTimeout(() => {
        try {
          if (this.bringToFront) this.bringToFront();
        } catch {
          // ignore
        }
      }, 50);
    }
  }

  async reloadAndRerender() {
    const focusInfo = this._captureFocus();
    await this.reloadState();
    this._pendingStateUpdate = false;
    this._applySelectionFallbacks();
    await this.render();
    this._restoreFocus(focusInfo);
  }

  async reloadState() {
    // Save what was typed in the last moment, or the fresh data would replace it.
    if (this._commitTimeout !== null) {
      await this._save().catch(err => console.error(`[${MSK.ABBR}] could not save`, err));
    }
    await this._saving; // a save on its way is not in the data yet
    const state = await getWorldState();
    const uiState = this.mskState?.uiState;
    this.mskState = ensureMigratedState(state);
    delete this.mskState.__didMigrate;
    // An open window keeps its own place. Older versions stored it together with the texts.
    this.mskState.uiState = uiState ?? { ...this.mskState.uiState, ...game.settings.get(MSK.ID, 'uiState') };
    this._savedState = foundry.utils.deepClone(this.mskState);

    if (!this.selected.tabId) this.selected.tabId = this.mskState.uiState?.lastTabId ?? this.HOME_TAB_ID;
    if (this.selected.tabId && !this.selected.encounterId) {
      this.selected.encounterId = this.mskState.uiState?.lastEncounterIdByTab?.[this.selected.tabId] ?? null;
    }
  }

  _visibleTabsForUser() {
    return visibleTabsForUser.call(this);
  }

  _visibleEncountersForUser(tab) {
    return visibleEncountersForUser.call(this, tab);
  }

  _applySelectionFallbacks() {
    return applySelectionFallbacks.call(this);
  }

  async getData() {
    return await buildAppData.call(this);
  }

  _getSelectedTab() {
    return getSelectedTab.call(this);
  }

  _getSelectedEncounter() {
    return getSelectedEncounter.call(this);
  }

  activateListeners(html) {
    super.activateListeners?.(html);
    activateMSKAppListeners.call(this, html);
  }

  _getSelectedCheck(checkId) {
    return getSelectedCheck.call(this, checkId);
  }

  async _promptHtmlEditor(titleKey, currentHtml) {
    return await promptHtmlEditor.call(this, titleKey, currentHtml);
  }

  async _sendEncounterToChat(html) {
    return await sendEncounterToChat.call(this, html);
  }

  _captureFocus() {
    const el = document.activeElement;
    if (!el || !this.element?.contains?.(el)) return null;
    const tag = el.tagName?.toLowerCase();
    if (!['input', 'textarea'].includes(tag)) return null;
    const selector = ['name', 'data-action', 'data-role', 'data-check-id', 'data-result-key']
      .filter(attr => el.getAttribute(attr))
      .map(attr => `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`)
      .join('');
    if (!selector) return null;
    const selStart = el.selectionStart;
    const selEnd = el.selectionEnd;
    return { selector, selStart, selEnd };
  }

  _restoreFocus(info) {
    if (!info) return;
    const el = this.element?.querySelector(info.selector);
    if (!el) return;
    el.focus();
    try {
      el.setSelectionRange(info.selStart ?? 0, info.selEnd ?? 0);
    } catch {
      // ignore
    }
  }

  async _openJsonToolsDialog() {
    return await openJsonToolsDialog.call(this);
  }

  async _saveUiState() {
    if (!this._isGMEffective()) return;
    const { lastTabId = null, lastEncounterIdByTab = {}, tabsCollapsed = false } = this.mskState.uiState ?? {};
    const tabIds = new Set(this.mskState.tabs.map(t => t.id));
    const next = {
      lastTabId,
      lastEncounterIdByTab: Object.fromEntries(Object.entries(lastEncounterIdByTab).filter(([id]) => tabIds.has(id))),
      tabsCollapsed,
    };
    if (JSON.stringify(next) === JSON.stringify(game.settings.get(MSK.ID, 'uiState'))) return;
    try {
      await game.settings.set(MSK.ID, 'uiState', next);
    } catch (err) {
      console.error(`[${MSK.ABBR}] could not save the window state`, err);
    }
  }

  async _commitImmediate(_reason) {
    if (!this._requireGM(_reason ?? 'commit')) return;
    await this._save();
  }

  /** One save after the other, so that each starts from the result of the one before. */
  _save() {
    clearTimeout(this._commitTimeout);
    this._commitTimeout = null;
    const run = this._saving.then(() => this._writeChanges());
    this._saving = run.catch(() => {});
    return run;
  }

  /** Writes what changed in this window into the data as it is stored now. */
  async _writeChanges() {
    const stored = ensureMigratedState(game.settings.get(MSK.ID, 'worldState'));
    delete stored.__didMigrate;
    const before = this._savedState ?? stored;
    const uiState = this.mskState.uiState;
    const next = mergeChanges({ ...before, uiState }, { ...this.mskState, uiState }, { ...stored, uiState });
    this.mskState = foundry.utils.deepClone(next);
    this._savedState = next;
    try {
      await setWorldState(next);
    } catch (err) {
      this._savedState = before;
      throw err;
    }
    this._lastWrite = { before, next, at: Date.now() };
    emitStateUpdated();
  }

  /** Another GM saved. If their data was on its way before ours arrived, it does not contain our change: put it back. */
  async restoreLostWrite() {
    await this._saving; // our own save may still be waiting for its answer
    const last = this._lastWrite;
    if (!last || Date.now() - last.at > 2000) return;
    const stored = ensureMigratedState(game.settings.get(MSK.ID, 'worldState'));
    delete stored.__didMigrate;
    const uiState = this.mskState.uiState;
    const plain = state => ({ ...state, uiState });
    const restored = mergeChanges(plain(last.before), plain(last.next), plain(stored));
    if (JSON.stringify(restored) === JSON.stringify(plain(stored))) return;
    this._lastWrite = null;
    this.mskState = foundry.utils.deepClone(mergeChanges(plain(last.next), plain(this.mskState), restored));
    this._savedState = plain(stored);
    await this._save();
    if (this.rendered) await this.reloadAndRerender();
  }

  _commitDebounced(_reason) {
    if (!this._requireGM(_reason ?? 'commit')) return;
    clearTimeout(this._commitTimeout);
    this._commitTimeout = setTimeout(() => {
      this._save().catch(err => console.error(`[${MSK.ABBR}] could not save`, err));
    }, 350);
  }
}
