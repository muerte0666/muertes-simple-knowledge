import { MSK } from '../utils/constants.js';
import { hexToRgba } from '../utils/color.js';
import { ensureMigratedState } from '../utils/storage.js';
import { buildEncounterChatButtons } from '../utils/check-display.js';

const getTextEditorImpl = () => foundry?.applications?.ux?.TextEditor?.implementation ?? Object.getOwnPropertyDescriptor(globalThis, 'TextEditor')?.value;

async function confirmDialogV2({ title = 'Confirm', content = '<p>Are you sure?</p>', yes = 'Confirm', no = 'Cancel', defaultYes = false } = {}) {
  try {
    const result = await foundry.applications.api.DialogV2.confirm({
      window: { title, classes: ['msk-confirm'], resizable: false },
      position: { width: 420, height: 'auto' },
      content,
      yes: { label: yes, icon: 'fa-solid fa-check', default: !!defaultYes },
      no: { label: no, icon: 'fa-solid fa-xmark', default: !defaultYes },
      rejectClose: false,
      modal: true
    });
    return result === true;
  } catch (err) {
    console.error(`${MSK.ABBR}: DialogV2 confirm failed`, err);
    return false;
  }
}

export async function promptHtmlEditor(titleKey, currentHtml) {
  const titleMap = {
    criticalSuccessHtml: 'Critical Success',
    criticalSuccessGmNoteHtml: 'Critical Success GM Note',
    successHtml: 'Success',
    successGmNoteHtml: 'Success GM Note',
    failureHtml: 'Failure',
    failureGmNoteHtml: 'Failure GM Note',
    criticalFailureHtml: 'Critical Failure',
    criticalFailureGmNoteHtml: 'Critical Failure GM Note',
    gmOnlyNotesHtml: 'GM Notes'
  };

  return await foundry.applications.api.DialogV2.prompt({
    window: { title: 'MSK — Edit Result', classes: ['msk-result-editor'], resizable: true },
    position: { width: 620, height: 'auto' },
    content: `
      <p><strong>${foundry.utils.escapeHTML(titleMap[titleKey] ?? titleKey)}</strong></p>
      <textarea style="width: 100%; min-height: 280px;" name="mskResult" autofocus>${foundry.utils.escapeHTML(currentHtml)}</textarea>
      <p class="notes">(HTML supported. You can use Foundry @UUID links; output is enriched.)</p>
    `,
    ok: {
      label: 'Save',
      icon: 'fa-solid fa-floppy-disk',
      callback: (_event, button) => String(button.form?.elements?.mskResult?.value ?? '')
    },
    rejectClose: false,
    modal: true
  });
}

export async function sendEncounterToChat(html) {
  const tab = this.mskState.tabs.find(t => t.id === this.selected.tabId);
  const enc = tab?.encounters?.find(e => e.id === this.selected.encounterId);
  if (!tab || !enc) return;

  const includeDescription = Boolean(html.find('input[name="includeDesc"]').prop('checked'));
  const checks = (enc.checks ?? []).filter(c => c?.checkSettings?.showToPlayers !== false);
  if (!checks.length) {
    ui.notifications.warn(`${MSK.ABBR}: This encounter has no player-visible checks to send.`);
    return;
  }

  const desc = includeDescription ? await getTextEditorImpl().enrichHTML(enc.descriptionHtml ?? '', { async: true }) : '';
  const hideDCWorld = game.settings.get(MSK.ID, 'hideDCFromPlayers');
  const buttons = buildEncounterChatButtons(checks, {
    tabDcAdjust: Number(tab.tabSettings?.dcAdjust ?? 0),
    showDC: (check) => {
      const hideDC = check?.checkSettings?.hideDCFromPlayers ?? enc.encounterSettings?.hideDCFromPlayers ?? hideDCWorld;
      return !hideDC;
    },
  });

  const _renderTemplate = foundry?.applications?.handlebars?.renderTemplate ?? globalThis.renderTemplate;
  const content = await _renderTemplate(`modules/${MSK.ID}/templates/chat/encounter-card.hbs`, {
    contractV: MSK.CONTRACT_V,
    moduleName: MSK.NAME,
    moduleVersion: game.modules.get(MSK.ID)?.version ?? 'unknown',
    title: enc.title,
    description: desc,
    includeDescription,
    tabId: tab.id,
    encounterId: enc.id,
    checks: buttons,
    chatAccent: game.settings.get(MSK.ID, 'chatCardAccentColor'),
    chatFill: game.settings.get(MSK.ID, 'chatCardFillOpacity'),
    chatFillColor: hexToRgba(game.settings.get(MSK.ID, 'chatCardAccentColor'), game.settings.get(MSK.ID, 'chatCardFillOpacity')),
  });

  await ChatMessage.create({
    content,
    flags: {
      [MSK.ID]: {
        v: MSK.CONTRACT_V,
        type: 'encounter-card',
        tabId: tab.id,
        encounterId: enc.id,
        includeDescription,
        createdAt: Date.now(),
      }
    }
  });
}

export async function openJsonToolsDialog() {
  if (!this._requireGM('json-tools')) return;

  const tab = this._getSelectedTab();
  const tabName = tab?.name ?? 'Tab';
  // This window stays open while the data changes, so always take the current data.
  const exportTab = () => JSON.stringify(this.mskState?.tabs?.find(t => t.id === tab?.id) ?? tab ?? {}, null, 2);
  const exportAll = () => JSON.stringify(this.mskState ?? {}, null, 2);
  const makeImportId = (prefix = 'id') => `${prefix}_${crypto.randomUUID().split('-')[0]}`;
  const isTab = (t) => {
    const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    return isObject(t) && Array.isArray(t.encounters)
      && t.encounters.every(e => isObject(e) && (e.checks == null || (Array.isArray(e.checks) && e.checks.every(isObject))));
  };
  const normalizeImportedTabs = (parsed) => {
    const tabs = Array.isArray(parsed?.tabs) ? parsed.tabs : [parsed];
    if (!tabs.every(isTab)) return [];
    const migrated = ensureMigratedState({
      schemaVersion: this.mskState?.schemaVersion ?? 2,
      tabs,
    });
    return migrated.tabs ?? [];
  };
  const cloneTabsForAppend = (tabs, existingState) => {
    const existingIds = new Set();
    for (const existingTab of existingState?.tabs ?? []) {
      if (existingTab?.id) existingIds.add(existingTab.id);
      for (const enc of existingTab?.encounters ?? []) {
        if (enc?.id) existingIds.add(enc.id);
        for (const chk of enc?.checks ?? []) {
          if (chk?.id) existingIds.add(chk.id);
        }
      }
    }
    const nextId = (prefix) => {
      let id = makeImportId(prefix);
      while (existingIds.has(id)) id = makeImportId(prefix);
      existingIds.add(id);
      return id;
    };
    let sort = Math.max(0, ...(existingState?.tabs ?? []).map(t => Number(t?.sort) || 0));
    return tabs.map(sourceTab => {
      const importedTab = foundry.utils.deepClone(sourceTab);
      importedTab.id = nextId('tab');
      importedTab.sort = sort += 100;
      importedTab.name = String(importedTab.name ?? 'Imported Tab');
      importedTab.encounters = (importedTab.encounters ?? []).map(enc => {
        const importedEnc = foundry.utils.deepClone(enc);
        importedEnc.id = nextId('enc');
        importedEnc.checks = (importedEnc.checks ?? []).map(chk => {
          const importedChk = foundry.utils.deepClone(chk);
          importedChk.id = nextId('chk');
          return importedChk;
        });
        return importedEnc;
      });
      return importedTab;
    });
  };

  const content = `
    <div class="msk-json-tools">
      <div class="msk-json-top">
        <div class="msk-json-col">
          <div class="msk-json-title">Export</div>
          <div class="msk-json-grid msk-json-grid-3">
            <button type="button" data-action="exp-tab" class="msk-json-btn msk-json-btn-export">Selected Tab</button>
            <button type="button" data-action="exp-all" class="msk-json-btn msk-json-btn-export">All Tabs</button>
            <button type="button" data-action="dl-json" class="msk-json-btn msk-json-btn-export">Download</button>
          </div>
        </div>

        <div class="msk-json-col">
          <div class="msk-json-title">Import <span class="msk-muted">(GM only)</span></div>
          <div class="msk-json-grid msk-json-grid-2">
            <button type="button" data-action="imp-tab" class="msk-json-btn msk-json-btn-import">Into “${foundry.utils.escapeHTML(tabName)}”</button>
            <button type="button" data-action="imp-append" class="msk-json-btn msk-json-btn-import">Add as New</button>
            <button type="button" data-action="imp-all" class="msk-json-btn msk-json-btn-import">All Tabs</button>
          </div>
        </div>
      </div>

      <div class="msk-json-fileRow">
        <input type="file" name="jsonFile" accept="application/json,.json" />
        <button type="button" data-action="load-file" class="msk-json-btn msk-json-btn-import">Load File</button>
      </div>
      <textarea name="json" rows="16" class="msk-json-text" spellcheck="false" placeholder="Click Export to generate JSON, or paste JSON here to import."></textarea>
      <div class="msk-json-help">Paste JSON or load a .json file. "Add as New" appends imported tab data without overwriting existing tabs.</div>
    </div>
  `;

  const dlg = new foundry.applications.api.DialogV2({
    window: { title: `${MSK.ABBR}: JSON Tools` },
    position: { width: 620 },
    content,
    buttons: [{ action: 'close', label: 'Close', default: true }]
  });

  await dlg.render({ force: true });

  const root = (dlg.element instanceof HTMLElement)
    ? dlg.element
    : (dlg.element?.[0] instanceof HTMLElement)
      ? dlg.element[0]
      : null;
  if (!root) return;

  const ta = root.querySelector('textarea[name="json"]');
  const fileInput = root.querySelector('input[name="jsonFile"]');
  const getText = () => (ta?.value ?? '').trim();
  const setText = (v) => { if (ta) ta.value = v ?? ''; };
  const readSelectedFile = async () => {
    const file = fileInput?.files?.[0];
    if (!file) {
      ui.notifications.warn(`${MSK.ABBR}: Choose a JSON file first.`);
      return false;
    }
    try {
      setText(await file.text());
      ui.notifications.info(`${MSK.ABBR}: Loaded ${file.name}.`);
      return true;
    } catch (err) {
      ui.notifications.error(`${MSK.ABBR}: Could not read file.`);
      console.error(err);
      return false;
    }
  };

  let lastExportMode = 'tab';

  const sanitizeName = (s) => String(s ?? 'tab')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\-_.]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '') || 'tab';

  const timestamp = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  };

  const downloadName = () => {
    const ts = timestamp();
    if (lastExportMode === 'all') return `msk-all-tabs-${ts}.json`;
    return `msk-tab-${sanitizeName(tabName)}-${ts}.json`;
  };

  setText(exportTab());
  lastExportMode = 'tab';

  fileInput?.addEventListener('change', async () => {
    await readSelectedFile();
  });

  root.addEventListener('click', async (ev) => {
    // Foundry's own Close buttons have a data-action too.
    const btn = ev.target?.closest?.('.msk-json-tools button[data-action]');
    if (!btn) return;
    ev.preventDefault();

    const action = btn.dataset.action;

    if (action === 'exp-tab') {
      setText(exportTab());
      lastExportMode = 'tab';
      return;
    }

    if (action === 'exp-all') {
      setText(exportAll());
      lastExportMode = 'all';
      return;
    }

    if (action === 'dl-json') {
      const data = getText() || exportTab();
      const filename = downloadName();
      if (globalThis.saveDataToFile) {
        globalThis.saveDataToFile(data, 'application/json', filename);
        return;
      }
      const blob = new Blob([data], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }

    if (action === 'load-file') {
      await readSelectedFile();
      return;
    }

    if (!game.user.isGM) {
      ui.notifications.warn(`${MSK.ABBR}: Only a GM can import.`);
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(getText());
    } catch (err) {
      ui.notifications.error(`${MSK.ABBR}: Invalid JSON.`);
      console.error(err);
      return;
    }

    if (action === 'imp-tab') {
      if (!tab?.id) {
        ui.notifications.error(`${MSK.ABBR}: No tab selected.`);
        return;
      }

      const ok = await confirmDialogV2({
        title: 'Import Selected Tab',
        content: '<p>This replaces the selected tab with the imported data.</p>',
        yes: 'Import Tab',
        no: 'Cancel',
        defaultYes: false,
      });
      if (!ok) return;

      const next = foundry.utils.deepClone(this.mskState);
      const incomingTab = Array.isArray(parsed?.tabs)
        ? (parsed.tabs.find(t => t?.id === tab.id) ?? null)
        : parsed;

      if (!isTab(incomingTab)) {
        ui.notifications.error(`${MSK.ABBR}: JSON is not a tab export.`);
        return;
      }

      const migratedIncoming = ensureMigratedState({ schemaVersion: this.mskState?.schemaVersion ?? 2, tabs: [incomingTab] });
      const incomingTabNormalized = migratedIncoming?.tabs?.[0] ?? incomingTab;

      const idx = next.tabs?.findIndex?.(t => t?.id === tab.id) ?? -1;
      if (idx < 0) {
        ui.notifications.error(`${MSK.ABBR}: Selected tab not found in state.`);
        return;
      }

      next.tabs[idx] = foundry.utils.mergeObject(next.tabs[idx], incomingTabNormalized, { inplace: false, overwrite: true, insertKeys: true, insertValues: true });
      // It stays the same tab. The id in the file may belong to another one, and posted cards use it.
      next.tabs[idx].id = tab.id;
      next.tabs[idx].sort = this.mskState.tabs[idx].sort;

      this.mskState = next;
      this._applySelectionFallbacks();
      await this._save();
      ui.notifications.info(`${MSK.ABBR}: Imported tab.`);
      this.render({ force: true });
      return;
    }

    if (action === 'imp-append') {
      const incomingTabs = normalizeImportedTabs(parsed);
      if (!incomingTabs.length) {
        ui.notifications.error(`${MSK.ABBR}: JSON does not contain importable tab data.`);
        return;
      }

      const ok = await confirmDialogV2({
        title: 'Add Imported Tabs',
        content: `<p>This adds ${incomingTabs.length} imported tab${incomingTabs.length === 1 ? '' : 's'} without replacing current MSK data.</p>`,
        yes: 'Add Tabs',
        no: 'Cancel',
        defaultYes: false,
      });
      if (!ok) return;

      const next = ensureMigratedState(this.mskState);
      next.tabs ??= [];
      const appendedTabs = cloneTabsForAppend(incomingTabs, next);
      next.tabs.push(...appendedTabs);
      next.uiState ??= { lastTabId: null, lastEncounterIdByTab: {} };
      next.uiState.lastEncounterIdByTab ??= {};
      next.uiState.lastTabId = appendedTabs[0]?.id ?? next.uiState.lastTabId;
      for (const appendedTab of appendedTabs) {
        next.uiState.lastEncounterIdByTab[appendedTab.id] = appendedTab.encounters?.[0]?.id ?? null;
      }
      if (next.__didMigrate) delete next.__didMigrate;

      this.mskState = next;
      await this._save();
      this._saveUiState();
      this.selected.tabId = appendedTabs[0]?.id ?? this.selected.tabId;
      this.selected.encounterId = appendedTabs[0]?.encounters?.[0]?.id ?? null;
      ui.notifications.info(`${MSK.ABBR}: Added ${appendedTabs.length} imported tab${appendedTabs.length === 1 ? '' : 's'}.`);
      this.render({ force: true });
      return;
    }

    if (action === 'imp-all') {
      if (!Array.isArray(parsed?.tabs) || !parsed.tabs.every(isTab)) {
        ui.notifications.error(`${MSK.ABBR}: JSON is not a full export.`);
        return;
      }

      const ok = await confirmDialogV2({
        title: 'Import All Tabs',
        content: '<p>This replaces all MSK tabs with the imported data.</p>',
        yes: 'Import All',
        no: 'Cancel',
        defaultYes: false,
      });
      if (!ok) return;
      const migratedAll = ensureMigratedState(parsed);
      if (migratedAll.__didMigrate) delete migratedAll.__didMigrate;
      this.mskState = migratedAll;
      this._applySelectionFallbacks();
      await this._save();
      ui.notifications.info(`${MSK.ABBR}: Imported all tabs.`);
      this.render({ force: true });
    }
  });
}
