/**
 * Heroes Unbound! - Foundry VTT System
 * A dice-pool superhero RPG system (D6 by default, D10 alternate)
 */

/* ------------------------------------ */
/* Foundry API references                */
/* ------------------------------------ */
// Since v13 Foundry wants its classes reached through the namespaced paths
// below; the old bare globals (ActorSheet, Dialog, Actors, ...) only survive
// as deprecation shims. Resolve each one once, here, so the rest of the file
// never touches a deprecated global. The bare global is kept only as a
// fallback in case a path ever moves.
function huResolve(path, globalName) {
  return foundry.utils.getProperty(globalThis, path) ?? globalThis[globalName];
}
const HUActorSheet       = huResolve('foundry.appv1.sheets.ActorSheet', 'ActorSheet');
const HUItemSheet        = huResolve('foundry.appv1.sheets.ItemSheet', 'ItemSheet');
const HUFormApplication  = huResolve('foundry.appv1.api.FormApplication', 'FormApplication');
const HUDialog           = huResolve('foundry.appv1.api.Dialog', 'Dialog');
const HUActors           = huResolve('foundry.documents.collections.Actors', 'Actors');
const HUItems            = huResolve('foundry.documents.collections.Items', 'Items');
const HUTextEditor       = huResolve('foundry.applications.ux.TextEditor', 'TextEditor');
const HUFilePickerBase   = huResolve('foundry.applications.apps.FilePicker', 'FilePicker');
const huLoadTemplates    = huResolve('foundry.applications.handlebars.loadTemplates', 'loadTemplates');

/** The configured FilePicker class (respects modules that replace it). */
function huFilePicker() {
  return HUFilePickerBase?.implementation ?? HUFilePickerBase;
}

/** Integer re-sort for drag-to-reorder, wherever this Foundry version keeps it. */
function huIntegerSort(source, options) {
  const fn = foundry.utils.performIntegerSort
    ?? foundry.utils.SortingHelpers?.performIntegerSort
    ?? globalThis.SortingHelpers?.performIntegerSort;
  return fn(source, options);
}

/* ------------------------------------ */
/* Shared helpers                        */
/* ------------------------------------ */

/**
 * Derive CURRENT for each Resistance from MAX minus accumulated Damage and
 * Fatigue consequences (each consequence = 1D). Floored at 0D. Mutates and
 * returns the resistances object so it can be used directly in a sheet context.
 */
function deriveResistanceCurrent(resistances) {
  // NOTE: Current is now a manually-edited value (players lower it directly when
  // they take consequences). We no longer derive it from damage/fatigue.
  // This function now only ensures each resistance has a sane current default.
  if (!resistances) return resistances;
  for (const key in resistances) {
    const res = resistances[key];
    if (!res) continue;
    if (res.current === undefined || res.current === null || res.current === '') {
      res.current = res.max;
    }
  }
  return resistances;
}

/**
 * Size each hero resistance's fatigueBoxes array to that resistance's MAX dice,
 * preserving existing checked states. Pure memory aid — does not affect Current.
 */
function syncResistanceFatigueBoxes(resistances) {
  if (!resistances) return resistances;
  for (const key in resistances) {
    const res = resistances[key];
    if (!res || res.max === undefined) continue;
    const maxMatch = res.max.toString().match(/(\d+)/);
    const maxDice = maxMatch ? parseInt(maxMatch[1]) : 0;
    const prev = Array.isArray(res.fatigueBoxes) ? res.fatigueBoxes : [];
    const boxes = new Array(maxDice).fill(false);
    for (let i = 0; i < Math.min(maxDice, prev.length); i++) {
      boxes[i] = !!prev[i];
    }
    res.fatigueBoxes = boxes;
  }
  return resistances;
}

/**
 * Reconcile a Resistance's fatigue boxes against its Max and Current.
 *
 * INVARIANT: a checked box is one die of Current that Fatigue is holding down,
 * and that rest will give back. So checked boxes can never exceed the dice
 * actually missing from Current (Max - Current); the remainder is damage,
 * which the boxes know nothing about.
 *
 * Two things can break that invariant, and both are repaired here:
 *   1. Max drops far enough to truncate a checked box off the end. That die
 *      would otherwise be lost with nothing on screen to explain it, so it is
 *      returned to Current.
 *   2. Current is edited upward past what damage alone accounts for. The excess
 *      checked boxes are cleared, highest index first.
 *
 * Returns the corrected boxes array and Current (in dice, not "XD" strings).
 */
function reconcileFatigue(prevBoxes, maxDice, curDice) {
  const prev = Array.isArray(prevBoxes) ? prevBoxes : [];

  // 1. Resize to Max; a checked box falling off the end gives its die back.
  const boxes = new Array(maxDice).fill(false);
  for (let i = 0; i < Math.min(maxDice, prev.length); i++) boxes[i] = !!prev[i];
  let restored = 0;
  for (let i = maxDice; i < prev.length; i++) if (prev[i]) restored++;
  let current = Math.min(maxDice, Math.max(0, curDice + restored));

  // 2. Clear any checked boxes Current can no longer account for.
  const allowed = Math.max(0, maxDice - current);
  let checked = boxes.filter(Boolean).length;
  for (let i = boxes.length - 1; i >= 0 && checked > allowed; i--) {
    if (boxes[i]) { boxes[i] = false; checked--; }
  }

  return { boxes, current, checked };
}

/**
 * Max→Current delta follow. Given a sheet's actor, a formData object, and a list
 * of resistance keys, for each key whose ".max" is changing (and whose ".current"
 * is NOT being explicitly set in the same submit), shift current by the same
 * delta as max (floored at 0). Parses/writes "<n>D" strings.
 */
function applyMaxDeltaToCurrent(actor, formData, keys, parseDice) {
  for (const key of keys) {
    const maxField = `system.resistances.${key}.max`;
    const curField = `system.resistances.${key}.current`;
    if (formData[maxField] === undefined) continue;
    const oldMax = parseDice(foundry.utils.getProperty(actor, maxField));
    const newMax = parseDice(formData[maxField]);
    const delta = newMax - oldMax;
    if (delta === 0) continue;
    const storedCur = parseDice(foundry.utils.getProperty(actor, curField));
    const submittedCur = formData[curField] !== undefined ? parseDice(formData[curField]) : storedCur;
    // Only auto-shift if the user didn't hand-edit Current in the same submit.
    if (submittedCur !== storedCur) continue;
    formData[curField] = `${Math.max(0, storedCur + delta)}D`;
  }
  return formData;
}

/* ------------------------------------ */
/* Initialize System                     */
/* ------------------------------------ */

/**
 * Settings form for the custom palette.
 *
 * Client-scoped like the theme setting itself, so one player running a custom
 * palette doesn't change anyone else's sheets.
 */
/**
 * Adds a Theme control to an actor sheet's title bar. Shared by all four sheet
 * classes rather than duplicated into each.
 */
function huAddThemeHeaderButton(sheet, buttons) {
  if (!sheet.actor?.isOwner) return buttons;
  buttons.unshift({
    label: 'Theme',
    class: 'hu-sheet-theme',
    icon: 'fas fa-palette',
    onclick: () => huPromptSheetTheme(sheet.actor)
  });
  return buttons;
}

async function huPromptSheetTheme(actor) {
  const current = actor.getFlag('heroes-unbound-d10', 'sheetTheme') || '';
  const choices = game.settings.settings.get('heroes-unbound-d10.colorTheme').choices;
  const options = ['<option value=""' + (current ? '' : ' selected') + '>&mdash; use my Color Theme &mdash;</option>']
    .concat(Object.entries(choices).map(([id, label]) =>
      `<option value="${id}"${id === current ? ' selected' : ''}>${label}</option>`)).join('');

  const content = `<form><div class="form-group">
      <label>Theme for this sheet</label>
      <div class="form-fields"><select name="sheetTheme">${options}</select></div>
      <p class="notes">Stored on the actor, so this sheet keeps its look wherever it opens.
      Anyone who has turned on "Always Use My Theme" will see their own instead.</p>
    </div></form>`;

  const picked = await HUDialog.prompt({
    title: `Sheet Theme \u2014 ${actor.name}`,
    content,
    label: 'Apply',
    callback: html => html.find('[name="sheetTheme"]').val(),
    rejectClose: false
  });
  if (picked === null || picked === undefined) return;

  if (picked === '') await actor.unsetFlag('heroes-unbound-d10', 'sheetTheme');
  else await actor.setFlag('heroes-unbound-d10', 'sheetTheme', picked);
}

class HUCustomThemeConfig extends HUFormApplication {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: 'hu-custom-theme-config',
      title: 'Heroes Unbound! \u2014 Custom Theme',
      template: 'systems/heroes-unbound-d10/templates/settings/custom-theme.hbs',
      width: 520,
      height: 'auto',
      closeOnSubmit: true,
      resizable: true
    });
  }

  getData() {
    const stored = game.settings.get('heroes-unbound-d10', 'customPalette') || {};
    const palette = foundry.utils.mergeObject(huDefaultPalette(), stored, { inplace: false });

    const groups = [];
    for (const field of HU_CUSTOM_FIELDS) {
      let group = groups.find(g => g.label === field.group);
      if (!group) { group = { label: field.group, fields: [] }; groups.push(group); }
      group.fields.push({
        key: field.key,
        label: field.label,
        hint: field.hint || '',
        value: palette[field.key],
        isRange: !!field.range,
        min: field.range ? field.range[0] : null,
        max: field.range ? field.range[1] : null,
        step: field.range ? field.range[2] : null,
        unit: field.unit || ''
      });
    }

    const presets = Object.entries(HU_PRESET_PALETTES).map(([id, p]) => ({ id, label: p.label }));
    return { groups, presets };
  }

  activateListeners(html) {
    super.activateListeners(html);

    const readContrast = () => {
      const get = k => html.find(`[data-hu-field="${k}"]`).val();
      const pairs = {
        banner: [get('banner-text'), get('banner'), 3.0],
        text:   [get('text'),        get('panel'),  4.5],
        ink:    [get('ink'),         get('paper'),  4.5]
      };
      for (const [name, [a, b, floor]] of Object.entries(pairs)) {
        const ratio = huContrast(a, b);
        const li = html.find(`.hu-contrast li[data-pair="${name}"]`);
        const poor = ratio < floor;
        li.toggleClass('is-poor', poor);
        li.find('.hu-c-val')
          .text(`${ratio.toFixed(2)}:1`)
          .attr('data-note', poor ? `below ${floor}` : '');
      }
    };

    // Colour swatch and hex box stay in step, both ways.
    html.find('input[type="color"]').on('input', ev => {
      const key = ev.currentTarget.dataset.huField;
      html.find(`[data-hu-hex="${key}"]`).val(ev.currentTarget.value);
      readContrast();
    });
    html.find('.hu-hex').on('change', ev => {
      const key = ev.currentTarget.dataset.huHex;
      const v = ev.currentTarget.value.trim();
      if (/^#[0-9a-f]{6}$/i.test(v)) html.find(`[data-hu-field="${key}"]`).val(v);
      else ev.currentTarget.value = html.find(`[data-hu-field="${key}"]`).val();
      readContrast();
    });
    html.find('input[type="range"]').on('input', ev => {
      const key = ev.currentTarget.dataset.huField;
      const f = HU_CUSTOM_FIELDS.find(x => x.key === key);
      html.find(`.hu-range-out[data-for="${key}"]`).text(`${ev.currentTarget.value}${f?.unit || ''}`);
    });

    html.find('#hu-seed-apply').on('click', () => {
      const id = html.find('#hu-seed').val();
      const preset = HU_PRESET_PALETTES[id];
      if (!preset) return ui.notifications.warn('Pick a preset to copy from first.');
      for (const field of HU_CUSTOM_FIELDS) {
        const v = preset[field.key];
        if (v === undefined) continue;
        html.find(`[data-hu-field="${field.key}"]`).val(v);
        html.find(`[data-hu-hex="${field.key}"]`).val(v);
        if (field.range) html.find(`.hu-range-out[data-for="${field.key}"]`).text(`${v}${field.unit || ''}`);
      }
      readContrast();
      ui.notifications.info(`Copied ${preset.label}. Save to apply.`);
    });

    readContrast();
  }

  async _updateObject(event, formData) {
    const palette = {};
    for (const field of HU_CUSTOM_FIELDS) {
      if (formData[field.key] !== undefined) palette[field.key] = formData[field.key];
    }
    await game.settings.set('heroes-unbound-d10', 'customPalette', palette);

    // Repaint immediately if the custom theme is the one in use
    if (huResolveTheme(game.settings.get('heroes-unbound-d10', 'colorTheme')) === 'custom') {
      huClearCustomPalette();
      huApplyCustomPalette();
      for (const app of Object.values(ui.windows)) if (app?.actor) app.render(false);
    }
  }
}

/* ------------------------------------ */
/* Die Size (D10 default / D6 option)   */
/* ------------------------------------ */

/**
 * The number of faces on the system's dice. Success counting is identical in
 * both modes: 1 = 0 successes, highest face = 2 successes, everything between
 * = 1 success. Falls back to 6 if called before settings are registered.
 */
/* ------------------------------------ */
/* Action Roll Presets                  */
/* ------------------------------------ */

/**
 * Common Actions offered by the Action Roll dialog.
 *
 * Each entry supplies the dialog defaults (pool, tn), the hint shown in the
 * right-hand panel, and a summarize() that turns a finished roll into the
 * action-specific chat line.
 *
 * `sheets: null` means the preset appears on every sheet. To restrict one
 * later, set it to a list of actor types — e.g. sheets: ['hero', 'crowd'] on
 * Rally. The dialog builds its dropdown and its hint list from this table, so
 * nothing else needs to change.
 *
 * To add a sixth action, add an entry. No UI code changes.
 *
 * summarize(ctx) receives:
 *   ctx.total    — successes counted
 *   ctx.tn       — target number used (0 means no TN)
 *   ctx.success  — total >= tn (always true when tn is 0)
 *   ctx.levelNum — Success Level 1-5, or 0 on failure / no TN
 *   ctx.level    — 'Basic' | 'Major' | ..., or '' on failure / no TN
 *   ctx.margin   — successes above the TN (0 when there is no TN)
 * Return an HTML string to append, or null for nothing.
 */
const HU_ACTION_PRESETS = [
  {
    id: 'push',
    label: 'Push the Limits',
    pool: '1D',
    tn: 0,
    sheets: null,
    hint: 'Roll 1D, 2D, or 3D as part of another action. Gain Action Dice equal to your Success Total and suffer that many consequences. Once per Page in combat; as often as you like outside it.',
    summarize: (ctx) =>
      `<p><strong class="hu-callout">Action Dice gained: ${ctx.total}</strong></p>` +
      `<p>Suffer ${ctx.total} consequence${ctx.total === 1 ? '' : 's'}.</p>`
  },
  {
    id: 'knockback',
    label: 'Resist Knockback',
    pool: '0D',
    tn: 1,
    sheets: null,
    hint: 'Roll the relevant Attribute against TN 1. Knockback is reduced by one hex per Success Level. Costs a Dynamic or Movement Action, and cannot be attempted while surprised.',
    summarize: (ctx) => ctx.success
      ? `<p><strong class="hu-callout">Knockback reduced by ${ctx.levelNum} hex${ctx.levelNum === 1 ? '' : 'es'}.</strong></p>`
      : `<p>Knockback is not reduced.</p>`
  },
  {
    id: 'rally',
    label: 'Rally',
    pool: '3D',
    tn: 1,
    sheets: null,
    hint: 'Roll 3D against TN 1. Costs a Dynamic or Movement Action. Once per scene, and only if you have been harmed during it.',
    summarize: (ctx) => ctx.success
      ? (ctx.margin >= 5
          ? `<p><strong class="hu-callout">Beat the TN by 5+: restore all Resistances to full!</strong></p>`
          : `<p><strong class="hu-callout">Restore ${ctx.levelNum}D to Resistances.</strong></p>`
            + `<p>Distribute as you choose, up to each Resistance's full rating.</p>`)
      : `<p>No recovery this time.</p>`
  },
  {
    id: 'assist',
    label: 'Assist Others',
    pool: '0D',
    tn: 3,
    sheets: null,
    hint: 'Roll the relevant Attribute or Power against TN 3. Costs your Dynamic Action, and you cannot assist before your Panel is drawn. The lead hero gains Action Dice equal to your Success Level, spent immediately.',
    summarize: (ctx) => ctx.success
      ? `<p><strong class="hu-callout">Ally gains ${ctx.levelNum} Action ${ctx.levelNum === 1 ? 'Die' : 'Dice'}.</strong></p>`
      : `<p>The assist fails. No Action Dice.</p>`
  },
  {
    id: 'recovery',
    label: 'Healing / Regeneration / Recharge',
    pool: '0D',
    tn: 2,
    sheets: null,
    hint: 'Roll the relevant Power against TN 2.',
    summarize: (ctx) => ctx.success
      ? `<p><strong class="hu-callout">Recovery succeeds (Success Level ${ctx.levelNum}).</strong></p>`
      : `<p>No recovery this time.</p>`
  }
];

function huActionPresets(actorType) {
  return HU_ACTION_PRESETS.filter(p => !p.sheets || p.sheets.includes(actorType));
}

function huActionPreset(id) {
  if (!id) return null;
  return HU_ACTION_PRESETS.find(p => p.id === id) || null;
}

function huActionPresetOptions(actorType) {
  const opts = huActionPresets(actorType)
    .map(p => `<option value="${p.id}">${p.label}</option>`)
    .join('');
  return `<option value="">&mdash;</option>${opts}`;
}

/** Default right-panel content: every available action with its rules text. */
function huActionPresetHintList(actorType) {
  const items = huActionPresets(actorType)
    .map(p => `<li><strong>${p.label}:</strong> ${p.hint}</li>`)
    .join('');
  return `<p style="margin: 0 0 8px 0;"><strong>Common Actions:</strong></p>` +
         `<ul style="margin: 0; padding-left: 18px;">${items}</ul>`;
}

/** Right-panel content once a single preset is chosen. */
function huActionPresetHintOne(preset) {
  return `<p style="margin: 0 0 8px 0;"><strong>${preset.label}</strong></p>` +
         `<p style="margin: 0;">${preset.hint}</p>`;
}

/**
 * Font Awesome class for the current die. FA's free solid set has no d10 glyph,
 * so D10 mode keeps the d20 icon it has always used.
 */
function huDieIcon() {
  return huDieSize() === 6 ? 'fa-dice-d6' : 'fa-dice-d20';
}

function huDieSize() {
  try {
    const v = Number(game.settings.get('heroes-unbound-d10', 'dieSize'));
    return (v === 6 || v === 10) ? v : 6;
  } catch (e) {
    return 6;
  }
}

Hooks.once('init', async function() {
  console.log('Heroes Unbound | Initializing system');

  // Register system settings
  game.settings.register('heroes-unbound-d10', 'systemVersion', {
    name: 'System Version',
    scope: 'world',
    config: false,
    type: String,
    default: '0.1.0'
  });

  // Register color theme setting
  game.settings.register('heroes-unbound-d10', 'colorTheme', {
    name: 'Color Theme',
    hint: 'Choose your preferred color scheme for character sheets',
    scope: 'client',
    config: true,
    type: String,
    choices: {
      'comic': 'Bronze Age',
      'neo-golden': 'Golden Age',
      'neo-silver': 'Silver Age',
      'modern': 'Modern Age',
      'prestige': 'Prestige',
      'chromium': 'Chromium',
      'widescreen': 'Widescreen',
      'painted': 'Painted',
      'noir': 'Noir',
      'custom': 'Custom\u2026'
    },
    default: 'comic',
    onChange: value => {
      applyColorTheme(value);
    }
  });

  // Store for the custom palette. Not shown in the settings list directly —
  // the menu below edits it.
  game.settings.register('heroes-unbound-d10', 'customPalette', {
    scope: 'client',
    config: false,
    type: Object,
    default: huDefaultPalette()
  });

  game.settings.register('heroes-unbound-d10', 'forceOwnTheme', {
    name: 'Always Use My Theme',
    hint: 'Ignore per-sheet themes and render every sheet in the Color Theme chosen above.',
    scope: 'client',
    config: true,
    type: Boolean,
    default: false,
    onChange: () => {
      for (const app of Object.values(ui.windows)) if (app?.actor || app?.item) app.render(false);
    }
  });

  game.settings.registerMenu('heroes-unbound-d10', 'customThemeMenu', {
    name: 'Custom Theme',
    label: 'Edit Custom Theme\u2026',
    hint: 'Set your own stock, ink, banners and item cards. Select "Custom" as the Color Theme to use them.',
    icon: 'fas fa-palette',
    type: HUCustomThemeConfig,
    restricted: false
  });

  // Register Panel Initiative Mode setting (draw-one-at-a-time vs reveal-full-order)
  game.settings.register('heroes-unbound-d10', 'panelInitiativeMode', {
    name: 'Panel Initiative Mode',
    hint: 'Reveal Full Order: the whole Panel order is set at the start of each Page (classic). Draw One at a Time: the GM draws Panels one at a time using the Next Turn arrow; order is hidden until drawn.',
    scope: 'world',
    config: true,
    type: String,
    choices: {
      'reveal': 'Reveal Full Order',
      'draw': 'Draw One at a Time'
    },
    default: 'reveal'
  });

  // Register Die Size setting (D10 standard vs D6 alternate)
  game.settings.register('heroes-unbound-d10', 'dieSize', {
    name: 'Die Size',
    hint: 'Which dice the table rolls. Success counting is the same either way: a 1 is 0 successes, the highest face is 2 successes, everything in between is 1 success. World setting — the GM sets this for everyone.',
    scope: 'world',
    config: true,
    type: Number,
    choices: {
      6: 'D6 (standard)',
      10: 'D10 (alternate)'
    },
    default: 6,
    onChange: () => {
      for (const app of Object.values(ui.windows)) {
        if (app?.actor) app.render(false);
      }
    }
  });

  // Configure system
  CONFIG.HUD10 = {
    systemId: 'heroes-unbound-d10',
    systemTitle: 'Heroes Unbound!'
  };

  // Configure Actor type labels for Foundry v13
  CONFIG.Actor.typeLabels = {
    hero: 'TYPES.Actor.hero',
    crowd: 'TYPES.Actor.crowd',
    baseops: 'TYPES.Actor.baseops',
    vehicle: 'TYPES.Actor.vehicle'
  };

  // Register sheet applications
  HUActors.unregisterSheet('core', HUActorSheet);
  HUActors.registerSheet('heroes-unbound-d10', HeroSheet, {
    types: ['hero'],
    makeDefault: true,
    label: 'TYPES.Actor.hero'
  });
  HUActors.registerSheet('heroes-unbound-d10', CrowdSheet, {
    types: ['crowd'],
    makeDefault: true,
    label: 'TYPES.Actor.crowd'
  });
  HUActors.registerSheet('heroes-unbound-d10', BaseSheet, {
    types: ['baseops'],
    makeDefault: true,
    label: 'TYPES.Actor.baseops'
  });
  HUActors.registerSheet('heroes-unbound-d10', VehicleSheet, {
    types: ['vehicle'],
    makeDefault: true,
    label: 'TYPES.Actor.vehicle'
  });

  HUItems.unregisterSheet('core', HUItemSheet);
  HUItems.registerSheet('heroes-unbound-d10', SituationSheet, {
    types: ['situation'],
    makeDefault: true,
    label: 'HUD10.Item.Situation'
  });
  HUItems.registerSheet('heroes-unbound-d10', SpecializationSheet, {
    types: ['specialization'],
    makeDefault: true,
    label: 'HUD10.Item.Specialization'
  });
  HUItems.registerSheet('heroes-unbound-d10', PowerSheet, {
    types: ['power'],
    makeDefault: true,
    label: 'HUD10.Item.Power'
  });
  HUItems.registerSheet('heroes-unbound-d10', QualitySheet, {
    types: ['qual'],
    makeDefault: true,
    label: 'HUD10.Item.Quality'
  });

  // Preload Handlebars templates
  await preloadHandlebarsTemplates();

  // ============================
  // Panel Initiative System
  // ============================
  // Two modes (see the 'panelInitiativeMode' setting):
  //   'reveal' — classic: shuffle the whole order at the start of each round.
  //   'draw'   — draw one Panel at a time; order hidden until drawn.

  function huPanelMode() {
    try { return game.settings.get('heroes-unbound-d10', 'panelInitiativeMode'); }
    catch (e) { return 'reveal'; }
  }

  // ---- REVEAL MODE (classic) ----
  async function shufflePanels(combat) {
    const combatantIds = combat.combatants.map(c => c.id);
    for (let i = combatantIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [combatantIds[i], combatantIds[j]] = [combatantIds[j], combatantIds[i]];
    }
    const updates = combatantIds.map((id, index) => ({
      _id: id,
      initiative: combatantIds.length - index
    }));
    await combat.updateEmbeddedDocuments('Combatant', updates);
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><h3>Panel Draw</h3><p>Panels shuffled — new Panel order!</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  // ---- DRAW MODE (one at a time) ----
  async function huResetDrawRound(combat) {
    const updates = combat.combatants.map(c => ({ _id: c.id, initiative: null }));
    try { await combat.updateEmbeddedDocuments('Combatant', updates, { turnEvents: false }); }
    catch (e) { await combat.updateEmbeddedDocuments('Combatant', updates); }
    // Clear per-round flags.
    for (const c of combat.combatants) {
      if (c.getFlag('heroes-unbound-d10', 'holding')) await c.unsetFlag('heroes-unbound-d10', 'holding');
      if (c.getFlag('heroes-unbound-d10', 'seized')) await c.unsetFlag('heroes-unbound-d10', 'seized');
    }
    // No one is current until the first Panel is drawn.
    try { await combat.update({ turn: null }); } catch (e) { /* non-fatal */ }
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><h3>New Page</h3><p>Panels are in the bag. The GM draws one at a time.</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  async function huDrawOnePanel(combat) {
    const undrawn = combat.combatants.filter(c => c.initiative === null || c.initiative === undefined);
    if (undrawn.length === 0) return null;
    const drawnCount = combat.combatants.size - undrawn.length;
    const drawOrder = drawnCount + 1; // 1st draw, 2nd draw, …
    // Store as a DESCENDING value from a high base so Foundry's descending sort
    // keeps draw #1 on top and appends each new draw BELOW it. We convert this
    // back to the human draw number (1, 2, 3…) at display time.
    const HU_DRAW_BASE = 1000;
    const initiativeValue = HU_DRAW_BASE - (drawOrder - 1);
    const pick = undrawn[Math.floor(Math.random() * undrawn.length)];
    await combat.setInitiative(pick.id, initiativeValue);
    // Move the turn pointer to the just-drawn combatant so Foundry highlights
    // them as current. The sort order has changed, so find their index in the
    // freshly-computed turn array.
    await huSetCurrentTo(combat, pick.id);
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><h3>Panel Drawn</h3><p><strong>${pick.name}</strong> is up!</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
    return pick;
  }

  // Set the combat's current turn to a specific combatant by id, using its index
  // in the freshly-sorted turn order (which may have just changed).
  async function huSetCurrentTo(combat, combatantId) {
    try {
      const turns = combat.setupTurns();
      const idx = turns.findIndex(t => t.id === combatantId);
      if (idx >= 0) await combat.update({ turn: idx });
    } catch (e) {
      console.warn('Heroes Unbound | could not set current turn:', e);
    }
  }

  Combat.prototype.rollInitiative = async function(ids, options = {}) {
    if (huPanelMode() === 'draw') { await huResetDrawRound(this); return this; }
    await shufflePanels(this);
    return this;
  };

  Combat.prototype.rollAll = async function(options = {}) {
    if (huPanelMode() === 'draw') { await huResetDrawRound(this); return this; }
    await shufflePanels(this);
    return this;
  };

  const huOriginalNextTurn = Combat.prototype.nextTurn;
  Combat.prototype.nextTurn = async function() {
    if (huPanelMode() === 'draw' && game.user.isGM) {
      const undrawn = this.combatants.filter(c => c.initiative === null || c.initiative === undefined);
      if (undrawn.length > 0) { await huDrawOnePanel(this); return this; }
      return this.nextRound();
    }
    return huOriginalNextTurn.call(this);
  };

  // In draw mode, control tracker ordering: drawn combatants sort by their draw
  // value (descending = draw order top-to-bottom); undrawn combatants fall below
  // and sort alphabetically by name. In reveal mode, defer to default behavior.
  const huOriginalSort = Combat.prototype._sortCombatants;
  Combat.prototype._sortCombatants = function(a, b) {
    if (huPanelMode() === 'draw') {
      const aDrawn = a.initiative !== null && a.initiative !== undefined;
      const bDrawn = b.initiative !== null && b.initiative !== undefined;
      if (aDrawn && bDrawn) return b.initiative - a.initiative;  // draw order
      if (aDrawn && !bDrawn) return -1;                          // drawn above undrawn
      if (!aDrawn && bDrawn) return 1;
      // both undrawn → alphabetical by name
      return (a.name || '').localeCompare(b.name || '');
    }
    return huOriginalSort.call(this, a, b);
  };

  Hooks.on('updateCombat', async (combat, change, options, userId) => {
    if (change.round !== undefined && change.round > 1 && game.user.isGM) {
      if (huPanelMode() === 'draw') { await huResetDrawRound(combat); }
      else { await shufflePanels(combat); }
    }
  });

  Hooks.on('combatStart', async (combat) => {
    if (!game.user.isGM) return;
    if (huPanelMode() === 'draw') { await huResetDrawRound(combat); }
  });

  function huGetSuperSpeedUses(combatant) {
    try {
      const actor = combatant.actor;
      if (!actor) return null;
      const power = actor.items.find(i =>
        i.type === 'power' && /super\s*speed/i.test(i.name || '') && i.system?.hasUses);
      if (!power) return null;
      const uses = Array.isArray(power.system.uses) ? power.system.uses : [];
      const remaining = uses.filter(u => !u).length;
      return { power, remaining, uses };
    } catch (e) { return null; }
  }

  async function huSeizePanel(combat, combatant) {
    if (!game.user.isGM && !combatant.actor?.isOwner) {
      ui.notifications?.warn('Only the GM or the speedster may Seize.'); return;
    }
    const speed = huGetSuperSpeedUses(combatant);
    if (!speed || speed.remaining <= 0) { ui.notifications?.warn('No Super Speed uses remaining.'); return; }
    const uses = [...speed.uses];
    const idx = uses.findIndex(u => !u);
    if (idx >= 0) uses[idx] = true;
    await speed.power.update({ 'system.uses': uses });
    const drawn = combat.combatants.filter(c => c.initiative !== null && c.initiative !== undefined);
    const currentMin = drawn.length ? Math.min(...drawn.map(c => c.initiative)) : 1;
    // Slot the seizer JUST ABOVE the just-drawn combatant (the one at currentMin):
    // a higher initiative value sorts higher on the descending tracker, so
    // currentMin + 0.5 puts Slipstream directly above the person she interrupts.
    await combat.setInitiative(combatant.id, currentMin + 0.5);
    await combatant.setFlag('heroes-unbound-d10', 'seized', true);
    await huSetCurrentTo(combat, combatant.id);
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><h3>⚡ Seize the Panel!</h3><p><strong>${combatant.name}</strong> uses Super Speed and acts now.</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  async function huHold(combat, combatant) {
    await combatant.setFlag('heroes-unbound-d10', 'holding', true);
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><p><strong>${combatant.name}</strong> holds their action.</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  async function huActNow(combat, combatant) {
    await combatant.unsetFlag('heroes-unbound-d10', 'holding');
    const drawn = combat.combatants.filter(c => c.initiative !== null && c.initiative !== undefined);
    const currentMin = drawn.length ? Math.min(...drawn.map(c => c.initiative)) : 1;
    // Slot just above the current actor so they act now, ahead of them.
    await combat.setInitiative(combatant.id, currentMin + 0.5);
    await huSetCurrentTo(combat, combatant.id);
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><p><strong>${combatant.name}</strong> acts now.</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  Hooks.on('renderCombatTracker', (app, html, data) => {
    try {
      if (huPanelMode() !== 'draw') return;
      const combat = game.combat;
      if (!combat) return;
      const root = html instanceof HTMLElement ? html : html[0];
      if (!root) return;
      const rows = root.querySelectorAll('[data-combatant-id]');
      rows.forEach(row => {
        const id = row.dataset.combatantId;
        const c = combat.combatants.get(id);
        if (!c) return;

        // Click-to-make-current: because draw mode decouples the highlight from
        // Foundry's native selection, a plain click no longer sets the current
        // turn. Restore that for the GM so they can manually give a combatant the
        // spotlight (e.g. letting an interrupted combatant finally act). Only
        // applies to already-drawn combatants; clicking an undrawn "?" does
        // nothing (they haven't been drawn yet).
        if (game.user.isGM && !row.dataset.huClickBound) {
          row.dataset.huClickBound = '1';
          const nameEl = row.querySelector('.token-name, .combatant-name') || row;
          nameEl.addEventListener('click', async (ev) => {
            // Don't hijack clicks on our own control buttons.
            if (ev.target.closest('.hu-seize-btn, .hu-hold-btn, .combatant-control')) return;
            const drawn = c.initiative !== null && c.initiative !== undefined;
            if (!drawn) return;
            ev.preventDefault(); ev.stopPropagation();
            await huSetCurrentTo(combat, c.id);
          });
        }

        const initEl = row.querySelector('.token-initiative, .combatant-initiative, .initiative');
        if (initEl) {
          if (c.initiative === null || c.initiative === undefined) {
            initEl.textContent = '?';
            initEl.classList.add('hu-order-hidden');
          } else {
            // Stored value is a descending-from-base number; convert back to the
            // human draw order (1, 2, 3…). Non-integer values (Seize / Act Now
            // fractional inserts) show a lightning glyph instead of a number.
            const HU_DRAW_BASE = 1000;
            const val = Number.isInteger(c.initiative)
              ? String(HU_DRAW_BASE - c.initiative + 1)
              : '↯';
            initEl.textContent = val;
            initEl.classList.remove('hu-order-hidden');
          }
        }
        const speed = huGetSuperSpeedUses(c);
        if (speed && speed.remaining > 0 && (c.initiative === null || c.initiative === undefined)) {
          if (!row.querySelector('.hu-seize-btn')) {
            const btn = document.createElement('a');
            btn.className = 'hu-seize-btn';
            btn.title = 'Seize the Panel (Super Speed)';
            btn.innerHTML = '⚡';
            btn.addEventListener('click', async (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              await huSeizePanel(combat, c);
            });
            (row.querySelector('.combatant-controls') || row).prepend(btn);
          }
        }
        if (!row.querySelector('.hu-hold-btn')) {
          const held = c.getFlag('heroes-unbound-d10', 'holding');
          const btn = document.createElement('a');
          btn.className = 'hu-hold-btn';
          if (held) {
            btn.title = 'Act Now (resume held turn)'; btn.innerHTML = '▶';
            btn.addEventListener('click', async (ev) => { ev.preventDefault(); ev.stopPropagation(); await huActNow(combat, c); });
          } else {
            btn.title = 'Hold (delay your turn)'; btn.innerHTML = '⏸';
            btn.addEventListener('click', async (ev) => { ev.preventDefault(); ev.stopPropagation(); await huHold(combat, c); });
          }
          (row.querySelector('.combatant-controls') || row).prepend(btn);
        }
        if (c.getFlag('heroes-unbound-d10', 'holding')) row.classList.add('hu-holding');
        else row.classList.remove('hu-holding');
      });
    } catch (err) {
      console.warn('Heroes Unbound | draw-mode tracker render skipped:', err);
    }
  });

  // Register Handlebars helpers
  registerHandlebarsHelpers();
});

/* ------------------------------------ */
/* Handlebars Templates                  */
/* ------------------------------------ */

async function preloadHandlebarsTemplates() {
  // Every sheet is a single self-contained template; there are no partials
  // to preload. Kept as a hook point in case partials return.
  return huLoadTemplates([]);
}

function registerHandlebarsHelpers() {
  Handlebars.registerHelper('dieIcon', function() {
    return huDieIcon();
  });

  Handlebars.registerHelper('capitalize', function(str) {
    if (typeof str !== 'string') return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  });

  Handlebars.registerHelper('uppercase', function(str) {
    if (typeof str !== 'string') return '';
    return str.toUpperCase();
  });

  Handlebars.registerHelper('eq', function(a, b) {
    return a === b;
  });

  // Format item names: parentheses and colons trigger regular weight text
  Handlebars.registerHelper('formatItemName', function(name) {
    if (typeof name !== 'string' || !name) return '';
    
    // Escape HTML to prevent XSS
    const escapeHtml = (str) => {
      return str.replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
    };
    
    const escaped = escapeHtml(name);
    
    // Check for colon first - everything after (and including) colon is regular
    const colonIndex = escaped.indexOf(':');
    if (colonIndex !== -1) {
      const boldPart = escaped.substring(0, colonIndex);
      const regularPart = escaped.substring(colonIndex);
      // Still process parentheses in the bold part
      const processedBold = boldPart.replace(/(\([^)]*\))/g, '<span class="item-name-regular">$1</span>');
      return new Handlebars.SafeString(processedBold + '<span class="item-name-regular">' + regularPart + '</span>');
    }
    
    // No colon - just process parentheses
    const processed = escaped.replace(/(\([^)]*\))/g, '<span class="item-name-regular">$1</span>');
    return new Handlebars.SafeString(processed);
  });
}

/* ------------------------------------ */
/* Actor Sheet                           */
/* ------------------------------------ */

class HeroSheet extends HUActorSheet {
  _getHeaderButtons() {
    return huAddThemeHeaderButton(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'hero'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/hero-sheet.hbs',
      width: 800,
      height: 800,
      resizable: true,
      tabs: [{
        navSelector: '.sheet-tabs',
        contentSelector: '.sheet-body',
        initial: 'title'
      }],
      dragDrop: [{dragSelector: '.item-list .item', dropSelector: null}],
      scrollY: ['.tab']
    });
  }

  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;

    // Current is manual now; just backfill defaults, then size fatigue boxes to Max.
    deriveResistanceCurrent(context.system.resistances);
    syncResistanceFatigueBoxes(context.system.resistances);

    // Drives the end-of-scene clear control; hidden when there is nothing to clear
    context.anyFatigue = Object.values(context.system.resistances || {})
      .some(r => Array.isArray(r?.fatigueBoxes) && r.fatigueBoxes.some(Boolean));
    
    // Parse markdown in notes
    if (context.system.notes) {
      context.system.parsedNotes = this._parseMarkdown(context.system.notes);
    }
    
    // Organize items by type
    context.items = {
      situation: [],
      specialization: [],
      power: []
    };

    for (let item of this.actor.items) {
      const itemData = item.toObject(false);
      // Parse markdown in descriptions only
      if (itemData.system.description) {
        // Sub-entry rolls inherit a source label matching the parent item
        // type (power, situation, etc.) so the roll dialog reads correctly.
        const rollSource = itemData.type === 'situation' ? 'situation' : 'power';
        itemData.system.parsedDescription = this._parseMarkdown(itemData.system.description, rollSource);
      }

      // Power rating checkboxes (e.g. Super Speed): when hasUses is on, size the
      // uses array to the power's rating so the boxes actually render on the
      // sheet. Without this the array stays empty until the item dialog is
      // opened, so the boxes never appear. Preserve any existing ticks.
      if (itemData.type === 'power' && itemData.system.hasUses) {
        const rating = this._parseDiceString(itemData.system.rating);
        const prev = Array.isArray(itemData.system.uses) ? itemData.system.uses : [];
        const boxes = new Array(rating).fill(false);
        for (let i = 0; i < Math.min(rating, prev.length); i++) boxes[i] = !!prev[i];
        itemData.system.uses = boxes;
      }

      if (context.items[itemData.type]) {
        context.items[itemData.type].push(itemData);
      }
    }
    
    // Sort items by sort value
    for (let type in context.items) {
      context.items[type].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    // Calculate totals
    context.system.creationPool = this._calculateCreationPool(context);
    context.system.situations.total = this._calculateSituationsTotal(context);

    // Initialize experience field for legacy characters
    if (!context.system.experience) {
      context.system.experience = { value: 0 };
    }

    // Calculate advancement from XP
    context.system.advancement.value = this._calculateAdvancementFromXP(context.system.experience.value);

    // Calculate budget status
    context.budgetStatus = this._calculateBudgetStatus(context);

    // Calculate balance ledger (corner block + bottom bar)
    context.balanceLedger = this._calculateBalanceLedger(context);

    return context;
  }

  _calculateCreationPool(context) {
    const pool = {
      aptitudes: 0,
      resistances: 0,
      specializations: 0,
      powers: 0,
      total: 0
    };

    // Calculate aptitudes (count dice above 2D base)
    for (let key in context.system.aptitudes) {
      const apt = context.system.aptitudes[key];
      const diceValue = this._parseDiceString(apt.max);
      pool.aptitudes += Math.max(0, diceValue - 2);
    }

    // Calculate resistances (count dice above 2D base)
    for (let key in context.system.resistances) {
      const res = context.system.resistances[key];
      const diceValue = this._parseDiceString(res.max);
      pool.resistances += Math.max(0, diceValue - 2);
    }

    // Calculate specializations (simple sum)
    for (let spec of context.items.specialization) {
      pool.specializations += this._parseDiceString(spec.system.rating);
    }

    // Calculate powers (sum allocation values)
    for (let power of context.items.power) {
      pool.powers += this._parseDiceString(power.system.allocation);
    }

    pool.total = pool.aptitudes + pool.resistances + pool.specializations + pool.powers;

    return pool;
  }

  _calculateSituationsTotal(context) {
    let total = 0;
    for (let situation of context.items.situation) {
      total += this._parseDiceString(situation.system.value);
    }
    return total;
  }

  _calculateBudgetStatus(context) {
    const spent = context.system.creationPool.total;
    const situations = context.system.situations.total;
    const advancement = this._parseDiceString(context.system.advancement.value);
    const isVillain = context.system.isVillain;
    
    // Heroes require exactly 20D of Situations. A villain's Creation Dice
    // Pool simply equals their Situation total (up to 30D), so villains have
    // no shortfall to flag.
    const requiredSituations = 20;
    const situationsShortfall = isVillain ? 0 : Math.max(0, requiredSituations - situations);
    
    // Heroes: base pool is always 20D
    // Villains: base pool = their total Situations
    const basePool = isVillain ? situations : requiredSituations;
    const availablePool = basePool + advancement - situationsShortfall;
    const difference = spent - availablePool;

    let status = {
      difference: difference,
      message: '',
      type: '' // 'balanced', 'overspent', 'remaining'
    };

    // Build Situations part
    let situationsPart = '';
    if (situationsShortfall > 0) {
      situationsPart = `Situations: -${situationsShortfall}D`;
    } else {
      situationsPart = `Situations: ${situations}D`;
    }

    // Build Balance part
    let balancePart = '';
    if (difference > 0) {
      status.type = 'overspent';
      balancePart = `Overspent: ${difference}D`;
    } else if (difference < 0) {
      status.type = 'remaining';
      balancePart = `${Math.abs(difference)}D Remaining`;
    } else {
      status.type = 'balanced';
      balancePart = `Balanced ✓`;
    }

    // If situations are short but balance is okay, still flag as warning
    if (situationsShortfall > 0 && status.type === 'balanced') {
      status.type = 'remaining';
    }

    status.message = `${situationsPart} | ${balancePart}`;

    return status;
  }

  /**
   * Compute the two-ledger balance model for the corner block and the
   * full-width balance bar.
   *
   * Build ledger  = Aptitudes + Resistances + Distinctions + Powers
   *                 (each already counted "above base" by _calculateCreationPool)
   * Situations ledger = Situations + XP/Advancement
   *
   * Target (Total Dice) = 20 (hero creation base) + Advancement earned from XP.
   * Balanced when BOTH ledgers equal Total Dice.
   */
  _calculateBalanceLedger(context) {
    const pool = context.system.creationPool || {};
    const advancement = parseInt(this._parseDiceString(context.system.advancement.value)) || 0;
    const situationsTotal = context.system.situations.total || 0;
    const isVillain = context.system.isVillain;

    // Heroes have a fixed 20D creation base. A villain's creation base IS
    // their Situations total, so a villain with 28D of Situations has a 28D
    // creation pool, and one with 16D has a 16D pool. The Total Dice target then climbs with advancement for
    // both types.
    const creationBase = isVillain ? situationsTotal : 20;
    const totalDice = creationBase + advancement;

    // Build ledger — the four categories are already "above base" sums.
    const build = {
      aptitudes: pool.aptitudes || 0,
      resistances: pool.resistances || 0,
      distinctions: pool.specializations || 0,
      powers: pool.powers || 0
    };
    build.sum = build.aptitudes + build.resistances + build.distinctions + build.powers;

    // Situations ledger — situation dice + advancement (shown as "XP").
    const situations = {
      situations: context.system.situations.total || 0,
      xp: advancement
    };
    situations.sum = situations.situations + situations.xp;

    const buildBalanced = build.sum === totalDice;
    const situationsBalanced = situations.sum === totalDice;

    return {
      creationPool: creationBase,
      advancement: advancement,
      totalDice: totalDice,
      build: build,
      situations: situations,
      buildBalanced: buildBalanced,
      situationsBalanced: situationsBalanced,
      balanced: buildBalanced && situationsBalanced
    };
  }

  /**
   * Build a single-ledger spend breakdown for Base / Vehicle sheets.
   * These actor types have ONE ledger (pool vs. spend) — no Situations
   * side, no XP/advancement. Given the already-computed creationPool
   * sub-totals and a list of category keys, produce an itemized bar
   * model with a balanced flag (spend === budget).
   *
   * @param {object} pool   context.system.creationPool (computed sub-totals + .total budget)
   * @param {Array}  cats   [{key, label}] categories to itemize, in order
   */
  _calculateSpendLedger(pool, cats) {
    pool = pool || {};
    const budget = parseInt(pool.total) || 0;
    const terms = cats.map(c => ({ label: c.label, value: pool[c.key] || 0 }));
    const spent = terms.reduce((s, t) => s + t.value, 0);
    return {
      budget: budget,
      terms: terms,
      spent: spent,
      balanced: spent === budget,
      difference: budget - spent,
      unspent: (budget - spent) > 0,
      overspent: (budget - spent) < 0,
      overBy: Math.abs(Math.min(0, budget - spent))
    };
  }

  _calculateAdvancementFromXP(xp) {
    if (!xp || xp < 10) return 0;
    
    let creationDice = 0;
    let threshold = 0;
    
    for (let n = 1; n <= 100; n++) {
      threshold = 10 * (n * (n + 1) / 2);
      if (xp >= threshold) {
        creationDice = n;
      } else {
        break;
      }
    }
    
    return creationDice;
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }

  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    // Handle negative values like "-2D" or "-2" or positive like "2D" or "2"
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Roll one die with fractional rules: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }

  _parseMarkdown(text, source = 'power') {
    if (!text) return '';
    // If the text uses the structured form/power convention, render it via
    // the dedicated parser (which applies inline markdown per-field) and
    // skip the global inline passes so generated HTML isn't corrupted.
    if (this._hasFormStructure(text)) {
      return this._parseFormBlocks(text, source);
    }
    // Convert ***text*** to <strong><em>text</em></strong> (must be before ** and *)
    text = text.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
    // Convert **text** to <strong>text</strong>
    text = text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    // Convert *text* to <em>text</em>
    text = text.replace(/\*(.*?)\*/g, '<em>$1</em>');
    // Convert newlines to <br> tags for proper line breaks
    text = text.replace(/\n/g, '<br>');
    // Wrap plain (non-forms) description text so CSS can give it a right
    // boundary that clears the d20/chit/controls column.
    return `<div class="pdf-desc-text">${text}</div>`;
  }

  _hasFormStructure(text) {
    return text.split('\n').some(l => /^\s*#\s+/.test(l) || /\s::\s/.test(l));
  }

  // Apply only the safe inline emphasis markup to a short field of text.
  _inlineMarkdown(s) {
    s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    s = s.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    // single-asterisk emphasis, but NOT a lone "(*)" marker
    s = s.replace(/\*([^*\s][^*]*?)\*/g, '<em>$1</em>');
    return s;
  }

  /**
   * Render structured power/form syntax used by Multiform (and any power
   * with grouped sub-powers). The convention, one item per line:
   *   "# Form Name"            -> a form header (teal accent tick)
   *   "Power Name :: 3D"       -> a power row, name left + rollable chip right
   *   "> note text"            -> a small grey sub-note under a power
   *   "Name ::: 3D"            -> a NON-rollable aligned box (display only)
   * Any other non-blank line inside the block becomes a loose note line.
   *
   * Rollable rows (::) emit a d20 quickRoll icon + chip, matching the
   * top-level power affordance. Non-rollable rows (:::) emit just an
   * aligned box. Neither feeds the creation-pool total.
   *
   * @param {string} text   the raw description
   * @param {string} source roll data-source label (default 'power')
   */
  _parseFormBlocks(text, source = 'power') {
    const lines = text.split('\n');
    let html = '';
    let inForm = false;
    let currentForm = '';
    const closeForm = () => { if (inForm) { html += '</div>'; inForm = false; } };

    // strip inline markup/HTML to a clean label for the roll dialog + data-key
    const plain = (s) => s.replace(/<[^>]*>/g, '').replace(/\*/g, '')
                          .replace(/\(\s*\)/g, '')   // drop empty parens left by (*) markers
                          .replace(/\s{2,}/g, ' ').trim();
    // does the chip text contain a dice value (e.g. "3D")? only then is it rollable
    const diceVal = (s) => { const m = plain(s).match(/(\d+)\s*D/i); return m ? `${m[1]}D` : null; };

    html += '<div class="pdf-mf-forms">';
    for (let raw of lines) {
      const line = raw.trimEnd();
      const headMatch = line.match(/^\s*#\s+(.*)$/);
      // NOTE: check ':::' (non-rollable) BEFORE '::' (rollable) so the
      // triple-colon isn't mis-parsed as a double-colon row.
      const fixedMatch = line.match(/^\s*(.*?)\s:::\s(.*)$/);
      const rowMatch = line.match(/^\s*(.*?)\s::\s(.*)$/);
      const noteMatch = line.match(/^\s*>\s+(.*)$/);

      if (headMatch) {
        closeForm();
        currentForm = plain(headMatch[1]);
        html += `<div class="pdf-mf-form"><div class="pdf-mf-form-head">${this._inlineMarkdown(headMatch[1])}</div>`;
        inForm = true;
      } else if (fixedMatch) {
        // Non-rollable box: aligned chip, no roll wiring, no d20 icon.
        const nameHtml = this._inlineMarkdown(fixedMatch[1]);
        const chipHtml = this._inlineMarkdown(fixedMatch[2]);
        html += `<div class="pdf-mf-row"><span class="pdf-mf-name">${nameHtml}</span>` +
                `<span class="pdf-mf-chip pdf-mf-chip-fixed">${chipHtml}</span></div>`;
      } else if (rowMatch) {
        const nameHtml = this._inlineMarkdown(rowMatch[1]);
        const chipHtml = this._inlineMarkdown(rowMatch[2]);
        const value = diceVal(rowMatch[2]);
        const rollName = (currentForm ? currentForm + ' — ' : '') + plain(rowMatch[1]);
        if (value) {
          // rollable via the d20 icon ONLY — the chip is display-only, a
          // plain span, exactly like the top-level rating chip. (The d20
          // carries the full quickRoll data contract.)
          html += `<div class="pdf-mf-row"><span class="pdf-mf-name">${nameHtml}</span>` +
                  `<a class="pdf-mf-roll-icon" data-action="quickRoll" data-source="${this._attr(source)}" ` +
                  `data-key="${this._attr(rollName)}" data-value="${value}" ` +
                  `title="Quick Roll ${this._attr(rollName)}"><i class="fas ${huDieIcon()}"></i></a>` +
                  `<span class="pdf-mf-chip">${chipHtml}</span></div>`;
        } else {
          html += `<div class="pdf-mf-row"><span class="pdf-mf-name">${nameHtml}</span>` +
                  `<span class="pdf-mf-chip">${chipHtml}</span></div>`;
        }
      } else if (noteMatch) {
        html += `<span class="pdf-mf-note">${this._inlineMarkdown(noteMatch[1])}</span>`;
      } else if (line.trim() !== '') {
        html += `<span class="pdf-mf-loose">${this._inlineMarkdown(line)}</span>`;
      }
    }
    closeForm();
    html += '</div>';
    return html;
  }

  // Escape a string for safe use inside an HTML attribute value.
  _attr(s) {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _onDiceFieldBlur(event) {
    const input = event.currentTarget;
    const originalValue = input.value;
    let value = originalValue.trim().toUpperCase();
    
    // Skip if empty
    if (!value) return;
    
    // Skip if already ends with D  
    if (value.endsWith('D')) return;
    
    // Only add D if it's purely a number
    if (/^\d+$/.test(value)) {
      const newValue = value + 'D';
      // Only update if it actually changed
      if (originalValue !== newValue) {
        input.value = newValue;
        // Prevent this from triggering other blur events
        event.stopPropagation();
      }
    }
  }

  _onEditImage(event) {
    event.preventDefault();
    const fp = new (huFilePicker())({
      type: "image",
      current: this.actor.img,
      callback: path => {
        this.actor.update({"img": path});
      }
    });
    return fp.browse();
  }

  async _onEditLifting(event) {
    event.preventDefault();
    const current = this.actor.system.lifting || '';
    new HUDialog({
      title: 'Edit Lifting Capacity',
      content: `<form><div class="form-group"><label>Lifting Capacity</label><input type="text" name="lifting" value="${current}" placeholder="e.g. 200kg" autofocus></div></form>`,
      buttons: {
        save: { icon: '<i class="fas fa-check"></i>', label: 'Save', callback: html => { this.actor.update({'system.lifting': html.find('[name="lifting"]').val()}); }},
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' }
      },
      default: 'save'
    }).render(true);
  }

  async _onEditMovement(event) {
    event.preventDefault();
    const current = this.actor.system.movement || '';
    new HUDialog({
      title: 'Edit Running',
      content: `<form><div class="form-group"><label>Running</label><input type="text" name="movement" value="${current}" placeholder="e.g. 24kmph / 7 hexes" autofocus></div></form>`,
      buttons: {
        save: { icon: '<i class="fas fa-check"></i>', label: 'Save', callback: html => { this.actor.update({'system.movement': html.find('[name="movement"]').val()}); }},
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' }
      },
      default: 'save'
    }).render(true);
  }

  async _updateObject(event, formData) {
    // Convert isVillain radio button string to boolean
    if (formData['system.isVillain'] !== undefined) {
      formData['system.isVillain'] = formData['system.isVillain'] === 'true';
    }

    // Calculate advancement from XP if XP is being updated
    if (formData['system.experience.value'] !== undefined) {
      const xp = parseInt(formData['system.experience.value']) || 0;
      formData['system.advancement.value'] = this._calculateAdvancementFromXP(xp);
    }
    
    // Clean and normalize dice value fields before saving
    const diceFields = [
      'system.actionDice.value'
    ];
    
    for (let field of diceFields) {
      if (formData[field] !== undefined) {
        formData[field] = this._normalizeDiceValue(formData[field]);
      }
    }
    
    // Handle aptitudes and resistances
    for (let stat of ['aptitudes', 'resistances']) {
      for (let key of ['might', 'dexterity', 'intellect', 'presence', 'fortitude', 'reaction', 'mind', 'composure']) {
        const maxField = `system.${stat}.${key}.max`;
        const currentField = `system.${stat}.${key}.current`;
        
        if (formData[maxField] !== undefined) {
          formData[maxField] = this._normalizeDiceValue(formData[maxField]);
        }
        if (formData[currentField] !== undefined) {
          formData[currentField] = this._normalizeDiceValue(formData[currentField]);
        }

        // Max→Current follow (delta model): when Max changes, shift Current by
        // the same amount so a raised Max carries Current up with it, while
        // preserving any damage already taken. Both max and current are named
        // form fields, so both are always present in formData — we compare each
        // submitted value against the STORED value to tell what actually
        // changed. If Max moved and the user did NOT also hand-edit Current in
        // the same submit, apply the delta.
        if (stat === 'resistances' && formData[maxField] !== undefined) {
          const oldMax = this._parseDiceString(foundry.utils.getProperty(this.actor, maxField));
          const newMax = this._parseDiceString(formData[maxField]);
          const delta = newMax - oldMax;
          const storedCur = this._parseDiceString(foundry.utils.getProperty(this.actor, currentField));
          const submittedCur = formData[currentField] !== undefined
            ? this._parseDiceString(formData[currentField])
            : storedCur;
          const userEditedCurrent = submittedCur !== storedCur;
          if (delta !== 0 && !userEditedCurrent) {
            const newCur = Math.max(0, storedCur + delta);
            formData[currentField] = `${newCur}D`;
          }
        }
      }
    }

    // Fatigue boxes must stay consistent with whatever Max/Current just became.
    for (const key of ['fortitude', 'reaction', 'mind', 'composure']) {
      const maxField = `system.resistances.${key}.max`;
      const curField = `system.resistances.${key}.current`;
      if (formData[maxField] === undefined && formData[curField] === undefined) continue;

      const res = this.actor.system.resistances?.[key];
      if (!res) continue;
      const maxDice = this._parseDiceString(
        formData[maxField] !== undefined ? formData[maxField] : res.max || '0D');
      const curDice = this._parseDiceString(
        formData[curField] !== undefined ? formData[curField] : res.current || '0D');

      const { boxes, current } = reconcileFatigue(res.fatigueBoxes, maxDice, curDice);
      const prev = Array.isArray(res.fatigueBoxes) ? res.fatigueBoxes : [];
      const changed = boxes.length !== prev.length || boxes.some((b, i) => b !== !!prev[i]);
      if (changed) formData[`system.resistances.${key}.fatigueBoxes`] = boxes;
      if (current !== curDice) formData[curField] = `${current}D`;
    }

    return super._updateObject(event, formData);
  }

  _normalizeDiceValue(value) {
    if (!value) return value;
    
    // Convert to string and clean
    let str = value.toString().trim().toUpperCase();
    
    // Remove any existing D's
    str = str.replace(/D/g, '');
    
    // If it's a number, add exactly one D
    if (/^\d+$/.test(str)) {
      return str + 'D';
    }
    
    // Otherwise return as-is
    return value;
  }

  _onDragStart(event) {
    const itemId = event.currentTarget.dataset.itemId;
    if (!itemId) return;
    
    const item = this.actor.items.get(itemId);
    const dragData = {
      type: 'Item',
      actorId: this.actor.id,
      data: item.toObject()
    };
    
    event.dataTransfer.setData('text/plain', JSON.stringify(dragData));
  }

  async _onDrop(event) {
    event.preventDefault();
    
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    if (!data || data.type !== 'Item') return;
    
    const item = this.actor.items.get(data.data._id);
    if (!item) return;
    
    // Get the drop target (support both old and new selectors)
    const dropTarget = event.target.closest('.pdf-item, .list-row');
    if (!dropTarget) return;
    
    const targetId = dropTarget.dataset.itemId;
    const target = this.actor.items.get(targetId);
    if (!target) return;
    
    // Get siblings of same type
    const siblings = this.actor.items.filter(i => i.type === item.type);
    
    // Sort update for the dropped item
    const sortUpdates = huIntegerSort(item, {
      target: target,
      siblings: siblings
    });
    
    const updateData = sortUpdates.map(u => {
      return { _id: u.target.id, sort: u.update.sort };
    });
    
    await this.actor.updateEmbeddedDocuments('Item', updateData);
  }

  activateListeners(html) {
    super.activateListeners(html);
    // Normalize dice inputs to "XD" on blur (skip number-type Damage/Fatigue boxes)
    html.find('input[type="text"][name$=".max"], input[type="text"][name$=".value"], input[type="text"][name="system.rating.max"]').on('blur', function() {
      const raw = (this.value || '').toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(raw)) this.value = raw + 'D';
    });

    // Everything below here is only needed if the sheet is editable
    if (!this.isEditable) return;

    // Edit mode toggle
    html.find('[data-action="toggleEditMode"]').click(this._onToggleEditMode.bind(this));
    // Sync edit mode state from actor flag on every render
    const _editMode = this.actor.getFlag('heroes-unbound-d10', 'editMode');
    const _form = html.hasClass('heroes-unbound-d10') ? html : html.closest('.heroes-unbound-d10');
    if (_form.length) _form.toggleClass('edit-mode', !!_editMode);
    else html.toggleClass('edit-mode', !!_editMode);
    if (_editMode) {
      html.find('.pdf-edit-toggle').addClass('active').find('i').removeClass('fa-lock').addClass('fa-lock-open');
    } else {
      html.find('.pdf-edit-toggle').removeClass('active').find('i').removeClass('fa-lock-open').addClass('fa-lock');
    }

    // Portrait image editing
    html.find('.pdf-portrait, .profile-img').click(this._onEditImage.bind(this));

    // Roller buttons
    html.find('[data-action="rollAttack"]').click(this._onRollAttack.bind(this));
    html.find('[data-action="rollAction"]').click(this._onRollAction.bind(this));
    html.find('[data-action="rollDefense"]').click(this._onRollDefense.bind(this));

    // Item management
    html.find('[data-action="createItem"]').click(this._onItemCreate.bind(this));
    html.find('[data-action="editItem"]').click(this._onItemEdit.bind(this));
    html.find('[data-action="deleteItem"]').click(this._onItemDelete.bind(this));

    // Lifting and Movement dialogs
    html.find('[data-action="editLifting"]').click(this._onEditLifting.bind(this));
    html.find('[data-action="editMovement"]').click(this._onEditMovement.bind(this));

    // Quick Roll from aptitudes, resistances, and powers
    html.find('[data-action="quickRoll"]').click(this._onQuickRoll.bind(this));

    // Print/Export to PDF
    html.find('[data-action="printSheet"]').click(this._onPrintSheet.bind(this));

    // Checkbox tracking for specializations
    html.find('.use-checkbox').click(this._onUseCheckbox.bind(this));
    html.find('.fatigue-box').click(this._onFatigueBox.bind(this));
    html.find('[data-action="clearFatigue"]').click(this._onClearFatigue.bind(this));
    html.find('.dice-step').click(this._onDiceStep.bind(this));
    
    // Drag and drop for item sorting
    const dragHandler = (ev) => this._onDragStart(ev);
    html.find('.pdf-item, .list-row').each((i, li) => {
      li.setAttribute('draggable', true);
      li.addEventListener('dragstart', dragHandler, false);
    });
    
    // Drop handlers
    const dropHandler = (ev) => this._onDrop(ev);
    const dragoverHandler = (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
    };
    
    html.find('.pdf-list, .list-content').each((i, list) => {
      list.addEventListener('drop', dropHandler, false);
      list.addEventListener('dragover', dragoverHandler, false);
    });
  }

  /**
   * Handle quick roll from aptitude, resistance, or power die icons
   */
  async _onQuickRoll(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const source = element.dataset.source;
    const key = element.dataset.key;
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    
    // Format the source name for display
    const sourceName = key.charAt(0).toUpperCase() + key.slice(1);
    const sourceType = source.charAt(0).toUpperCase() + source.slice(1);
    
    const content = `
      <div style="text-align: center; margin-bottom: 15px;">
        <div style="font-size: 14px; font-weight: 600; margin-bottom: 5px;">${sourceType}: ${sourceName}</div>
        <div style="font-size: 24px; font-weight: bold; color: var(--color-blue);">${value}</div>
      </div>
      <div style="font-size: 12px; color: #666; text-align: center;">Select a roll type:</div>
    `;
    
    new HUDialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value, kbItemId)
        },
        defense: {
          icon: '<i class="fas fa-shield-alt"></i>',
          label: 'Defense',
          callback: () => this._onRollDefense(null, value)
        },
        action: {
          icon: '<i class="fas fa-running"></i>',
          label: 'Action',
          callback: () => this._onRollAction(null, value)
        }
      },
      default: 'attack'
    }, {
      width: 340
    }).render(true);
  }

  /**
   * Handle print/export to PDF
   */
  _onPrintSheet(event) {
    event.preventDefault();
    
    // Get the sheet element and its containers
    const sheet = this.element[0];
    const windowApp = sheet.closest('.window-app');
    const windowContent = windowApp?.querySelector('.window-content');
    
    // Store original inline styles
    const originalWindowStyle = windowApp?.getAttribute('style') || '';
    const originalContentStyle = windowContent?.getAttribute('style') || '';
    const originalSheetStyle = sheet.getAttribute('style') || '';
    
    // Temporarily override inline styles for printing
    if (windowApp) {
      windowApp.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; right: 0 !important; top: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    if (windowContent) {
      windowContent.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    // Center the fixed-width sheet horizontally with auto margins — this is
    // container-independent (works in normal flow regardless of the parent's
    // display type), unlike flex centering which depends on the parent. These
    // are inline styles because the handler applies inline cssText, which
    // overrides the @media print stylesheet rules.
    sheet.style.cssText = 'position: static !important; width: 8in !important; max-width: 8in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: scale(0.95) !important; transform-origin: top center !important;';
    
    // Print
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      if (windowApp) windowApp.setAttribute('style', originalWindowStyle);
      if (windowContent) windowContent.setAttribute('style', originalContentStyle);
      sheet.setAttribute('style', originalSheetStyle);
    }, 100);
  }

  async _onToggleEditMode(event) {
    event.preventDefault();
    const isEdit = !this.actor.getFlag('heroes-unbound-d10', 'editMode');
    await this.actor.setFlag('heroes-unbound-d10', 'editMode', isEdit);
    const form = this.element.find('.heroes-unbound-d10')[0];
    if (form) form.classList.toggle('edit-mode', isEdit);
    const toggle = this.element.find('.pdf-edit-toggle')[0];
    if (toggle) {
      toggle.classList.toggle('active', isEdit);
      const icon = toggle.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-lock', !isEdit);
        icon.classList.toggle('fa-lock-open', isEdit);
      }
    }
  }

  async _onRollAttack(event, startingPool = null, kbItemId = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Critical Strike (reduce attack pool; if you hit, roll 2&times; sacrificed dice as bonus successes &mdash; these can trigger Knockback)</li>
                <li>Full Attack (declare with your Dynamic Action; +1D attacks, &minus;1D defenses until the start of your next Panel)</li>
                <li>Grappling (Basic: hold; each extra Success Level: 1 consequence)</li>
                <li>Precision Strike (declare a Resistance; treat Success Level as one lower for consequences &mdash; Basic inflicts none, Ultimate four, beating the defense by 5+ five; all consequences hit that Resistance)</li>
                <li>Tactical Strike (no consequences; Basic: &minus;1D until the end of the target's next Panel; each extra Success Level: &minus;2D once, or +1 Panel)</li>
              </ul>
              <details style="margin-top: 8px;">
                <summary style="cursor: pointer; font-weight: bold;">Common Modifiers</summary>
                <ul style="margin: 6px 0 0 0; padding-left: 18px;">
                  <li>Move &amp; Attack: &minus;1D (voluntary movement only)</li>
                  <li>Aim (spend the Page aiming, no move or action): +1D to next attack</li>
                  <li>Prone target: +1D melee, &minus;1D ranged</li>
                  <li>Surprise: +1D if unaware in combat; +2D if unaware and out of combat</li>
                  <li>Concealment: &minus;1D partial, &minus;2D mostly</li>
                  <li>Range: &minus;1D long, &minus;2D extreme</li>
                </ul>
              </details>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double, kbItemId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeAttackRoll(pool, modifier, double, kbItemId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → <strong>${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</strong></p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

    // rollForMessage is whichever roll was actually kept (the better of a
    // Double Roll, or the fractional die), so Knockback reads the dice the
    // attack is resolved with.
    const kbItem = kbItemId ? this.actor.items.get(kbItemId) : null;
    flavor += huKnockbackBlock(kbItem, result, rollForMessage);

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollAction(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>TN:</label>
              <input type="number" name="tn" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <div class="form-group" style="display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; margin: 0 0 10px 0;">
                <label style="white-space: nowrap;">Common Action:</label>
                <select name="preset" data-actor-type="${this.actor.type}" style="width: 100%;">${huActionPresetOptions(this.actor.type)}</select>
              </div>
              <div class="hu-preset-hint">${huActionPresetHintList(this.actor.type)}</div>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Action Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const tn = parseInt(html.find('[name="tn"]').val());
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            const presetId = html.find('[name="preset"]').val();
            await this._executeActionRoll(pool, tn, modifier, double, presetId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="preset"]').on('change', function() {
          const form = $(this).closest('form');
          const preset = huActionPreset($(this).val());
          if (preset) {
            form.find('[name="pool"]').val(preset.pool);
            form.find('[name="tn"]').val(preset.tn);
            form.find('.hu-preset-hint').html(huActionPresetHintOne(preset));
          } else {
            form.find('.hu-preset-hint').html(huActionPresetHintList($(this).data('actor-type')));
          }
        });
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeActionRoll(pool, tn, modifier, double, presetId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    let successLevel = '';
    let successLevelNum = 0;
    let success = true;

    if (tn > 0) {
      const margin = result - tn;
      success = result >= tn;
      
      if (success) {
        if (margin >= 4) { successLevel = 'Ultimate'; successLevelNum = 5; }
        else if (margin >= 3) { successLevel = 'Legendary'; successLevelNum = 4; }
        else if (margin >= 2) { successLevel = 'Superior'; successLevelNum = 3; }
        else if (margin >= 1) { successLevel = 'Major'; successLevelNum = 2; }
        else { successLevel = 'Basic'; successLevelNum = 1; }
      }
      
      flavor += `<p>Count: <strong>${result}</strong> vs TN: <strong>${tn}</strong> (Margin: ${margin >= 0 ? '+' : ''}${margin})</p>`;
      if (success) {
        flavor += `<p><strong class="hu-success">✓ Success Level: ${successLevelNum} (${successLevel})</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ FAILURE</strong></p>`;
      }
    } else {
      flavor += `<p><strong class="hu-callout">Count: ${result}</strong></p>`;
    }

    // Action-specific read-back, supplied by the preset table
    const huPreset = huActionPreset(presetId);
    if (huPreset && typeof huPreset.summarize === 'function') {
      const extra = huPreset.summarize({
        total: result, tn, success,
        levelNum: successLevelNum, level: successLevel,
        margin: tn > 0 ? result - tn : 0
      });
      if (extra) {
        flavor += `<hr style="margin: 6px 0;"><p style="margin: 0 0 4px 0;"><em>${huPreset.label}</em></p>` + extra;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollDefense(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Attack Count:</label>
              <input type="number" name="attackTotal" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Defend Other (delayed action; roll your defense for an ally)</li>
                <li>Interpose (delayed action; must have movement left to reach them &mdash; deduct it; you become the target)</li>
                <li>Full Defense (+1D to all defenses until the start of your next Panel; uses your Dynamic Action)</li>
                <li>Cannot defend with the same Attribute twice in a Page</li>
                <li>Physical/Mental Defense may repeat in a Page at a cumulative &minus;1D (resets next Page)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Defense Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const attackCount = parseInt(html.find('[name="attackTotal"]').val());
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeDefenseRoll(pool, attackCount, modifier, double);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeDefenseRoll(pool, attackCount, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-defense"><h3>Defense Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p>Defense Count: <strong>${result}</strong> vs Attack Count: <strong>${attackCount}</strong></p>`;

    let consequences = 0;
    if (result > attackCount) {
      flavor += `<p><strong class="hu-success">✓ DEFENDED — No consequences</strong></p>`;
    } else {
      consequences = (attackCount - result) + 1;
      if (consequences >= 6) {
        // Beat the defense by 5 or more: knockout instead of consequences.
        flavor += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — all Resistances reduced to 0D; target incapacitated</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ HIT — ${consequences} Consequence${consequences > 1 ? 's' : ''}</strong></p>`;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onItemCreate(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const type = element.dataset.type;
    
    const itemData = {
      name: `New ${type.capitalize()}`,
      type: type,
      system: {}
    };
    
    return await Item.create(itemData, {parent: this.actor});
  }

  _onItemEdit(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const itemId = element.closest('[data-item-id]').dataset.itemId;
    const item = this.actor.items.get(itemId);
    
    if (item) {
      item.sheet.render(true);
    }
  }

  async _onItemDelete(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const itemId = element.closest('[data-item-id]').dataset.itemId;
    const item = this.actor.items.get(itemId);
    
    if (item) {
      return await item.delete();
    }
  }

  async _onUseCheckbox(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const itemId = element.dataset.itemId;
    const index = parseInt(element.dataset.index);
    const item = this.actor.items.get(itemId);

    if (item) {
      // Size the uses array to the item's rating (Distinctions use their rating;
      // Powers with hasUses use theirs) before writing, so a tick always lands
      // in a properly-sized array even if it was empty in storage.
      const rating = this._parseDiceString(item.system.rating);
      const prev = Array.isArray(item.system.uses) ? item.system.uses : [];
      const uses = new Array(Math.max(rating, prev.length)).fill(false);
      for (let i = 0; i < prev.length; i++) uses[i] = !!prev[i];
      uses[index] = element.checked;
      await item.update({'system.uses': uses});
    }
  }

  async _onFatigueBox(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const key = element.dataset.key;
    const index = parseInt(element.dataset.index);
    const res = this.actor.system.resistances?.[key];
    if (!res) return;

    const maxDice = this._parseDiceString(res.max || '0D');
    const curDice = this._parseDiceString(res.current || '0D');
    if (index < 0 || index >= maxDice) return;

    // Repair anything stale before acting, so the toggle starts from a state
    // where checked boxes and missing dice agree.
    const { boxes, current } = reconcileFatigue(res.fatigueBoxes, maxDice, curDice);

    const nowChecked = element.checked;
    if (boxes[index] === nowChecked) {
      if (current !== curDice) {
        await this.actor.update({
          [`system.resistances.${key}.fatigueBoxes`]: boxes,
          [`system.resistances.${key}.current`]: `${current}D`
        });
      }
      return;
    }

    // Checking spends a die of Current; unchecking gives it back.
    boxes[index] = nowChecked;
    const newCur = Math.min(maxDice, Math.max(0, current + (nowChecked ? -1 : 1)));

    await this.actor.update({
      [`system.resistances.${key}.fatigueBoxes`]: boxes,
      [`system.resistances.${key}.current`]: `${newCur}D`
    });
  }

  /** End of scene: clear every Fatigue box and hand back the dice they held. */
  async _onClearFatigue(event) {
    event.preventDefault();
    const update = {};
    for (const [key, res] of Object.entries(this.actor.system.resistances || {})) {
      if (!res) continue;
      const maxDice = this._parseDiceString(res.max || '0D');
      const curDice = this._parseDiceString(res.current || '0D');
      const { boxes, current, checked } = reconcileFatigue(res.fatigueBoxes, maxDice, curDice);
      if (checked === 0 && current === curDice) continue;
      update[`system.resistances.${key}.fatigueBoxes`] = new Array(maxDice).fill(false);
      update[`system.resistances.${key}.current`] = `${Math.min(maxDice, current + checked)}D`;
    }
    if (Object.keys(update).length) await this.actor.update(update);
  }

  // +/- stepper for any dice value field (Current). Adjusts the Nd value by +/-1,
  // floors at 0, writes back as "<n>D". Screen-only affordance.
  async _onDiceStep(event) {
    event.preventDefault();
    const btn = event.currentTarget;
    const field = btn.dataset.field;          // e.g. "system.resistances.mind.current"
    const dir = btn.dataset.dir === 'up' ? 1 : -1;
    const raw = foundry.utils.getProperty(this.actor, field);
    const m = (raw || '0').toString().match(/(\d+)/);
    let n = m ? parseInt(m[1]) : 0;
    n = Math.max(0, n + dir);
    await this.actor.update({ [field]: `${n}D` });
  }
}

/* ------------------------------------ */
/* Solo / Group Sheet                   */
/* ------------------------------------ */

class CrowdSheet extends HUActorSheet {
  _getHeaderButtons() {
    return huAddThemeHeaderButton(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'crowd'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/crowd-sheet.hbs',
      width: 700,
      height: 800,
      resizable: true
    });
  }

  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;

    // Crowd rating Current is manually editable (Max/Current model, matching
    // the hero/vehicle/base resistance rework). It is NOT derived — the old
    // "Max minus Damage" derivation forced Current back to Max on every render.

    // Group items by type (like HeroSheet)
    context.items = {};
    for (let item of this.actor.items) {
      const type = item.type;
      if (!context.items[type]) context.items[type] = [];
      
      const itemData = item.toObject();
      
      // Parse description for display
      if (itemData.system.description) {
        itemData.system.parsedDescription = this._parseDescription(itemData.system.description);
      }
      
      context.items[type].push(itemData);
    }

    // Sort items by sort value — without this, drag-to-reorder writes new sort
    // values to the items but the sheet re-renders in collection order, so the
    // reorder never appears. (Hero/Base/Vehicle already do this.)
    for (let type in context.items) {
      context.items[type].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    // Qualities carry no rating of their own. A Quality that tracks uses gets
    // one checkbox per die of the Solo/Group's MAX Rating, so the count holds
    // steady as Current drops. Sized for display here; _onItemUseToggle pads
    // the stored array to match before writing.
    const ratingDice = this._parseDiceString(context.system.rating?.max || '0D');
    for (const itemData of (context.items.qual || [])) {
      if (!itemData.system.hasUses) continue;
      const existing = Array.isArray(itemData.system.uses) ? itemData.system.uses : [];
      itemData.system.uses = Array.from({ length: ratingDice }, (_, i) => existing[i] === true);
    }

    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);
    html.find('.dice-step').click(this._onDiceStep.bind(this));
    // Normalize dice inputs to "XD" on blur (skip number-type Damage/Fatigue boxes)
    html.find('input[type="text"][name$=".max"], input[type="text"][name$=".value"], input[type="text"][name="system.rating.max"]').on('blur', function() {
      const raw = (this.value || '').toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(raw)) this.value = raw + 'D';
    });

    if (!this.isEditable) return;

    // Edit mode toggle
    html.find('[data-action="toggleEditMode"]').click(this._onToggleEditMode.bind(this));
    // Sync edit mode state from actor flag on every render
    const _editMode = this.actor.getFlag('heroes-unbound-d10', 'editMode');
    const _form = html.hasClass('heroes-unbound-d10') ? html : html.closest('.heroes-unbound-d10');
    if (_form.length) _form.toggleClass('edit-mode', !!_editMode);
    else html.toggleClass('edit-mode', !!_editMode);
    if (_editMode) {
      html.find('.pdf-edit-toggle').addClass('active').find('i').removeClass('fa-lock').addClass('fa-lock-open');
    } else {
      html.find('.pdf-edit-toggle').removeClass('active').find('i').removeClass('fa-lock-open').addClass('fa-lock');
    }

    // Portrait image editing
    html.find('.pdf-portrait, .profile-img').click(this._onEditImage.bind(this));

    // Roller buttons
    html.find('[data-action="rollAttack"]').click(this._onRollAttack.bind(this));
    html.find('[data-action="rollAction"]').click(this._onRollAction.bind(this));
    html.find('[data-action="rollDefense"]').click(this._onRollDefense.bind(this));

    // Item management (standard Foundry handlers)
    html.find('[data-action="createItem"]').click(this._onItemCreate.bind(this));
    html.find('[data-action="editItem"]').click(this._onItemEdit.bind(this));
    html.find('[data-action="deleteItem"]').click(this._onItemDelete.bind(this));

    // Usage checkboxes
    html.find('.use-checkbox').click(this._onItemUseToggle.bind(this));

    // Quick Roll from rating and rated qualities
    html.find('[data-action="quickRoll"]').click(this._onQuickRoll.bind(this));

    // Print/Export to PDF
    html.find('[data-action="printSheet"]').click(this._onPrintSheet.bind(this));

    // Drag and drop for item sorting
    const dragHandler = (ev) => this._onDragStart(ev);
    html.find('.pdf-item, .list-row').each((i, li) => {
      li.setAttribute('draggable', true);
      li.addEventListener('dragstart', dragHandler, false);
    });
    
    // Drop handlers
    const dropHandler = (ev) => this._onSortDrop(ev);
    const dragoverHandler = (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
    };
    
    html.find('.pdf-list, .qualities-list, .rated-qualities-list').each((i, list) => {
      list.addEventListener('drop', dropHandler, false);
      list.addEventListener('dragover', dragoverHandler, false);
    });
  }

  /**
   * Handle quick roll from rating or rated qualities die icons
   */
  async _onQuickRoll(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const source = element.dataset.source;
    const key = element.dataset.key;
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    
    // Format the source name for display
    const sourceName = key;
    const sourceType = source.charAt(0).toUpperCase() + source.slice(1);
    
    const content = `
      <div style="text-align: center; margin-bottom: 15px;">
        <div style="font-size: 14px; font-weight: 600; margin-bottom: 5px;">${sourceType}: ${sourceName}</div>
        <div style="font-size: 24px; font-weight: bold; color: var(--color-blue);">${value}</div>
      </div>
      <div style="font-size: 12px; color: #666; text-align: center;">Select a roll type:</div>
    `;
    
    new HUDialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value, kbItemId)
        },
        defense: {
          icon: '<i class="fas fa-shield-alt"></i>',
          label: 'Defense',
          callback: () => this._onRollDefense(null, value)
        },
        action: {
          icon: '<i class="fas fa-running"></i>',
          label: 'Action',
          callback: () => this._onRollAction(null, value)
        }
      },
      default: 'attack'
    }, {
      width: 340
    }).render(true);
  }

  /**
   * Handle print/export to PDF
   */
  _onPrintSheet(event) {
    event.preventDefault();
    
    // Get the sheet element and its containers
    const sheet = this.element[0];
    const windowApp = sheet.closest('.window-app');
    const windowContent = windowApp?.querySelector('.window-content');
    
    // Store original inline styles
    const originalWindowStyle = windowApp?.getAttribute('style') || '';
    const originalContentStyle = windowContent?.getAttribute('style') || '';
    const originalSheetStyle = sheet.getAttribute('style') || '';
    
    // Temporarily override inline styles for printing
    if (windowApp) {
      windowApp.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; right: 0 !important; top: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    if (windowContent) {
      windowContent.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    // Center the fixed-width sheet horizontally with auto margins — this is
    // container-independent (works in normal flow regardless of the parent's
    // display type), unlike flex centering which depends on the parent. These
    // are inline styles because the handler applies inline cssText, which
    // overrides the @media print stylesheet rules.
    sheet.style.cssText = 'position: static !important; width: 8in !important; max-width: 8in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: scale(0.95) !important; transform-origin: top center !important;';
    
    // Print
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      if (windowApp) windowApp.setAttribute('style', originalWindowStyle);
      if (windowContent) windowContent.setAttribute('style', originalContentStyle);
      sheet.setAttribute('style', originalSheetStyle);
    }, 100);
  }

  async _onToggleEditMode(event) {
    event.preventDefault();
    const isEdit = !this.actor.getFlag('heroes-unbound-d10', 'editMode');
    await this.actor.setFlag('heroes-unbound-d10', 'editMode', isEdit);
    const form = this.element.find('.heroes-unbound-d10')[0];
    if (form) form.classList.toggle('edit-mode', isEdit);
    const toggle = this.element.find('.pdf-edit-toggle')[0];
    if (toggle) {
      toggle.classList.toggle('active', isEdit);
      const icon = toggle.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-lock', !isEdit);
        icon.classList.toggle('fa-lock-open', isEdit);
      }
    }
  }

  async _onRollAttack(event, startingPool = null, kbItemId = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Group attacking several targets (up to its members still in the fight): declare the targets first; &minus;1D to every attack for each target beyond the first. Its defense is unaffected.</li>
                <li>Critical Strike (reduce attack pool; if you hit, roll 2&times; sacrificed dice as bonus successes &mdash; these can trigger Knockback)</li>
                <li>Full Attack (declare with your Dynamic Action; +1D attacks, &minus;1D defenses until the start of your next Panel)</li>
                <li>Grappling (Basic: hold; each extra Success Level: 1 consequence)</li>
                <li>Precision Strike (declare a Resistance; treat Success Level as one lower for consequences &mdash; Basic inflicts none, Ultimate four, beating the defense by 5+ five; all consequences hit that Resistance)</li>
                <li>Tactical Strike (no consequences; Basic: &minus;1D until the end of the target's next Panel; each extra Success Level: &minus;2D once, or +1 Panel)</li>
              </ul>
              <details style="margin-top: 8px;">
                <summary style="cursor: pointer; font-weight: bold;">Common Modifiers</summary>
                <ul style="margin: 6px 0 0 0; padding-left: 18px;">
                  <li>Move &amp; Attack: &minus;1D (voluntary movement only)</li>
                  <li>Aim (spend the Page aiming, no move or action): +1D to next attack</li>
                  <li>Prone target: +1D melee, &minus;1D ranged</li>
                  <li>Surprise: +1D if unaware in combat; +2D if unaware and out of combat</li>
                  <li>Concealment: &minus;1D partial, &minus;2D mostly</li>
                  <li>Range: &minus;1D long, &minus;2D extreme</li>
                </ul>
              </details>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double, kbItemId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeAttackRoll(pool, modifier, double, kbItemId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → <strong>${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</strong></p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

    // rollForMessage is whichever roll was actually kept (the better of a
    // Double Roll, or the fractional die), so Knockback reads the dice the
    // attack is resolved with.
    const kbItem = kbItemId ? this.actor.items.get(kbItemId) : null;
    flavor += huKnockbackBlock(kbItem, result, rollForMessage);

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollAction(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>TN:</label>
              <input type="number" name="tn" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <div class="form-group" style="display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; margin: 0 0 10px 0;">
                <label style="white-space: nowrap;">Common Action:</label>
                <select name="preset" data-actor-type="${this.actor.type}" style="width: 100%;">${huActionPresetOptions(this.actor.type)}</select>
              </div>
              <div class="hu-preset-hint">${huActionPresetHintList(this.actor.type)}</div>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Action Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const tn = parseInt(html.find('[name="tn"]').val());
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            const presetId = html.find('[name="preset"]').val();
            await this._executeActionRoll(pool, tn, modifier, double, presetId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="preset"]').on('change', function() {
          const form = $(this).closest('form');
          const preset = huActionPreset($(this).val());
          if (preset) {
            form.find('[name="pool"]').val(preset.pool);
            form.find('[name="tn"]').val(preset.tn);
            form.find('.hu-preset-hint').html(huActionPresetHintOne(preset));
          } else {
            form.find('.hu-preset-hint').html(huActionPresetHintList($(this).data('actor-type')));
          }
        });
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeActionRoll(pool, tn, modifier, double, presetId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    let successLevel = '';
    let successLevelNum = 0;
    let success = true;

    if (tn > 0) {
      const margin = result - tn;
      success = result >= tn;
      
      if (success) {
        if (margin >= 4) { successLevel = 'Ultimate'; successLevelNum = 5; }
        else if (margin >= 3) { successLevel = 'Legendary'; successLevelNum = 4; }
        else if (margin >= 2) { successLevel = 'Superior'; successLevelNum = 3; }
        else if (margin >= 1) { successLevel = 'Major'; successLevelNum = 2; }
        else { successLevel = 'Basic'; successLevelNum = 1; }
      }
      
      flavor += `<p>Count: <strong>${result}</strong> vs TN: <strong>${tn}</strong> (Margin: ${margin >= 0 ? '+' : ''}${margin})</p>`;
      if (success) {
        flavor += `<p><strong class="hu-success">✓ Success Level: ${successLevelNum} (${successLevel})</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ FAILURE</strong></p>`;
      }
    } else {
      flavor += `<p><strong class="hu-callout">Count: ${result}</strong></p>`;
    }

    // Action-specific read-back, supplied by the preset table
    const huPreset = huActionPreset(presetId);
    if (huPreset && typeof huPreset.summarize === 'function') {
      const extra = huPreset.summarize({
        total: result, tn, success,
        levelNum: successLevelNum, level: successLevel,
        margin: tn > 0 ? result - tn : 0
      });
      if (extra) {
        flavor += `<hr style="margin: 6px 0;"><p style="margin: 0 0 4px 0;"><em>${huPreset.label}</em></p>` + extra;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollDefense(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const r = this.actor.system.rating || {};
    const m = (r.max ?? '0D').toString().match(/(\d+)/);
    const maxDice = m ? parseInt(m[1]) : 0;
    const dmg = Number(r.damage) || 0;
    const derivedCurrent = `${Math.max(0, maxDice - dmg)}D`;
    const defaultPool = startingPool || derivedCurrent;
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Attack Count:</label>
              <input type="number" name="attackTotal" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Defend Other (delayed action; roll your defense for an ally)</li>
                <li>Interpose (delayed action; must have movement left to reach them &mdash; deduct it; you become the target)</li>
                <li>Full Defense (+1D to all defenses until the start of your next Panel; uses your Dynamic Action)</li>
                <li>Cannot defend with the same Attribute twice in a Page</li>
                <li>Physical/Mental Defense may repeat in a Page at a cumulative &minus;1D (resets next Page)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Defense Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const attackCount = parseInt(html.find('[name="attackTotal"]').val());
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeDefenseRoll(pool, attackCount, modifier, double);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeDefenseRoll(pool, attackCount, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-defense"><h3>Defense Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p>Defense Count: <strong>${result}</strong> vs Attack Count: <strong>${attackCount}</strong></p>`;

    let consequences = 0;
    if (result > attackCount) {
      flavor += `<p><strong class="hu-success">✓ DEFENDED — No consequences</strong></p>`;
    } else {
      consequences = (attackCount - result) + 1;
      if (consequences >= 6) {
        // Beat the defense by 5 or more: knockout instead of consequences.
        flavor += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — rating reduced to 0D; out of the fight</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ HIT — ${consequences} Consequence${consequences > 1 ? 's' : ''}</strong></p>`;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onDiceStep(event) {
    event.preventDefault();
    const btn = event.currentTarget;
    const field = btn.dataset.field;
    const dir = btn.dataset.dir === 'up' ? 1 : -1;
    const raw = foundry.utils.getProperty(this.actor, field);
    const m = (raw || '0').toString().match(/(\d+)/);
    let n = m ? parseInt(m[1]) : 0;
    n = Math.max(0, n + dir);
    await this.actor.update({ [field]: `${n}D` });
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  _onEditImage(event) {
    const fp = new (huFilePicker())({
      type: "image",
      current: this.actor.img,
      callback: path => {
        this.actor.update({img: path});
      }
    });
    fp.browse();
  }


  _parseDescription(text) {
    if (!text) return '';
    
    // Convert markdown-style formatting to HTML
    return text
      .replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>') // ***bold-italic***
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>') // **bold**
      .replace(/\*(.+?)\*/g, '<em>$1</em>') // *italic*
      .replace(/\n/g, '<br>'); // newlines to <br>
  }

  async _onItemCreate(event) {
    event.preventDefault();
    const type = event.currentTarget.dataset.type;
    const itemData = {
      name: 'New Quality',
      type: type,
      system: {}
    };
    await this.actor.createEmbeddedDocuments('Item', [itemData]);
  }

  async _onItemEdit(event) {
    event.preventDefault();
    const itemId = $(event.currentTarget).closest('[data-item-id]').data('item-id');
    const item = this.actor.items.get(itemId);
    if (item) item.sheet.render(true);
  }

  async _onItemDelete(event) {
    event.preventDefault();
    const itemId = $(event.currentTarget).closest('[data-item-id]').data('item-id');
    await this.actor.deleteEmbeddedDocuments('Item', [itemId]);
  }

  async _onItemUseToggle(event) {
    const checkbox = event.currentTarget;
    const itemId = checkbox.dataset.itemId;
    const index = parseInt(checkbox.dataset.index);
    const item = this.actor.items.get(itemId);
    
    if (item) {
      // Stored array may be shorter than what's displayed (Max Rating changed,
      // or hasUses was just turned on). Normalize before writing so we never
      // persist a sparse array with holes.
      const ratingDice = this._parseDiceString(this.actor.system.rating?.max || '0D');
      const existing = Array.isArray(item.system.uses) ? item.system.uses : [];
      const uses = Array.from({ length: ratingDice }, (_, i) => existing[i] === true);
      if (index >= 0 && index < uses.length) uses[index] = checkbox.checked;
      await item.update({'system.uses': uses});
    }
  }

  _onDragStart(event) {
    const itemId = event.currentTarget.dataset.itemId;
    if (!itemId) return;
    
    const item = this.actor.items.get(itemId);
    const dragData = {
      type: 'Item',
      actorId: this.actor.id,
      data: item.toObject()
    };
    
    event.dataTransfer.setData('text/plain', JSON.stringify(dragData));
  }

  async _onSortDrop(event) {
    event.preventDefault();
    
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    if (!data || data.type !== 'Item') return;
    
    const item = this.actor.items.get(data.data._id);
    if (!item) return;
    
    // Get the drop target (support both old and new selectors)
    const dropTarget = event.target.closest('.pdf-item, .list-row');
    if (!dropTarget) return;
    
    const targetId = dropTarget.dataset.itemId;
    const target = this.actor.items.get(targetId);
    if (!target) return;
    
    // Get siblings of same type
    const siblings = this.actor.items.filter(i => i.type === item.type);
    
    // Sort update for the dropped item
    const sortUpdates = huIntegerSort(item, {
      target: target,
      siblings: siblings
    });
    
    const updateData = sortUpdates.map(u => {
      return { _id: u.target.id, sort: u.update.sort };
    });
    
    await this.actor.updateEmbeddedDocuments('Item', updateData);
  }

  _canDragStart(selector) {
    return this.isEditable;
  }

  _canDragDrop(selector) {
    return this.isEditable;
  }

  async _onDrop(event) {
    const data = HUTextEditor.getDragEventData(event);
    if (data.type === "Item") {
      return this._onDropItem(event, data);
    }
  }

  async _onDropItem(event, data) {
    if (!this.actor.isOwner) return false;
    const item = await Item.implementation.fromDropData(data);
    
    // Check if this item already belongs to this actor (reordering)
    const ownedItem = this.actor.items.get(item.id);
    
    if (ownedItem) {
      // Reordering existing item
      const dropTarget = event.target.closest('[data-item-id]');
      const targetId = dropTarget?.dataset?.itemId;
      
      if (targetId && targetId !== item.id) {
        const targetItem = this.actor.items.get(targetId);
        if (targetItem && ownedItem.type === targetItem.type) {
          const siblings = this.actor.items.filter(i => i.type === ownedItem.type);
          const sortUpdates = huIntegerSort(ownedItem, {
            target: targetItem,
            siblings: siblings,
            sortKey: 'sort'
          });
          const updateData = sortUpdates.map(u => ({_id: u.target.id, sort: u.update.sort}));
          return this.actor.updateEmbeddedDocuments("Item", updateData);
        }
      }
      return; // Same position, do nothing
    }
    
    // New item from outside - create it
    return this._onDropItemCreate(item);
  }

  async _onDropItemCreate(itemData) {
    itemData = itemData instanceof Array ? itemData : [itemData];
    return this.actor.createEmbeddedDocuments("Item", itemData);
  }

  async _updateObject(event, formData) {
    // Normalize dice values for rating fields
    if (formData['system.rating.current'] !== undefined) {
      let val = formData['system.rating.current'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.rating.current'] = val + 'D';
      }
    }
    
    if (formData['system.rating.max'] !== undefined) {
      let val = formData['system.rating.max'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.rating.max'] = val + 'D';
      }
    }

    // Max→Current follow (delta): when the crowd's rating Max changes, shift
    // its Current by the same delta (floored at 0), preserving damage taken.
    // Both fields submit every time, so compare against stored values.
    if (formData['system.rating.max'] !== undefined) {
      const oldMax = this._parseDiceString(foundry.utils.getProperty(this.actor, 'system.rating.max'));
      const newMax = this._parseDiceString(formData['system.rating.max']);
      const delta = newMax - oldMax;
      const storedCur = this._parseDiceString(foundry.utils.getProperty(this.actor, 'system.rating.current'));
      const submittedCur = formData['system.rating.current'] !== undefined
        ? this._parseDiceString(formData['system.rating.current'])
        : storedCur;
      if (delta !== 0 && submittedCur === storedCur) {
        formData['system.rating.current'] = `${Math.max(0, storedCur + delta)}D`;
      }
    }

    return super._updateObject(event, formData);
  }
}




/* ------------------------------------ */
/* Base Sheet                            */
/* ------------------------------------ */

class BaseSheet extends HUActorSheet {
  _getHeaderButtons() {
    return huAddThemeHeaderButton(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'base'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/base-sheet.hbs',
      width: 700,
      height: 800,
      resizable: true
    });
  }

  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;
    // Derive CURRENT for each Resistance from MAX - Damage - Fatigue
    deriveResistanceCurrent(context.system.resistances);

    // Bases get no Size double rolls (that's a Super Vehicle feature), so no
    // Size use checkboxes are prepared here.
    if (!context.system.size) context.system.size = {};

    // Organize items by type
    context.items = {
      specialization: [],
      power: []
    };

    for (let item of this.actor.items) {
      const itemData = item.toObject(false);
      
      // Parse description markdown for powers and specializations
      if (itemData.type === 'power' || itemData.type === 'specialization') {
        itemData.system.parsedDescription = this._parseMarkdown(itemData.system.description);
      }
      
      if (context.items[itemData.type]) {
        context.items[itemData.type].push(itemData);
      }
    }
    
    // Sort items by sort value
    for (let type in context.items) {
      context.items[type].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    // Initialize data structure if missing (for migrated actors)
    if (!context.system.creationPool) {
      context.system.creationPool = { total: 0, defenses: 0, specializations: 0, powers: 0 };
    }
    if (!context.system.size) {
      context.system.size = { scale: "human-scale", dice: "0D" };
    }
    if (!context.system.defenses) {
      context.system.defenses = {
        materialStrength: { value: 4 },
        security: { value: "1D" }
      };
    }
    if (!context.system.resistances) {
      context.system.resistances = {
        mind: { max: "0D", current: "0D" },
        composure: { max: "0D", current: "0D" }
      };
    }
    if (context.system.hasAI === undefined) {
      context.system.hasAI = false;
    }

    // Calculate creation pool totals
    context.system.creationPool = this._calculateCreationPool(context);

    // Calculate budget status
    context.budgetStatus = this._calculateBudgetStatus(context);

    // Single-ledger spend breakdown for the bottom bar
    context.spendLedger = this._calculateSpendLedger(context.system.creationPool, [
      { key: 'defenses', label: 'Size/Defenses' },
      { key: 'specializations', label: 'Distinctions' },
      { key: 'powers', label: 'Powers' }
    ]);

    return context;
  }

  _calculateCreationPool(context) {
    const pool = {
      defenses: 0,
      specializations: 0,
      powers: 0,
      total: context.system.creationPool?.total || 0  // Preserve user's input
    };

    // Safety check: ensure data structure exists
    if (!context.system.size) context.system.size = { scale: "human-scale", dice: "0D" };
    if (!context.system.defenses) context.system.defenses = {
      materialStrength: { value: 4 },
      security: { value: "1D" }
    };
    if (!context.system.resistances) context.system.resistances = {
      mind: { max: "0D", current: "0D" },
      composure: { max: "0D", current: "0D" }
    };

    // Calculate defenses
    // Size starts at 0D; Security starts at 1D; Material Strength starts at 4.
    // Material Strength is NOT a dice rating — it is a flat Target Number on the
    // 0-12 Material Strength scale (4 = brick and mortar), and every Resource
    // Die raises it by 1. Bases roll Security; they never roll Material
    // Strength, because attackers roll against it.
    const sizeDice = this._parseDiceString(context.system.size?.dice || "0D");
    const matStr = parseInt(context.system.defenses?.materialStrength?.value);
    const securityDice = this._parseDiceString(context.system.defenses?.security?.value || "1D");

    pool.defenses += sizeDice;
    pool.defenses += Math.max(0, (Number.isFinite(matStr) ? matStr : 4) - 4);
    pool.defenses += Math.max(0, securityDice - 1);

    // If has AI, count Mind and Composure (they start at 0D)
    if (context.system.hasAI) {
      pool.defenses += this._parseDiceString(context.system.resistances?.mind?.max || "0D");
      pool.defenses += this._parseDiceString(context.system.resistances?.composure?.max || "0D");
    }

    // Calculate specializations (simple sum)
    for (let spec of context.items.specialization || []) {
      pool.specializations += this._parseDiceString(spec.system.rating);
    }

    // Calculate powers (sum allocation values)
    for (let power of context.items.power || []) {
      pool.powers += this._parseDiceString(power.system.allocation);
    }

    // DON'T overwrite pool.total - that's the user's budget input!

    return pool;
  }

  _calculateBudgetStatus(context) {
    // Budget is the manual input from the user (how much they have to spend)
    const budget = parseInt(context.system.creationPool.total) || 0;
    
    // Spent is the calculated total from defenses + specializations + powers
    const spent = (context.system.creationPool.defenses || 0) + 
                  (context.system.creationPool.specializations || 0) + 
                  (context.system.creationPool.powers || 0);
    
    const difference = budget - spent;

    let status = {
      difference: difference,
      spent: spent,
      budget: budget,
      message: '',
      type: ''
    };

    if (difference < 0) {
      status.type = 'overspent';
      status.message = `Overspent by ${Math.abs(difference)}D`;
    } else if (difference > 0) {
      status.type = 'remaining';
      status.message = `Remaining: ${difference}D`;
    } else {
      status.type = 'balanced';
      status.message = `Base Balanced`;
    }

    return status;
  }

  _calculateSpendLedger(pool, cats) {
    pool = pool || {};
    const budget = parseInt(pool.total) || 0;
    const terms = cats.map(c => ({ label: c.label, value: pool[c.key] || 0 }));
    const spent = terms.reduce((s, t) => s + t.value, 0);
    return {
      budget: budget,
      terms: terms,
      spent: spent,
      balanced: spent === budget,
      difference: budget - spent,
      unspent: (budget - spent) > 0,
      overspent: (budget - spent) < 0,
      overBy: Math.abs(Math.min(0, budget - spent))
    };
  }

  async _onDiceStep(event) {
    event.preventDefault();
    const btn = event.currentTarget;
    const field = btn.dataset.field;
    const dir = btn.dataset.dir === 'up' ? 1 : -1;
    const raw = foundry.utils.getProperty(this.actor, field);
    const m = (raw || '0').toString().match(/(\d+)/);
    let n = m ? parseInt(m[1]) : 0;
    n = Math.max(0, n + dir);
    await this.actor.update({ [field]: `${n}D` });
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  _parseMarkdown(text) {
    if (!text) return '';
    // Convert ***text*** to <strong><em>text</em></strong>
    text = text.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
    // Convert **text** to <strong>text</strong>
    text = text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    // Convert *text* to <em>text</em>
    text = text.replace(/\*(.*?)\*/g, '<em>$1</em>');
    // Convert newlines to <br> tags for proper line breaks
    text = text.replace(/\n/g, '<br>');
    // Wrap plain (non-forms) description text so CSS can give it a right
    // boundary that clears the d20/chit/controls column.
    return `<div class="pdf-desc-text">${text}</div>`;
  }

  activateListeners(html) {
    super.activateListeners(html);
    html.find('.dice-step').click(this._onDiceStep.bind(this));
    // Normalize dice inputs to "XD" on blur (skip number-type Damage/Fatigue boxes)
    html.find('input[type="text"][name$=".max"], input[type="text"][name$=".value"], input[type="text"][name="system.rating.max"]').on('blur', function() {
      const raw = (this.value || '').toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(raw)) this.value = raw + 'D';
    });

    if (!this.isEditable) return;

    // Edit mode toggle
    html.find('[data-action="toggleEditMode"]').click(this._onToggleEditMode.bind(this));
    // Sync edit mode state from actor flag on every render
    const _editMode = this.actor.getFlag('heroes-unbound-d10', 'editMode');
    const _form = html.hasClass('heroes-unbound-d10') ? html : html.closest('.heroes-unbound-d10');
    if (_form.length) _form.toggleClass('edit-mode', !!_editMode);
    else html.toggleClass('edit-mode', !!_editMode);
    if (_editMode) {
      html.find('.pdf-edit-toggle').addClass('active').find('i').removeClass('fa-lock').addClass('fa-lock-open');
    } else {
      html.find('.pdf-edit-toggle').removeClass('active').find('i').removeClass('fa-lock-open').addClass('fa-lock');
    }

    // Portrait image editing
    html.find('.pdf-portrait, .profile-img').click(this._onEditImage.bind(this));

    // Roller buttons
    html.find('[data-action="rollAttack"]').click(this._onRollAttack.bind(this));
    html.find('[data-action="rollAction"]').click(this._onRollAction.bind(this));
    html.find('[data-action="rollDefense"]').click(this._onRollDefense.bind(this));

    // Item management
    html.find('[data-action="createItem"]').click(this._onCreateItem.bind(this));
    html.find('[data-action="editItem"]').click(this._onEditItem.bind(this));
    html.find('[data-action="deleteItem"]').click(this._onDeleteItem.bind(this));

    // Power uses checkboxes
    html.find('.use-checkbox').change(this._onToggleUse.bind(this));
    
    // Size use checkboxes
    html.find('.size-use-checkbox').change(this._onToggleSizeUse.bind(this));

    // Size scale dropdown handler
    html.find('[name="system.size.scale"]').change(this._onSizeScaleChange.bind(this));

    // Quick Roll from aptitudes, resistances, defenses, and powers
    html.find('[data-action="quickRoll"]').click(this._onQuickRoll.bind(this));

    // Print/Export to PDF
    html.find('[data-action="printSheet"]').click(this._onPrintSheet.bind(this));

    // Drag and drop for item sorting
    const dragHandler = (ev) => this._onDragStart(ev);
    html.find('.pdf-item, .list-row').each((i, li) => {
      li.setAttribute('draggable', true);
      li.addEventListener('dragstart', dragHandler, false);
    });
    
    // Drop handlers
    const dropHandler = (ev) => this._onSortDrop(ev);
    const dragoverHandler = (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
    };
    
    html.find('.pdf-list, .items-list').each((i, list) => {
      list.addEventListener('drop', dropHandler, false);
      list.addEventListener('dragover', dragoverHandler, false);
    });
  }

  async _onSizeScaleChange(event) {
    const scale = event.target.value;
    const diceInput = event.target.parentElement.querySelector('[name="system.size.dice"]');
    
    if (scale === 'human-scale') {
      // Human-scale is always 0D and readonly
      diceInput.value = '0D';
      diceInput.setAttribute('readonly', true);
      diceInput.classList.add('disabled-field');
      await this.actor.update({'system.size.dice': '0D'});
    } else {
      // Enable the input for Small/Large
      diceInput.removeAttribute('readonly');
      diceInput.classList.remove('disabled-field');
      // If it was 0D, reset to 1D as a sensible default
      if (diceInput.value === '0D' || !diceInput.value) {
        diceInput.value = '1D';
        await this.actor.update({'system.size.dice': '1D'});
      }
    }
  }

  async _onToggleSizeUse(event) {
    event.preventDefault();
    const index = parseInt(event.currentTarget.dataset.index);
    const uses = this.actor.system.size?.uses || [];
    uses[index] = event.currentTarget.checked;
    await this.actor.update({ 'system.size.uses': uses });
  }

  _onDragStart(event) {
    const itemId = event.currentTarget.dataset.itemId;
    if (!itemId) return;
    
    const item = this.actor.items.get(itemId);
    const dragData = {
      type: 'Item',
      actorId: this.actor.id,
      data: item.toObject()
    };
    
    event.dataTransfer.setData('text/plain', JSON.stringify(dragData));
  }

  async _onSortDrop(event) {
    event.preventDefault();
    
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    if (!data || data.type !== 'Item') return;
    
    const item = this.actor.items.get(data.data._id);
    if (!item) return;
    
    // Get the drop target (support both old and new selectors)
    const dropTarget = event.target.closest('.pdf-item, .list-row');
    if (!dropTarget) return;
    
    const targetId = dropTarget.dataset.itemId;
    const target = this.actor.items.get(targetId);
    if (!target) return;
    
    // Get siblings of same type
    const siblings = this.actor.items.filter(i => i.type === item.type);
    
    // Sort update for the dropped item
    const sortUpdates = huIntegerSort(item, {
      target: target,
      siblings: siblings
    });
    
    const updateData = sortUpdates.map(u => {
      return { _id: u.target.id, sort: u.update.sort };
    });
    
    await this.actor.updateEmbeddedDocuments('Item', updateData);
  }

  /**
   * Handle quick roll from aptitude, resistance, defense, or power die icons
   */
  async _onQuickRoll(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const source = element.dataset.source;
    const key = element.dataset.key;
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    
    // Format the source name for display
    const sourceName = key;
    const sourceType = source.charAt(0).toUpperCase() + source.slice(1);
    
    const content = `
      <div style="text-align: center; margin-bottom: 15px;">
        <div style="font-size: 14px; font-weight: 600; margin-bottom: 5px;">${sourceType}: ${sourceName}</div>
        <div style="font-size: 24px; font-weight: bold; color: var(--color-blue);">${value}</div>
      </div>
      <div style="font-size: 12px; color: #666; text-align: center;">Select a roll type:</div>
    `;
    
    new HUDialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value, kbItemId)
        },
        defense: {
          icon: '<i class="fas fa-shield-alt"></i>',
          label: 'Defense',
          callback: () => this._onRollDefense(null, value)
        },
        action: {
          icon: '<i class="fas fa-running"></i>',
          label: 'Action',
          callback: () => this._onRollAction(null, value)
        }
      },
      default: 'attack'
    }, {
      width: 340
    }).render(true);
  }

  /**
   * Handle print/export to PDF
   */
  _onPrintSheet(event) {
    event.preventDefault();
    
    // Get the sheet element and its containers
    const sheet = this.element[0];
    const windowApp = sheet.closest('.window-app');
    const windowContent = windowApp?.querySelector('.window-content');
    
    // Store original inline styles
    const originalWindowStyle = windowApp?.getAttribute('style') || '';
    const originalContentStyle = windowContent?.getAttribute('style') || '';
    const originalSheetStyle = sheet.getAttribute('style') || '';
    
    // Temporarily override inline styles for printing
    if (windowApp) {
      windowApp.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; right: 0 !important; top: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    if (windowContent) {
      windowContent.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    // Center the fixed-width sheet horizontally with auto margins — this is
    // container-independent (works in normal flow regardless of the parent's
    // display type), unlike flex centering which depends on the parent. These
    // are inline styles because the handler applies inline cssText, which
    // overrides the @media print stylesheet rules.
    sheet.style.cssText = 'position: static !important; width: 8in !important; max-width: 8in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: scale(0.95) !important; transform-origin: top center !important;';
    
    // Print
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      if (windowApp) windowApp.setAttribute('style', originalWindowStyle);
      if (windowContent) windowContent.setAttribute('style', originalContentStyle);
      sheet.setAttribute('style', originalSheetStyle);
    }, 100);
  }

  async _onToggleEditMode(event) {
    event.preventDefault();
    const isEdit = !this.actor.getFlag('heroes-unbound-d10', 'editMode');
    await this.actor.setFlag('heroes-unbound-d10', 'editMode', isEdit);
    const form = this.element.find('.heroes-unbound-d10')[0];
    if (form) form.classList.toggle('edit-mode', isEdit);
    const toggle = this.element.find('.pdf-edit-toggle')[0];
    if (toggle) {
      toggle.classList.toggle('active', isEdit);
      const icon = toggle.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-lock', !isEdit);
        icon.classList.toggle('fa-lock-open', isEdit);
      }
    }
  }

  async _onRollAttack(event, startingPool = null, kbItemId = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Critical Strike (reduce attack pool; if you hit, roll 2&times; sacrificed dice as bonus successes &mdash; these can trigger Knockback)</li>
                <li>Full Attack (declare with your Dynamic Action; +1D attacks, &minus;1D defenses until the start of your next Panel)</li>
                <li>Grappling (Basic: hold; each extra Success Level: 1 consequence)</li>
                <li>Precision Strike (declare a Resistance; treat Success Level as one lower for consequences &mdash; Basic inflicts none, Ultimate four, beating the defense by 5+ five; all consequences hit that Resistance)</li>
                <li>Tactical Strike (no consequences; Basic: &minus;1D until the end of the target's next Panel; each extra Success Level: &minus;2D once, or +1 Panel)</li>
              </ul>
              <details style="margin-top: 8px;">
                <summary style="cursor: pointer; font-weight: bold;">Common Modifiers</summary>
                <ul style="margin: 6px 0 0 0; padding-left: 18px;">
                  <li>Move &amp; Attack: &minus;1D (voluntary movement only)</li>
                  <li>Aim (spend the Page aiming, no move or action): +1D to next attack</li>
                  <li>Prone target: +1D melee, &minus;1D ranged</li>
                  <li>Surprise: +1D if unaware in combat; +2D if unaware and out of combat</li>
                  <li>Concealment: &minus;1D partial, &minus;2D mostly</li>
                  <li>Range: &minus;1D long, &minus;2D extreme</li>
                </ul>
              </details>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double, kbItemId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeAttackRoll(pool, modifier, double, kbItemId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → <strong>${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</strong></p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

    // rollForMessage is whichever roll was actually kept (the better of a
    // Double Roll, or the fractional die), so Knockback reads the dice the
    // attack is resolved with.
    const kbItem = kbItemId ? this.actor.items.get(kbItemId) : null;
    flavor += huKnockbackBlock(kbItem, result, rollForMessage);

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }

  async _onRollAction(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>TN:</label>
              <input type="number" name="tn" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <div class="form-group" style="display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; margin: 0 0 10px 0;">
                <label style="white-space: nowrap;">Common Action:</label>
                <select name="preset" data-actor-type="${this.actor.type}" style="width: 100%;">${huActionPresetOptions(this.actor.type)}</select>
              </div>
              <div class="hu-preset-hint">${huActionPresetHintList(this.actor.type)}</div>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Action Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const tn = parseInt(html.find('[name="tn"]').val()) || 0;
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            const presetId = html.find('[name="preset"]').val();
            await this._executeActionRoll(pool, tn, modifier, double, presetId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="preset"]').on('change', function() {
          const form = $(this).closest('form');
          const preset = huActionPreset($(this).val());
          if (preset) {
            form.find('[name="pool"]').val(preset.pool);
            form.find('[name="tn"]').val(preset.tn);
            form.find('.hu-preset-hint').html(huActionPresetHintOne(preset));
          } else {
            form.find('.hu-preset-hint').html(huActionPresetHintList($(this).data('actor-type')));
          }
        });
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeActionRoll(pool, tn, modifier, double, presetId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    let successLevel = '';
    let successLevelNum = 0;
    let success = true;

    if (tn > 0) {
      const margin = result - tn;
      success = result >= tn;
      
      if (success) {
        if (margin >= 4) { successLevel = 'Ultimate'; successLevelNum = 5; }
        else if (margin >= 3) { successLevel = 'Legendary'; successLevelNum = 4; }
        else if (margin >= 2) { successLevel = 'Superior'; successLevelNum = 3; }
        else if (margin >= 1) { successLevel = 'Major'; successLevelNum = 2; }
        else { successLevel = 'Basic'; successLevelNum = 1; }
      }
      
      flavor += `<p>Count: <strong>${result}</strong> vs TN: <strong>${tn}</strong> (Margin: ${margin >= 0 ? '+' : ''}${margin})</p>`;
      if (success) {
        flavor += `<p><strong class="hu-success">✓ Success Level: ${successLevelNum} (${successLevel})</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ FAILURE</strong></p>`;
      }
    } else {
      flavor += `<p><strong class="hu-callout">Count: ${result}</strong></p>`;
    }

    // Action-specific read-back, supplied by the preset table
    const huPreset = huActionPreset(presetId);
    if (huPreset && typeof huPreset.summarize === 'function') {
      const extra = huPreset.summarize({
        total: result, tn, success,
        levelNum: successLevelNum, level: successLevel,
        margin: tn > 0 ? result - tn : 0
      });
      if (extra) {
        flavor += `<hr style="margin: 6px 0;"><p style="margin: 0 0 4px 0;"><em>${huPreset.label}</em></p>` + extra;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollDefense(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Attack Count:</label>
              <input type="number" name="attack" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Defend Other (delayed action; roll your defense for an ally)</li>
                <li>Interpose (delayed action; must have movement left to reach them &mdash; deduct it; you become the target)</li>
                <li>Full Defense (+1D to all defenses until the start of your next Panel; uses your Dynamic Action)</li>
                <li>Cannot defend with the same Attribute twice in a Page</li>
                <li>Physical/Mental Defense may repeat in a Page at a cumulative &minus;1D (resets next Page)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Defense Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const attackCount = parseInt(html.find('[name="attack"]').val()) || 0;
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeDefenseRoll(pool, attackCount, modifier, double);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeDefenseRoll(pool, attackCount, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-defense"><h3>Defense Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p>Defense Count: <strong>${result}</strong> vs Attack Count: <strong>${attackCount}</strong></p>`;

    let consequences = 0;
    if (result > attackCount) {
      flavor += `<p><strong class="hu-success">✓ DEFENDED — No consequences</strong></p>`;
    } else {
      consequences = (attackCount - result) + 1;
      if (consequences >= 6) {
        // Beat the defense by 5 or more: knockout instead of consequences.
        flavor += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — all Resistances reduced to 0D; target incapacitated</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ HIT — ${consequences} Consequence${consequences > 1 ? 's' : ''}</strong></p>`;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  _onEditImage(event) {
    const fp = new (huFilePicker())({
      type: "image",
      current: this.actor.img,
      callback: path => {
        this.actor.update({img: path});
      }
    });
    fp.browse();
  }

  async _onCreateItem(event) {
    event.preventDefault();
    const type = event.currentTarget.dataset.type;
    // Use "Distinction" instead of "Specialization" for base sheets
    const displayName = type === 'specialization' ? 'Distinction' : type.charAt(0).toUpperCase() + type.slice(1);
    const itemData = {
      name: `New ${displayName}`,
      type: type,
      system: {}
    };
    await this.actor.createEmbeddedDocuments('Item', [itemData]);
  }

  async _onEditItem(event) {
    event.preventDefault();
    const itemId = event.currentTarget.closest('[data-item-id]').dataset.itemId;
    const item = this.actor.items.get(itemId);
    if (item) item.sheet.render(true);
  }

  async _onDeleteItem(event) {
    event.preventDefault();
    const itemId = event.currentTarget.closest('[data-item-id]').dataset.itemId;
    await this.actor.deleteEmbeddedDocuments('Item', [itemId]);
  }

  async _onToggleUse(event) {
    const checkbox = event.currentTarget;
    const itemId = checkbox.dataset.itemId;
    const index = parseInt(checkbox.dataset.index);
    const item = this.actor.items.get(itemId);
    
    if (item) {
      const uses = [...item.system.uses];
      uses[index] = checkbox.checked;
      await item.update({'system.uses': uses});
    }
  }

  _canDragStart(selector) {
    return this.isEditable;
  }

  _canDragDrop(selector) {
    return this.isEditable;
  }

  async _onDrop(event) {
    const data = HUTextEditor.getDragEventData(event);
    if (data.type === "Item") {
      return this._onDropItem(event, data);
    }
  }

  async _onDropItem(event, data) {
    if (!this.actor.isOwner) return false;
    const item = await Item.implementation.fromDropData(data);
    
    // Check if this item already belongs to this actor (reordering)
    const ownedItem = this.actor.items.get(item.id);
    
    if (ownedItem) {
      // Reordering existing item
      const dropTarget = event.target.closest('[data-item-id]');
      const targetId = dropTarget?.dataset?.itemId;
      
      if (targetId && targetId !== item.id) {
        const targetItem = this.actor.items.get(targetId);
        if (targetItem && ownedItem.type === targetItem.type) {
          const siblings = this.actor.items.filter(i => i.type === ownedItem.type);
          const sortUpdates = huIntegerSort(ownedItem, {
            target: targetItem,
            siblings: siblings,
            sortKey: 'sort'
          });
          const updateData = sortUpdates.map(u => ({_id: u.target.id, sort: u.update.sort}));
          return this.actor.updateEmbeddedDocuments("Item", updateData);
        }
      }
      return; // Same position, do nothing
    }
    
    // New item from outside - create it
    return this._onDropItemCreate(item);
  }

  async _onDropItemCreate(itemData) {
    itemData = itemData instanceof Array ? itemData : [itemData];
    return this.actor.createEmbeddedDocuments("Item", itemData);
  }

  async _updateObject(event, formData) {
    // Handle Creation Pool separately - strip D and store as number
    if (formData['system.creationPool.total'] !== undefined) {
      const poolValue = formData['system.creationPool.total'];
      const normalized = this._normalizeDiceString(poolValue);
      // Strip the D and store as a number
      formData['system.creationPool.total'] = parseInt(normalized.replace(/D/gi, '')) || 0;
    }

    // Normalize dice strings to add "D" suffix
    const diceFields = [
      'system.size.dice',
      // Material Strength is deliberately NOT in this list: it is a flat Target
      // Number on the 0-12 scale, and this loop appends a "D" to everything it
      // names. Listing it would save a typed 6 as "6D".
      'system.defenses.security.value',
      'system.aptitudes.intellect.value',
      'system.aptitudes.presence.value',
      'system.resistances.mind.max',
      'system.resistances.mind.current',
      'system.resistances.composure.max',
      'system.resistances.composure.current'
    ];

    for (let field of diceFields) {
      if (formData[field] !== undefined) {
        formData[field] = this._normalizeDiceString(formData[field]);
      }
    }

    // Material Strength runs 0 (tissue paper) to 12 (unobtanium); bases start
    // at 4 (brick and mortar) and each Resource Die raises it by 1.
    const msField = 'system.defenses.materialStrength.value';
    if (formData[msField] !== undefined) {
      const ms = parseInt(formData[msField]);
      formData[msField] = Number.isFinite(ms) ? Math.min(12, Math.max(0, ms)) : 4;
    }

    applyMaxDeltaToCurrent(this.actor, formData,
      ['fortitude','reaction','mind','composure'], this._parseDiceString.bind(this));

    return super._updateObject(event, formData);
  }

  _normalizeDiceString(value) {
    if (!value) return '';
    
    let str = value.toString().trim().toUpperCase();
    str = str.replace(/D/g, '');
    
    if (/^\d+$/.test(str)) {
      return str + 'D';
    }
    
    return value;
  }
}

/* ------------------------------------ */
/* Vehicle Sheet                         */
/* ------------------------------------ */

class VehicleSheet extends HUActorSheet {
  _getHeaderButtons() {
    return huAddThemeHeaderButton(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'vehicle'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/vehicle-sheet.hbs',
      width: 700,
      height: 800,
      resizable: true,
      tabs: [{
        navSelector: '.sheet-tabs',
        contentSelector: '.sheet-body',
        initial: 'stats'
      }],
      dragDrop: [{dragSelector: '.item-list .item', dropSelector: null}],
      scrollY: ['.tab']
    });
  }

  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;
    // Derive CURRENT for each Resistance from MAX - Damage - Fatigue
    deriveResistanceCurrent(context.system.resistances);

    // Initialize size uses array based on dice rating
    const sizeRating = this._parseDiceString(context.system.size?.dice || "0D");
    if (!context.system.size) context.system.size = {};
    context.system.size.uses = new Array(sizeRating).fill(false);
    if (actorData.system.size?.uses) {
      // Restore saved checkbox states
      for (let i = 0; i < Math.min(sizeRating, actorData.system.size.uses.length); i++) {
        context.system.size.uses[i] = actorData.system.size.uses[i] || false;
      }
    }

    // Organize items by type
    context.items = {
      specialization: [],
      power: []
    };

    for (let item of this.actor.items) {
      const itemData = item.toObject(false);
      
      // Parse markdown in descriptions
      if (itemData.system.description) {
        itemData.system.parsedDescription = this._parseMarkdown(itemData.system.description);
      }
      
      if (context.items[itemData.type]) {
        context.items[itemData.type].push(itemData);
      }
    }
    
    // Sort items by sort value
    for (let type in context.items) {
      context.items[type].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    // Calculate creation pool totals
    context.system.creationPool = this._calculateCreationPool(context);

    // Calculate budget status
    context.budgetStatus = this._calculateBudgetStatus(context);

    // Single-ledger spend breakdown for the bottom bar. Size and Defenses are
    // shown as a single combined "Size/Defenses" term (they're separate in the
    // pool math but read as one line item on the build bar).
    const sizeDefensesPool = {
      ...context.system.creationPool,
      sizeDefenses: (context.system.creationPool.size || 0) + (context.system.creationPool.defenses || 0)
    };
    context.spendLedger = this._calculateSpendLedger(sizeDefensesPool, [
      { key: 'sizeDefenses', label: 'Size/Defenses' },
      { key: 'aptitudes', label: 'Aptitudes' },
      { key: 'resistances', label: 'Resistances' },
      { key: 'specializations', label: 'Distinctions' },
      { key: 'powers', label: 'Powers' }
    ]);

    return context;
  }

  _calculateCreationPool(context) {
    const pool = {
      size: 0,
      defenses: 0,
      aptitudes: 0,
      resistances: 0,
      specializations: 0,
      powers: 0,
      total: context.system.creationPool?.total || 0
    };

    // Size (from 0D baseline)
    pool.size = this._parseDiceString(context.system.size?.dice || "0D");

    // Defenses (both start at 1D baseline)
    pool.defenses += Math.max(0, this._parseDiceString(context.system.defenses?.physicalDefense?.value || "1D") - 1);
    pool.defenses += Math.max(0, this._parseDiceString(context.system.defenses?.security?.value || "1D") - 1);

    // Aptitudes (Might and Dex start at 1D, Int and Pres start at 0D)
    pool.aptitudes += Math.max(0, this._parseDiceString(context.system.aptitudes?.might?.value || "1D") - 1);
    pool.aptitudes += Math.max(0, this._parseDiceString(context.system.aptitudes?.dexterity?.value || "1D") - 1);
    pool.aptitudes += this._parseDiceString(context.system.aptitudes?.intellect?.value || "0D");
    pool.aptitudes += this._parseDiceString(context.system.aptitudes?.presence?.value || "0D");

    // Resistances (Fort and React start at 1D, Mind and Comp start at 0D)
    pool.resistances += Math.max(0, this._parseDiceString(context.system.resistances?.fortitude?.max || "1D") - 1);
    pool.resistances += Math.max(0, this._parseDiceString(context.system.resistances?.reaction?.max || "1D") - 1);
    pool.resistances += this._parseDiceString(context.system.resistances?.mind?.max || "0D");
    pool.resistances += this._parseDiceString(context.system.resistances?.composure?.max || "0D");

    // Specializations
    for (let spec of context.items.specialization || []) {
      pool.specializations += this._parseDiceString(spec.system.rating);
    }

    // Powers
    for (let power of context.items.power || []) {
      pool.powers += this._parseDiceString(power.system.allocation);
    }

    return pool;
  }

  _calculateBudgetStatus(context) {
    const budget = parseInt(context.system.creationPool.total) || 0;
    
    const spent = (context.system.creationPool.size || 0) + 
                  (context.system.creationPool.defenses || 0) + 
                  (context.system.creationPool.aptitudes || 0) + 
                  (context.system.creationPool.resistances || 0) + 
                  (context.system.creationPool.specializations || 0) + 
                  (context.system.creationPool.powers || 0);
    
    const difference = budget - spent;

    let status = {
      difference: difference,
      spent: spent,
      budget: budget,
      message: '',
      type: ''
    };

    if (difference < 0) {
      status.type = 'overspent';
      status.message = `Overspent by ${Math.abs(difference)}D`;
    } else if (difference > 0) {
      status.type = 'remaining';
      status.message = `Remaining: ${difference}D`;
    } else {
      status.type = 'balanced';
      status.message = `Vehicle Balanced`;
    }

    return status;
  }

  _calculateSpendLedger(pool, cats) {
    pool = pool || {};
    const budget = parseInt(pool.total) || 0;
    const terms = cats.map(c => ({ label: c.label, value: pool[c.key] || 0 }));
    const spent = terms.reduce((s, t) => s + t.value, 0);
    return {
      budget: budget,
      terms: terms,
      spent: spent,
      balanced: spent === budget,
      difference: budget - spent,
      unspent: (budget - spent) > 0,
      overspent: (budget - spent) < 0,
      overBy: Math.abs(Math.min(0, budget - spent))
    };
  }

  async _onDiceStep(event) {
    event.preventDefault();
    const btn = event.currentTarget;
    const field = btn.dataset.field;
    const dir = btn.dataset.dir === 'up' ? 1 : -1;
    const raw = foundry.utils.getProperty(this.actor, field);
    const m = (raw || '0').toString().match(/(\d+)/);
    let n = m ? parseInt(m[1]) : 0;
    n = Math.max(0, n + dir);
    await this.actor.update({ [field]: `${n}D` });
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  _parseMarkdown(text) {
    if (!text) return '';
    text = text.replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>');
    text = text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/\*(.*?)\*/g, '<em>$1</em>');
    // Convert newlines to <br> tags for proper line breaks
    text = text.replace(/\n/g, '<br>');
    // Wrap plain (non-forms) description text so CSS can give it a right
    // boundary that clears the d20/chit/controls column.
    return `<div class="pdf-desc-text">${text}</div>`;
  }

  activateListeners(html) {
    super.activateListeners(html);
    html.find('.dice-step').click(this._onDiceStep.bind(this));
    // Normalize dice inputs to "XD" on blur (skip number-type Damage/Fatigue boxes)
    html.find('input[type="text"][name$=".max"], input[type="text"][name$=".value"], input[type="text"][name="system.rating.max"]').on('blur', function() {
      const raw = (this.value || '').toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(raw)) this.value = raw + 'D';
    });

    if (!this.isEditable) return;

    // Edit mode toggle
    html.find('[data-action="toggleEditMode"]').click(this._onToggleEditMode.bind(this));
    // Sync edit mode state from actor flag on every render
    const _editMode = this.actor.getFlag('heroes-unbound-d10', 'editMode');
    const _form = html.hasClass('heroes-unbound-d10') ? html : html.closest('.heroes-unbound-d10');
    if (_form.length) _form.toggleClass('edit-mode', !!_editMode);
    else html.toggleClass('edit-mode', !!_editMode);
    if (_editMode) {
      html.find('.pdf-edit-toggle').addClass('active').find('i').removeClass('fa-lock').addClass('fa-lock-open');
    } else {
      html.find('.pdf-edit-toggle').removeClass('active').find('i').removeClass('fa-lock-open').addClass('fa-lock');
    }

    // Portrait image editing
    html.find('.pdf-portrait, .profile-img').click(this._onEditImage.bind(this));

    // Roller buttons
    html.find('[data-action="rollAttack"]').click(this._onRollAttack.bind(this));
    html.find('[data-action="rollAction"]').click(this._onRollAction.bind(this));
    html.find('[data-action="rollDefense"]').click(this._onRollDefense.bind(this));

    // Item management
    html.find('[data-action="createItem"]').click(this._onCreateItem.bind(this));
    html.find('[data-action="editItem"]').click(this._onEditItem.bind(this));
    html.find('[data-action="deleteItem"]').click(this._onDeleteItem.bind(this));

    // Lifting and Movement dialogs
    html.find('[data-action="editLifting"]').click(this._onEditLifting.bind(this));
    html.find('[data-action="editMovement"]').click(this._onEditMovement.bind(this));

    // Checkboxes for uses
    html.find('.use-checkbox').change(this._onToggleUse.bind(this));
    
    // Size use checkboxes
    html.find('.size-use-checkbox').change(this._onToggleSizeUse.bind(this));

    // Size scale dropdown handler
    html.find('[name="system.size.scale"]').change(this._onSizeScaleChange.bind(this));

    // Quick Roll from aptitudes, resistances, defenses, and powers
    html.find('[data-action="quickRoll"]').click(this._onQuickRoll.bind(this));

    // Print/Export to PDF
    html.find('[data-action="printSheet"]').click(this._onPrintSheet.bind(this));

    // Drag and drop for item sorting
    const dragHandler = (ev) => this._onDragStart(ev);
    html.find('.pdf-item, .list-row').each((i, li) => {
      li.setAttribute('draggable', true);
      li.addEventListener('dragstart', dragHandler, false);
    });
    
    // Drop handlers
    const dropHandler = (ev) => this._onSortDrop(ev);
    const dragoverHandler = (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
    };
    
    html.find('.pdf-list, .items-list').each((i, list) => {
      list.addEventListener('drop', dropHandler, false);
      list.addEventListener('dragover', dragoverHandler, false);
    });
  }

  async _onSizeScaleChange(event) {
    const scale = event.target.value;
    const diceInput = event.target.parentElement.querySelector('[name="system.size.dice"]');
    
    if (scale === 'human-scale') {
      // Human-scale (Average) is always 0D and readonly
      diceInput.value = '0D';
      diceInput.setAttribute('readonly', true);
      diceInput.classList.add('disabled-field');
      await this.actor.update({'system.size.dice': '0D'});
    } else {
      // Enable the input for Small/Large
      diceInput.removeAttribute('readonly');
      diceInput.classList.remove('disabled-field');
      // If it was 0D, reset to 1D as a sensible default
      if (diceInput.value === '0D' || !diceInput.value) {
        diceInput.value = '1D';
        await this.actor.update({'system.size.dice': '1D'});
      }
    }
  }

  async _onToggleSizeUse(event) {
    event.preventDefault();
    const index = parseInt(event.currentTarget.dataset.index);
    const uses = this.actor.system.size?.uses || [];
    uses[index] = event.currentTarget.checked;
    await this.actor.update({ 'system.size.uses': uses });
  }

  _onDragStart(event) {
    const itemId = event.currentTarget.dataset.itemId;
    if (!itemId) return;
    
    const item = this.actor.items.get(itemId);
    const dragData = {
      type: 'Item',
      actorId: this.actor.id,
      data: item.toObject()
    };
    
    event.dataTransfer.setData('text/plain', JSON.stringify(dragData));
  }

  async _onSortDrop(event) {
    event.preventDefault();
    
    const data = JSON.parse(event.dataTransfer.getData('text/plain'));
    if (!data || data.type !== 'Item') return;
    
    const item = this.actor.items.get(data.data._id);
    if (!item) return;
    
    // Get the drop target (support both old and new selectors)
    const dropTarget = event.target.closest('.pdf-item, .list-row');
    if (!dropTarget) return;
    
    const targetId = dropTarget.dataset.itemId;
    const target = this.actor.items.get(targetId);
    if (!target) return;
    
    // Get siblings of same type
    const siblings = this.actor.items.filter(i => i.type === item.type);
    
    // Sort update for the dropped item
    const sortUpdates = huIntegerSort(item, {
      target: target,
      siblings: siblings
    });
    
    const updateData = sortUpdates.map(u => {
      return { _id: u.target.id, sort: u.update.sort };
    });
    
    await this.actor.updateEmbeddedDocuments('Item', updateData);
  }

  /**
   * Handle quick roll from aptitude, resistance, defense, or power die icons
   */
  async _onQuickRoll(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const source = element.dataset.source;
    const key = element.dataset.key;
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    
    // Format the source name for display
    const sourceName = key;
    const sourceType = source.charAt(0).toUpperCase() + source.slice(1);
    
    const content = `
      <div style="text-align: center; margin-bottom: 15px;">
        <div style="font-size: 14px; font-weight: 600; margin-bottom: 5px;">${sourceType}: ${sourceName}</div>
        <div style="font-size: 24px; font-weight: bold; color: var(--color-blue);">${value}</div>
      </div>
      <div style="font-size: 12px; color: #666; text-align: center;">Select a roll type:</div>
    `;
    
    new HUDialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value, kbItemId)
        },
        defense: {
          icon: '<i class="fas fa-shield-alt"></i>',
          label: 'Defense',
          callback: () => this._onRollDefense(null, value)
        },
        action: {
          icon: '<i class="fas fa-running"></i>',
          label: 'Action',
          callback: () => this._onRollAction(null, value)
        }
      },
      default: 'attack'
    }, {
      width: 340
    }).render(true);
  }

  /**
   * Handle print/export to PDF
   */
  _onPrintSheet(event) {
    event.preventDefault();
    
    // Get the sheet element and its containers
    const sheet = this.element[0];
    const windowApp = sheet.closest('.window-app');
    const windowContent = windowApp?.querySelector('.window-content');
    
    // Store original inline styles
    const originalWindowStyle = windowApp?.getAttribute('style') || '';
    const originalContentStyle = windowContent?.getAttribute('style') || '';
    const originalSheetStyle = sheet.getAttribute('style') || '';
    
    // Temporarily override inline styles for printing
    if (windowApp) {
      windowApp.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; right: 0 !important; top: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    if (windowContent) {
      windowContent.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
    }
    // Center the fixed-width sheet horizontally with auto margins — this is
    // container-independent (works in normal flow regardless of the parent's
    // display type), unlike flex centering which depends on the parent. These
    // are inline styles because the handler applies inline cssText, which
    // overrides the @media print stylesheet rules.
    sheet.style.cssText = 'position: static !important; width: 8in !important; max-width: 8in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: scale(0.95) !important; transform-origin: top center !important;';
    
    // Print
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      if (windowApp) windowApp.setAttribute('style', originalWindowStyle);
      if (windowContent) windowContent.setAttribute('style', originalContentStyle);
      sheet.setAttribute('style', originalSheetStyle);
    }, 100);
  }

  async _onToggleEditMode(event) {
    event.preventDefault();
    const isEdit = !this.actor.getFlag('heroes-unbound-d10', 'editMode');
    await this.actor.setFlag('heroes-unbound-d10', 'editMode', isEdit);
    const form = this.element.find('.heroes-unbound-d10')[0];
    if (form) form.classList.toggle('edit-mode', isEdit);
    const toggle = this.element.find('.pdf-edit-toggle')[0];
    if (toggle) {
      toggle.classList.toggle('active', isEdit);
      const icon = toggle.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-lock', !isEdit);
        icon.classList.toggle('fa-lock-open', isEdit);
      }
    }
  }

  async _onRollAttack(event, startingPool = null, kbItemId = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Critical Strike (reduce attack pool; if you hit, roll 2&times; sacrificed dice as bonus successes &mdash; these can trigger Knockback)</li>
                <li>Full Attack (declare with your Dynamic Action; +1D attacks, &minus;1D defenses until the start of your next Panel)</li>
                <li>Grappling (Basic: hold; each extra Success Level: 1 consequence)</li>
                <li>Precision Strike (declare a Resistance; treat Success Level as one lower for consequences &mdash; Basic inflicts none, Ultimate four, beating the defense by 5+ five; all consequences hit that Resistance)</li>
                <li>Tactical Strike (no consequences; Basic: &minus;1D until the end of the target's next Panel; each extra Success Level: &minus;2D once, or +1 Panel)</li>
              </ul>
              <details style="margin-top: 8px;">
                <summary style="cursor: pointer; font-weight: bold;">Common Modifiers</summary>
                <ul style="margin: 6px 0 0 0; padding-left: 18px;">
                  <li>Move &amp; Attack: &minus;1D (voluntary movement only)</li>
                  <li>Aim (spend the Page aiming, no move or action): +1D to next attack</li>
                  <li>Prone target: +1D melee, &minus;1D ranged</li>
                  <li>Surprise: +1D if unaware in combat; +2D if unaware and out of combat</li>
                  <li>Concealment: &minus;1D partial, &minus;2D mostly</li>
                  <li>Range: &minus;1D long, &minus;2D extreme</li>
                </ul>
              </details>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double, kbItemId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeAttackRoll(pool, modifier, double, kbItemId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → <strong>${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</strong></p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

    // rollForMessage is whichever roll was actually kept (the better of a
    // Double Roll, or the fractional die), so Knockback reads the dice the
    // attack is resolved with.
    const kbItem = kbItemId ? this.actor.items.get(kbItemId) : null;
    flavor += huKnockbackBlock(kbItem, result, rollForMessage);

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }

  async _onRollAction(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>TN:</label>
              <input type="number" name="tn" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <div class="form-group" style="display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; margin: 0 0 10px 0;">
                <label style="white-space: nowrap;">Common Action:</label>
                <select name="preset" data-actor-type="${this.actor.type}" style="width: 100%;">${huActionPresetOptions(this.actor.type)}</select>
              </div>
              <div class="hu-preset-hint">${huActionPresetHintList(this.actor.type)}</div>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Action Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const tn = parseInt(html.find('[name="tn"]').val()) || 0;
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            const presetId = html.find('[name="preset"]').val();
            await this._executeActionRoll(pool, tn, modifier, double, presetId);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="preset"]').on('change', function() {
          const form = $(this).closest('form');
          const preset = huActionPreset($(this).val());
          if (preset) {
            form.find('[name="pool"]').val(preset.pool);
            form.find('[name="tn"]').val(preset.tn);
            form.find('.hu-preset-hint').html(huActionPresetHintOne(preset));
          } else {
            form.find('.hu-preset-hint').html(huActionPresetHintList($(this).data('actor-type')));
          }
        });
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeActionRoll(pool, tn, modifier, double, presetId = null) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    let successLevel = '';
    let successLevelNum = 0;
    let success = true;

    if (tn > 0) {
      const margin = result - tn;
      success = result >= tn;
      
      if (success) {
        if (margin >= 4) { successLevel = 'Ultimate'; successLevelNum = 5; }
        else if (margin >= 3) { successLevel = 'Legendary'; successLevelNum = 4; }
        else if (margin >= 2) { successLevel = 'Superior'; successLevelNum = 3; }
        else if (margin >= 1) { successLevel = 'Major'; successLevelNum = 2; }
        else { successLevel = 'Basic'; successLevelNum = 1; }
      }
      
      flavor += `<p>Count: <strong>${result}</strong> vs TN: <strong>${tn}</strong> (Margin: ${margin >= 0 ? '+' : ''}${margin})</p>`;
      if (success) {
        flavor += `<p><strong class="hu-success">✓ Success Level: ${successLevelNum} (${successLevel})</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ FAILURE</strong></p>`;
      }
    } else {
      flavor += `<p><strong class="hu-callout">Count: ${result}</strong></p>`;
    }

    // Action-specific read-back, supplied by the preset table
    const huPreset = huActionPreset(presetId);
    if (huPreset && typeof huPreset.summarize === 'function') {
      const extra = huPreset.summarize({
        total: result, tn, success,
        levelNum: successLevelNum, level: successLevel,
        margin: tn > 0 ? result - tn : 0
      });
      if (extra) {
        flavor += `<hr style="margin: 6px 0;"><p style="margin: 0 0 4px 0;"><em>${huPreset.label}</em></p>` + extra;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  async _onRollDefense(event, startingPool = null) {
    if (event) event.preventDefault();
    
    const defaultPool = startingPool || '0D';
    
    const content = `
      <form>
        <div style="display: flex; gap: 15px;">
          <div style="width: 140px; flex-shrink: 0;">
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Dice Pool:</label>
              <input type="text" name="pool" value="${defaultPool}" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Attack Count:</label>
              <input type="number" name="attack" value="0" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 10px;">
              <label>Modifier:</label>
              <input type="text" name="modifier" value="0D" placeholder="+/-" style="width: 45px !important; max-width: 45px; min-width: 45px; box-sizing: border-box;" />
            </div>
            <div class="form-group" style="margin-bottom: 10px;">
              <label><input type="checkbox" name="double" /> Double Roll</label>
            </div>
          </div>
          <div style="flex: 1; border-left: 1px solid #ccc; padding: 4px 12px 12px 12px; background: rgba(0,0,0,0.02);">
            <div style="font-size: 0.85em; line-height: 1.8;">
              <p style="margin: 0 0 8px 0;"><strong>Consider:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Defend Other (delayed action; roll your defense for an ally)</li>
                <li>Interpose (delayed action; must have movement left to reach them &mdash; deduct it; you become the target)</li>
                <li>Full Defense (+1D to all defenses until the start of your next Panel; uses your Dynamic Action)</li>
                <li>Cannot defend with the same Attribute twice in a Page</li>
                <li>Physical/Mental Defense may repeat in a Page at a cumulative &minus;1D (resets next Page)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new HUDialog({
      title: 'Defense Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const attackCount = parseInt(html.find('[name="attack"]').val()) || 0;
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeDefenseRoll(pool, attackCount, modifier, double);
          }
        },
        cancel: {
          label: 'Cancel'
        }
      },
      render: (html) => {
        html.find('[name="pool"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
        html.find('[name="modifier"]').on('blur', function() {
          let val = $(this).val().toString().trim().toUpperCase();
          if (!val) { $(this).val('0D'); return; }
          const match = val.match(/^(-?\d+)[dD]?$/);
          if (match) {
            $(this).val(match[1] + 'D');
          }
        });
      },
      default: 'roll'
    }).render(true);
  }

  async _executeDefenseRoll(pool, attackCount, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-defense"><h3>Defense Roll</h3>`;
    let rollForMessage;
    
    if (baseDice <= 0) {
      // A 0D Attribute can't be rolled: its Success Total is always 0.
      // (The single fractional die is only for a higher-rated pool that a
      // Modifier drops to 0D or below.)
      rollForMessage = await new Roll('0').evaluate();
      result = 0;
      flavor += `<p>Pool: 0D &mdash; a 0D Attribute can't be rolled. Success Total: 0.</p>`;
    } else if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (${huDieSize()}s count as 1 success)</em></p>`;
      
      if (double) {
        const frac2 = await this._rollFractionalDie();
        if (frac2.result > frac1.result) rollForMessage = frac2.roll;
        result = Math.max(frac1.result, frac2.result);
        flavor += `<p>Roll 1: [${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p>Roll 2: [${frac2.raw}] → ${frac2.result} success${frac2.result !== 1 ? 'es' : ''}</p>`;
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      } else {
        flavor += `<p>[${frac1.raw}] → ${frac1.result} success${frac1.result !== 1 ? 'es' : ''}</p>`;
      }
    } else {
      const roll = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d${huDieSize()}`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p>Defense Count: <strong>${result}</strong> vs Attack Count: <strong>${attackCount}</strong></p>`;

    let consequences = 0;
    if (result > attackCount) {
      flavor += `<p><strong class="hu-success">✓ DEFENDED — No consequences</strong></p>`;
    } else {
      consequences = (attackCount - result) + 1;
      if (consequences >= 6) {
        // Beat the defense by 5 or more: knockout instead of consequences.
        flavor += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — all Resistances reduced to 0D; target incapacitated</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ HIT — ${consequences} Consequence${consequences > 1 ? 's' : ''}</strong></p>`;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
  }


  _onEditImage(event) {
    const fp = new (huFilePicker())({
      type: "image",
      current: this.actor.img,
      callback: path => {
        this.actor.update({img: path});
      }
    });
    fp.browse();
  }

  async _onEditLifting(event) {
    event.preventDefault();
    const current = this.actor.system.lifting || '';
    new HUDialog({
      title: 'Edit Lifting Capacity',
      content: `<form><div class="form-group"><label>Lifting Capacity</label><input type="text" name="lifting" value="${current}" placeholder="e.g. 200kg" autofocus></div></form>`,
      buttons: {
        save: { icon: '<i class="fas fa-check"></i>', label: 'Save', callback: html => { this.actor.update({'system.lifting': html.find('[name="lifting"]').val()}); }},
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' }
      },
      default: 'save'
    }).render(true);
  }

  async _onEditMovement(event) {
    event.preventDefault();
    const current = this.actor.system.movement || '';
    new HUDialog({
      title: 'Edit Running',
      content: `<form><div class="form-group"><label>Running</label><input type="text" name="movement" value="${current}" placeholder="e.g. 120kmph" autofocus></div></form>`,
      buttons: {
        save: { icon: '<i class="fas fa-check"></i>', label: 'Save', callback: html => { this.actor.update({'system.movement': html.find('[name="movement"]').val()}); }},
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' }
      },
      default: 'save'
    }).render(true);
  }

  async _onCreateItem(event) {
    event.preventDefault();
    const type = event.currentTarget.dataset.type;
    // Use "Distinction" instead of "Specialization" for vehicle sheets
    const displayName = type === 'specialization' ? 'Distinction' : type.charAt(0).toUpperCase() + type.slice(1);
    const itemData = {
      name: `New ${displayName}`,
      type: type,
      system: {}
    };
    await this.actor.createEmbeddedDocuments('Item', [itemData]);
  }

  async _onEditItem(event) {
    event.preventDefault();
    const itemId = event.currentTarget.closest('[data-item-id]').dataset.itemId;
    const item = this.actor.items.get(itemId);
    if (item) item.sheet.render(true);
  }

  async _onDeleteItem(event) {
    event.preventDefault();
    const itemId = event.currentTarget.closest('[data-item-id]').dataset.itemId;
    await this.actor.deleteEmbeddedDocuments('Item', [itemId]);
  }

  async _onToggleUse(event) {
    const checkbox = event.currentTarget;
    const itemId = checkbox.dataset.itemId;
    const index = parseInt(checkbox.dataset.index);
    const item = this.actor.items.get(itemId);
    
    if (item) {
      const uses = [...item.system.uses];
      uses[index] = checkbox.checked;
      await item.update({'system.uses': uses});
    }
  }

  _canDragStart(selector) {
    return this.isEditable;
  }

  _canDragDrop(selector) {
    return this.isEditable;
  }

  async _onDrop(event) {
    const data = HUTextEditor.getDragEventData(event);
    if (data.type === "Item") {
      return this._onDropItem(event, data);
    }
  }

  async _onDropItem(event, data) {
    if (!this.actor.isOwner) return false;
    const item = await Item.implementation.fromDropData(data);
    
    // Check if this item already belongs to this actor (reordering)
    const ownedItem = this.actor.items.get(item.id);
    
    if (ownedItem) {
      // Reordering existing item
      const dropTarget = event.target.closest('[data-item-id]');
      const targetId = dropTarget?.dataset?.itemId;
      
      if (targetId && targetId !== item.id) {
        const targetItem = this.actor.items.get(targetId);
        if (targetItem && ownedItem.type === targetItem.type) {
          const siblings = this.actor.items.filter(i => i.type === ownedItem.type);
          const sortUpdates = huIntegerSort(ownedItem, {
            target: targetItem,
            siblings: siblings,
            sortKey: 'sort'
          });
          const updateData = sortUpdates.map(u => ({_id: u.target.id, sort: u.update.sort}));
          return this.actor.updateEmbeddedDocuments("Item", updateData);
        }
      }
      return; // Same position, do nothing
    }
    
    // New item from outside - create it
    return this._onDropItemCreate(item);
  }

  async _onDropItemCreate(itemData) {
    itemData = itemData instanceof Array ? itemData : [itemData];
    return this.actor.createEmbeddedDocuments("Item", itemData);
  }

  async _updateObject(event, formData) {
    // Handle Creation Pool separately - strip D and store as number
    if (formData['system.creationPool.total'] !== undefined) {
      const poolValue = formData['system.creationPool.total'];
      const normalized = this._normalizeDiceString(poolValue);
      formData['system.creationPool.total'] = parseInt(normalized.replace(/D/gi, '')) || 0;
    }

    // Normalize dice strings
    const diceFields = [
      'system.size.dice',
      'system.defenses.physicalDefense.value',
      'system.defenses.security.value',
      'system.aptitudes.might.value',
      'system.aptitudes.dexterity.value',
      'system.aptitudes.intellect.value',
      'system.aptitudes.presence.value',
      'system.resistances.fortitude.max',
      'system.resistances.fortitude.current',
      'system.resistances.reaction.max',
      'system.resistances.reaction.current',
      'system.resistances.mind.max',
      'system.resistances.mind.current',
      'system.resistances.composure.max',
      'system.resistances.composure.current'
    ];

    for (let field of diceFields) {
      if (formData[field] !== undefined) {
        formData[field] = this._normalizeDiceString(formData[field]);
      }
    }

    applyMaxDeltaToCurrent(this.actor, formData,
      ['fortitude','reaction','mind','composure'], this._parseDiceString.bind(this));

    return super._updateObject(event, formData);
  }

  _normalizeDiceString(value) {
    if (!value) return '';
    
    let str = value.toString().trim().toUpperCase();
    str = str.replace(/D/g, '');
    
    if (/^\d+$/.test(str)) {
      return str + 'D';
    }
    
    return value;
  }
}

/* ------------------------------------ */
/* Item Sheets                           */
/* ------------------------------------ */

class SituationSheet extends HUItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'item', 'situation'],
      template: 'systems/heroes-unbound-d10/templates/sheets/item/situation-sheet.hbs',
      width: 520,
      height: 480
    });
  }

  getData() {
    const context = super.getData();
    context.system = this.item.system;
    return context;
  }

  async _updateObject(event, formData) {
    // Normalize dice value
    if (formData['system.value'] !== undefined) {
      let val = formData['system.value'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.value'] = val + 'D';
      }
    }
    
    // Trim whitespace from each line of description
    if (formData['system.description'] !== undefined) {
      formData['system.description'] = formData['system.description']
        .split('\n')
        .map(line => line.trim())
        .join('\n');
    }
    
    return super._updateObject(event, formData);
  }

  activateListeners(html) {
    super.activateListeners(html);
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }
}

class SpecializationSheet extends HUItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'item', 'specialization'],
      template: 'systems/heroes-unbound-d10/templates/sheets/item/specialization-sheet.hbs',
      width: 520,
      height: 480
    });
  }

  getData() {
    const context = super.getData();
    context.system = this.item.system;
    
    // Ensure uses array matches rating
    const rating = this._parseDiceString(context.system.rating);
    if (!context.system.uses || context.system.uses.length !== rating) {
      context.system.uses = new Array(rating).fill(false);
    }
    
    return context;
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  async _updateObject(event, formData) {
    // Normalize dice value
    if (formData['system.rating'] !== undefined) {
      let val = formData['system.rating'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.rating'] = val + 'D';
      }
    }
    
    // Trim whitespace from each line of description
    if (formData['system.description'] !== undefined) {
      formData['system.description'] = formData['system.description']
        .split('\n')
        .map(line => line.trim())
        .join('\n');
    }
    
    // Update uses array based on rating before saving
    const rating = this._parseDiceString(formData['system.rating']);
    if (!this.item.system.uses || this.item.system.uses.length !== rating) {
      formData['system.uses'] = new Array(rating).fill(false);
    }
    
    return super._updateObject(event, formData);
  }

  activateListeners(html) {
    super.activateListeners(html);
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }
}

class PowerSheet extends HUItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'item', 'power'],
      template: 'systems/heroes-unbound-d10/templates/sheets/item/power-sheet.hbs',
      width: 520,
      height: 520
    });
  }

  getData() {
    const context = super.getData();
    context.system = this.item.system;
    
    // Ensure usageCount has a default value
    if (context.system.usageCount === undefined) {
      context.system.usageCount = 0;
    }
    
    // Ensure uses array matches usageCount if hasUses is true
    if (context.system.hasUses) {
      const count = parseInt(context.system.usageCount) || 0;
      if (!context.system.uses || context.system.uses.length !== count) {
        context.system.uses = new Array(count).fill(false);
      }
    }
    
    return context;
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  async _updateObject(event, formData) {
    // Normalize dice values
    if (formData['system.rating'] !== undefined) {
      let val = formData['system.rating'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.rating'] = val + 'D';
      }
    }
    if (formData['system.allocation'] !== undefined) {
      let val = formData['system.allocation'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.allocation'] = val + 'D';
      }
    }
    
    // Trim whitespace from each line of description
    if (formData['system.description'] !== undefined) {
      formData['system.description'] = formData['system.description']
        .split('\n')
        .map(line => line.trim())
        .join('\n');
    }
    
    // Update uses array based on usageCount before saving
    if (formData['system.hasUses']) {
      const count = parseInt(formData['system.usageCount']) || 0;
      if (!this.item.system.uses || this.item.system.uses.length !== count) {
        formData['system.uses'] = new Array(count).fill(false);
      }
    } else {
      formData['system.uses'] = [];
    }
    
    return super._updateObject(event, formData);
  }

  activateListeners(html) {
    super.activateListeners(html);
  }
}

/* ------------------------------------ */
/* Quality Sheet                         */
/* ------------------------------------ */

class QualitySheet extends HUItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'item', 'qual'],
      template: 'systems/heroes-unbound-d10/templates/sheets/item/qual-sheet.hbs',
      width: 520,
      height: 450,
      title: "Edit Quality"
    });
  }

  getData() {
    const context = super.getData();
    context.system = this.item.system;
    
    // Qualities are descriptive: no rating of their own. The usage checkbox
    // count comes from the owning Solo/Group's Max Rating, sized at sheet
    // render time in CrowdSheet.getData().
    return context;
  }

  _parseDiceString(str) {
    if (!str) return 0;
    const match = str.toString().match(/(\d+)[dD]?/);
    return match ? parseInt(match[1]) : 0;
  }


  _parseModifierString(str) {
    if (!str) return 0;
    const strVal = str.toString().trim();
    const match = strVal.match(/^(-?\d+)[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
  }

  async _rollFractionalDie() {
    // Fractional: 1=0, anything else=1 (max face capped at 1)
    const roll = await new Roll(`1d${huDieSize()}`).evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === huDieSize()) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  async _updateObject(event, formData) {
    // Normalize dice values
    if (formData['system.rating'] !== undefined) {
      let val = formData['system.rating'].toString().trim().toUpperCase().replace(/D/g, '');
      if (/^\d+$/.test(val)) {
        formData['system.rating'] = val + 'D';
      }
    }
    
    // Trim whitespace from each line of description
    if (formData['system.description'] !== undefined) {
      formData['system.description'] = formData['system.description']
        .split('\n')
        .map(line => line.trim())
        .join('\n');
    }
    
    // Update uses array based on rating before saving
    if (formData['system.hasUses']) {
      const rating = this._parseDiceString(formData['system.rating']);
      if (!this.item.system.uses || this.item.system.uses.length !== rating) {
        formData['system.uses'] = new Array(rating).fill(false);
      }
    } else {
      formData['system.uses'] = [];
    }
    
    return super._updateObject(event, formData);
  }

  activateListeners(html) {
    super.activateListeners(html);
  }
}

/* ------------------------------------ */
/* Quality Sheet                         */
/* ------------------------------------ */

/* ------------------------------------ */
/* Color Theme System                    */
/* ------------------------------------ */

/**
 * Apply color theme to the document
 * @param {string} themeName - The name of the theme to apply
 */
/** Every selectable theme. Single source of truth — the setting's choices, the
 *  body class applied at world level, and each sheet's per-render class all
 *  read from here, so adding a theme means editing this list and the CSS. */
const HU_THEMES = ['comic', 'neo-golden', 'neo-silver', 'modern', 'prestige', 'chromium', 'widescreen', 'painted', 'noir', 'custom'];

/** Retired theme ids, mapped to their nearest survivor. A stored value is
 *  resolved through this on every read and rewritten once at ready, so a world
 *  that was on Four-Color or Saturday Morning lands somewhere sensible instead
 *  of failing the validThemes check and silently falling back. */
const HU_LEGACY_THEMES = {
  'white-yellow-blue': 'comic',
  'saturday': 'comic',
  // Midnight was built from a requirement rather than a concept and is retired.
  // Noir is the dark sheet, and unlike Midnight it has an idea behind it.
  'dark-modern': 'noir'
};

/**
 * The theme a given sheet should render in.
 *
 * An actor may carry its own theme as a flag, so the villain can be Noir while
 * the party is Bronze Age. A client-scoped override lets any individual ignore
 * every per-actor choice and use their own — the GM sees every sheet in a
 * session, and ten different looks in one evening is a real cost for one person.
 */
/**
 * Paint a sheet with its own theme.
 *
 * The theme classes live on the sheet element, not on <body> — that's what lets
 * two sheets show different themes at once. Every sheet class has to call this
 * from _render; the actor sheets previously had no such call and leaned on the
 * body class, which is why nothing applied once the stylesheet moved.
 */
function huApplySheetTheme(app) {
  const el = app?.element;
  if (!el || !el.length) return;
  const themeName = huSheetTheme(app.actor ?? app.document ?? app.item);
  HU_THEMES.forEach(t => el.removeClass(`theme-${t}`));
  if (HU_THEMES.includes(themeName)) el.addClass(`theme-${themeName}`);
  el.toggleClass('hu-chassis', HU_CHASSIS_THEMES.includes(themeName));
}

function huSheetTheme(doc) {
  const own = game.settings.get('heroes-unbound-d10', 'colorTheme');
  try {
    if (game.settings.get('heroes-unbound-d10', 'forceOwnTheme')) return huResolveTheme(own);
  } catch (e) { /* setting not registered yet */ }
  const actor = doc?.documentName === 'Actor' ? doc : doc?.parent;
  const flagged = actor?.getFlag?.('heroes-unbound-d10', 'sheetTheme');
  return huResolveTheme(flagged || own);
}

function huResolveTheme(name) {
  const resolved = HU_LEGACY_THEMES[name] || name;
  return HU_THEMES.includes(resolved) ? resolved : 'comic';
}

/** Themes built on the shared chassis — halftone ground, ink panels, hard
 *  shadows, skewed captions. They carry `hu-chassis` in addition to their own
 *  theme class, so the structure is written once and each theme supplies only
 *  a palette. Add a theme's id here and it inherits the whole chassis. */
const HU_CHASSIS_THEMES = ['comic', 'neo-golden', 'neo-silver', 'modern', 'prestige', 'chromium', 'widescreen', 'painted', 'noir', 'custom'];

/* ------------------------------------ */
/* Custom palette                       */
/* ------------------------------------ */

/**
 * The fields a custom theme exposes, in the order the settings form shows them.
 * `key` is both the settings key and the CSS variable suffix: key 'ink' is
 * written to <body> as --huc-ink, which body.theme-custom maps to --hu-ink.
 * Adding a field here adds it to the form; it only needs a matching line in
 * the body.theme-custom block in the stylesheet.
 */
const HU_CUSTOM_FIELDS = [
  { group: 'Stock and screen', key: 'paper',        label: 'Stock',            hint: 'The page the panels sit on.' },
  { group: 'Stock and screen', key: 'dot',          label: 'Screen',           hint: 'Halftone dot colour. A low-opacity tint reads best.' },
  { group: 'Stock and screen', key: 'dot-r',        label: 'Dot size',         range: [0.6, 3, 0.05], unit: 'px' },
  { group: 'Stock and screen', key: 'dot-gap',      label: 'Dot pitch',        range: [4, 14, 0.5],   unit: 'px' },

  { group: 'Panels',           key: 'panel',        label: 'Panel fill' },
  { group: 'Panels',           key: 'field',        label: 'Input fill' },
  { group: 'Panels',           key: 'ink',          label: 'Ink',              hint: 'Borders, hard shadows, underlines and the roll icons all derive from this.' },
  { group: 'Panels',           key: 'text',         label: 'Body text' },

  { group: 'Captions',         key: 'banner',       label: 'Banner' },
  { group: 'Captions',         key: 'banner-dark',  label: 'Banner (pressed)', hint: 'Hover and active states on the roller buttons.' },
  { group: 'Captions',         key: 'banner-text',  label: 'Banner lettering' },
  { group: 'Captions',         key: 'name',         label: 'Hero name' },

  { group: 'Item cards',       key: 'item-fill',    label: 'Distinction fill' },
  { group: 'Item cards',       key: 'item-border',  label: 'Distinction border' },
  { group: 'Item cards',       key: 'power-fill',      label: 'Power fill' },
  { group: 'Item cards',       key: 'power-border',    label: 'Power border' },
  { group: 'Item cards',       key: 'situation-fill',  label: 'Situation fill',   hint: 'Yellow by default, because Situations are mechanically a different kind of thing from Powers. Worth keeping that contrast whatever else changes.' },
  { group: 'Item cards',       key: 'situation-border',label: 'Situation border' },

  { group: 'Depth',            key: 'shadow',          label: 'Drop shadow',      hint: 'Reads against the STOCK, not the panel. On a dark palette this wants to stay near-black while the ink goes light.' },
  { group: 'Depth',            key: 'stroke',          label: 'Caption outline',  hint: 'The ink line around banner lettering.' }
];

/**
 * Seed values for "start from a preset".
 *
 * NOTE: these mirror the palette blocks in heroes-unbound-d10.css. They are used
 * only to prefill the form — the live themes still read from the stylesheet, so
 * a mismatch here costs a slightly-off starting point and nothing more.
 */
const HU_PRESET_PALETTES = {
  'comic': {
    label: 'Bronze Age',
    paper: '#fdf4e0', dot: '#0b63b0', 'dot-r': '1.4', 'dot-gap': '7',
    panel: '#fffdf6', field: '#ffffff', ink: '#12121a', text: '#12121a',
    banner: '#0b63b0', 'banner-dark': '#084a85', 'banner-text': '#fffdf6', name: '#d81f26',
    'item-fill': '#f0f9ff', 'item-border': '#bae6fd', 'power-fill': '#dbeafe', 'power-border': '#93c5fd',
    'situation-fill': '#FFF3CF', 'situation-border': '#E9C65B', shadow: '#12121a', stroke: '#12121a'
  },
  'neo-golden': {
    label: 'Golden Age',
    paper: '#f2e5c6', dot: '#965228', 'dot-r': '1.9', 'dot-gap': '9',
    panel: '#fdf7e7', field: '#fffdf4', ink: '#1d1509', text: '#1d1509',
    banner: '#b03a2b', 'banner-dark': '#872a1e', 'banner-text': '#fdf7e7', name: '#1d3f7a',
    'item-fill': '#fbf0da', 'item-border': '#ddbe86', 'power-fill': '#f6e4c0', 'power-border': '#cda765',
    'situation-fill': '#fbf0cf', 'situation-border': '#d9b45e', shadow: '#1d1509', stroke: '#1d1509'
  },
  'neo-silver': {
    label: 'Silver Age',
    paper: '#f9fbfd', dot: '#00a2d8', 'dot-r': '1.15', 'dot-gap': '6',
    panel: '#ffffff', field: '#ffffff', ink: '#10141c', text: '#10141c',
    banner: '#0e86d4', 'banner-dark': '#0a6aa8', 'banner-text': '#ffffff', name: '#d6197f',
    'item-fill': '#edfaff', 'item-border': '#a2e1f5', 'power-fill': '#d5f1fc', 'power-border': '#6dcbe9',
    'situation-fill': '#fff6d6', 'situation-border': '#f3d57a', shadow: '#10141c', stroke: '#10141c'
  }
};

HU_PRESET_PALETTES['modern'] = {
  label: 'Modern Age',
  paper: '#f3f5f9', dot: '#4f46e5', 'dot-r': '1.4', 'dot-gap': '7',
  panel: '#ffffff', field: '#ffffff', ink: '#0f172a', text: '#0f172a',
  banner: '#4f46e5', 'banner-dark': '#4338ca', 'banner-text': '#ffffff', name: '#e11d48',
  'item-fill': '#eef2ff', 'item-border': '#c7d2fe',
  'power-fill': '#e0e7ff', 'power-border': '#a5b4fc',
  'situation-fill': '#FFF3CF', 'situation-border': '#E9C65B',
  shadow: '#0f172a', stroke: '#0f172a'
};

HU_PRESET_PALETTES['prestige'] = {
  label: 'Prestige',
  paper: '#e7e6e2', dot: '#1e202c', 'dot-r': '0.8', 'dot-gap': '4',
  panel: '#fcfcfa', field: '#ffffff', ink: '#0b0b0d', text: '#0b0b0d',
  banner: '#2b3a55', 'banner-dark': '#1d2839', 'banner-text': '#fcfcfa', name: '#9b2226',
  'item-fill': '#eceef2', 'item-border': '#b6bdc9',
  'power-fill': '#e2e6ed', 'power-border': '#9ba6b6',
  'situation-fill': '#f1e6c8', 'situation-border': '#c3a961',
  shadow: '#0b0b0d', stroke: '#0b0b0d'
};

HU_PRESET_PALETTES['widescreen'] = {
  label: 'Widescreen',
  paper: '#e4e6e8', dot: '#232a31', 'dot-r': '1.4', 'dot-gap': '7',
  panel: '#f7f8f9', field: '#ffffff', ink: '#232a31', text: '#232a31',
  banner: '#40617f', 'banner-dark': '#2e4a63', 'banner-text': '#f7f8f9', name: '#966218',
  'item-fill': '#e8ecef', 'item-border': '#aab6c0',
  'power-fill': '#dfe5ea', 'power-border': '#94a4b1',
  'situation-fill': '#f0e3c9', 'situation-border': '#c2a264',
  shadow: '#232a31', stroke: '#232a31'
};

HU_PRESET_PALETTES['painted'] = {
  label: 'Painted',
  paper: '#ded5c4', dot: '#5a4c38', 'dot-r': '1.4', 'dot-gap': '9',
  panel: '#f1eadd', field: '#fbf7ef', ink: '#6b5c45', text: '#3b3226',
  banner: '#6d2f2a', 'banner-dark': '#522119', 'banner-text': '#f1eadd', name: '#46596b',
  'item-fill': '#e9dfc9', 'item-border': '#bfa87e',
  'power-fill': '#ddd3bd', 'power-border': '#a89372',
  'situation-fill': '#ded0a8', 'situation-border': '#a68f52',
  shadow: '#3b3226', stroke: '#3b3226'
};

HU_PRESET_PALETTES['noir'] = {
  label: 'Noir',
  paper: '#0e0f11', dot: '#000000', 'dot-r': '1.4', 'dot-gap': '7',
  panel: '#e9e7e1', field: '#f8f7f3', ink: '#14161a', text: '#14161a',
  banner: '#2f3540', 'banner-dark': '#1d2129', 'banner-text': '#ece9e2', name: '#a32b28',
  'item-fill': '#dedad2', 'item-border': '#b0a99c',
  'power-fill': '#d3cfc5', 'power-border': '#a09889',
  'situation-fill': '#e6dcb4', 'situation-border': '#b8a463',
  shadow: '#000000', stroke: '#14161a'
};

function huDefaultPalette() {
  const { label, ...rest } = HU_PRESET_PALETTES['comic'];
  return foundry.utils.deepClone(rest);
}

/** Write the stored custom palette onto <body> as --huc-* variables. */
function huApplyCustomPalette() {
  let p;
  try { p = game.settings.get('heroes-unbound-d10', 'customPalette'); }
  catch (e) { p = null; }
  if (!p) p = huDefaultPalette();

  for (const field of HU_CUSTOM_FIELDS) {
    const raw = p[field.key];
    if (raw === undefined || raw === null || raw === '') continue;
    // The screen is a tint, not a solid — a flat dot colour reads as polka dots.
    const value = field.key === 'dot' ? huHexToRgba(raw, 0.17)
                : field.range ? `${raw}px`
                : raw;
    document.body.style.setProperty(`--huc-${field.key}`, value);
  }

  // --- derived stripe --------------------------------------------------
  // The Lifting/Running zebra tint comes off the paper, which quietly assumes
  // the stock is LIGHTER than the panels sitting on it. Every built-in theme
  // but Noir works that way. A custom palette can invert it — start from Noir,
  // or just pick a dark stock — and the stripe lands dark under dark text.
  // Test the symptom, not a proxy for it. "Paper darker than panel" is true of
  // ALL eight built-in themes — a stock a shade under the panels is the normal
  // relationship, and the whole reason the stripe reads at all. What makes Noir
  // different is that its stock is dark in absolute terms, so the text stops
  // being legible on it. So the guard is a contrast check against the text:
  // the seven light themes land between 8.6:1 and 17.8:1, Noir at 1.06:1.
  // WCAG AA (4.5:1) sits in open space between them.
  document.body.style.removeProperty('--huc-stripe');
  const lumPaper = huRelLum(p.paper);
  const lumText = huRelLum(p.text || p.ink);
  const contrast = (lumPaper === null || lumText === null) ? null
    : (Math.max(lumPaper, lumText) + 0.05) / (Math.min(lumPaper, lumText) + 0.05);
  if (contrast !== null && contrast < 4.5) {
    // Same relationship the built-in themes use: a few points off the panel,
    // pulled toward the palette's own ink so it stays in the palette's hue.
    document.body.style.setProperty('--huc-stripe', huMixHex(p.panel, p.ink || '#000000', 0.09));
  }
}

function huClearCustomPalette() {
  for (const field of HU_CUSTOM_FIELDS) {
    document.body.style.removeProperty(`--huc-${field.key}`);
  }
}


/** WCAG relative luminance of a #rrggbb string; null if it can't be parsed. */

/* ============================================================
   Knockback  (KB Revision, p.20 + Quick Reference)
   ------------------------------------------------------------
   Basic Knockback: a KINETIC POWER attack that inflicts at least one
   consequence, with any die in the attack roll showing the die's maximum
   face, throws the target back a number of hexes equal to the attack's
   SUCCESS TOTAL (2m per hex) -- the full total, not the margin over the
   defence. No max-face die, no Knockback: the target holds their ground.

   Aptitude attacks never generate it, and neither do nonkinetic Powers, so
   this is driven by a per-Power flag the player sets when building the Power
   rather than inferred from the Mechanical Element. The rules put the kinetic
   call on the Fictional Element, with the GM having final say -- which is a
   judgement no code can make.

   Enhanced Knockback: each die in the Advantage DOUBLES the distance
   (1D x2, 2D x4, 3D x8).

   Whether a consequence actually lands depends on the DEFENDER's roll, which
   happens in a separate message by another player. So the card states the
   distance conditionally and leaves the resolution at the table, the same way
   the attack card reports a count rather than a hit.
   ============================================================ */

/** How many dice in this roll show the die's maximum face. */
function huMaxFaceCount(roll) {
  const results = roll?.terms?.[0]?.results;
  if (!Array.isArray(results)) return 0;
  const face = huDieSize();
  return results.filter(r => r.result === face).length;
}

/** Knockback paragraph for an attack chat card, or '' when none applies. */
function huKnockbackBlock(item, successTotal, roll) {
  if (item?.type !== 'power' || !item.system?.knockback) return '';
  if (!huMaxFaceCount(roll)) return '';
  if (!(successTotal > 0)) return '';

  const ek = Math.max(0, parseInt(item.system.knockbackEnhanced) || 0);
  const mult = Math.pow(2, ek);
  const hexes = successTotal * mult;
  const ekNote = ek
    ? ` <em>(Enhanced Knockback ${ek}D &mdash; &times;${mult})</em>`
    : '';

  return `<p class="hu-kb"><strong>Knockback:</strong> if this attack inflicts at least one ` +
    `consequence, the target is thrown <strong>${hexes} hex${hexes !== 1 ? 'es' : ''}</strong> ` +
    `(${hexes * 2}m).${ekNote}<br>` +
    `<span class="hu-kb-note">The target may spend a Dynamic or Movement Action on a TN 1 check ` +
    `to reduce this by 1 hex (2m) per Success Level, if they were aware of the attack. ` +
    `Fully negating it prevents a fall. No extra damage unless they strike a Hazard.</span></p>`;
}

function huRelLum(hex) {
  const h = (hex || '').replace('#', '');
  if (h.length !== 6) return null;
  const chan = i => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(0) + 0.7152 * chan(2) + 0.0722 * chan(4);
}

/** Blend two #rrggbb colours; t is how much of `b` to mix into `a`. */
function huMixHex(a, b, t) {
  const pa = (a || '').replace('#', ''), pb = (b || '').replace('#', '');
  if (pa.length !== 6 || pb.length !== 6) return a;
  const part = i => {
    const va = parseInt(pa.slice(i, i + 2), 16);
    const vb = parseInt(pb.slice(i, i + 2), 16);
    return Math.round(va + (vb - va) * t).toString(16).padStart(2, '0');
  };
  return `#${part(0)}${part(2)}${part(4)}`;
}

function huHexToRgba(hex, alpha) {
  const h = (hex || '').replace('#', '');
  if (h.length !== 6) return hex;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** WCAG relative luminance, for the contrast readout in the settings form. */
function huLuminance(hex) {
  const h = (hex || '').replace('#', '');
  if (h.length !== 6) return 0;
  const c = [0, 2, 4].map(i => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function huContrast(a, b) {
  const l = [huLuminance(a), huLuminance(b)].sort((x, y) => y - x);
  return (l[0] + 0.05) / (l[1] + 0.05);
}

function applyColorTheme(rawThemeName) {
  const themeName = huResolveTheme(rawThemeName);
  const validThemes = HU_THEMES;
  
  if (!validThemes.includes(themeName)) {
    console.warn(`Heroes Unbound | Unknown theme: ${themeName}`);
    return;
  }

  // Remove all theme classes
  validThemes.forEach(theme => {
    document.body.classList.remove(`theme-${theme}`);
  });
  
  // Add the selected theme class
  document.body.classList.add(`theme-${themeName}`);

  // Chassis themes also carry the shared structural class
  document.body.classList.toggle('hu-chassis', HU_CHASSIS_THEMES.includes(themeName));

  // The custom theme's palette lives in settings rather than the stylesheet
  if (themeName === 'custom') huApplyCustomPalette();
  else huClearCustomPalette();
  
  // Sheets carry their own theme class now, so a global change has to repaint
  // them — the body class alone no longer styles anything.
  for (const app of Object.values(ui.windows ?? {})) {
    if (app?.actor || app?.item) huApplySheetTheme(app);
  }

  console.log(`Heroes Unbound | Applied theme: ${themeName}`);
}

/**
 * Apply theme when Foundry is ready
 */
/* An actor's theme flag changing should repaint its open sheet immediately. */
Hooks.on('updateActor', (actor, changes) => {
  if (foundry.utils.hasProperty(changes, 'flags.heroes-unbound-d10.sheetTheme') ||
      foundry.utils.hasProperty(changes, 'flags.heroes-unbound-d10.-=sheetTheme')) {
    actor.sheet?.render(false);
    for (const item of actor.items) item.sheet?.rendered && item.sheet.render(false);
  }
});

Hooks.once('ready', async function() {
  const stored = game.settings.get('heroes-unbound-d10', 'colorTheme');
  const themeName = huResolveTheme(stored);

  // Rewrite a retired id once, so the settings dropdown shows the theme the
  // user is actually looking at rather than an empty selection.
  if (themeName !== stored) {
    console.log(`Heroes Unbound | Migrating retired theme '${stored}' to '${themeName}'`);
    try { await game.settings.set('heroes-unbound-d10', 'colorTheme', themeName); }
    catch (e) { console.warn('Heroes Unbound | Could not persist theme migration', e); }
  }

  applyColorTheme(themeName);
});

/**
 * Apply theme to item sheets when they render
 */
Hooks.on('renderItemSheet', (app, html, data) => {
  // Only apply to Heroes Unbound item sheets
  if (!app.object?.type || !['situation', 'specialization', 'power', 'qual'].includes(app.object.type)) return;
  
  const themeName = game.settings.get('heroes-unbound-d10', 'colorTheme');
  const validThemes = ['white-yellow-blue', 'neo-golden', 'neo-silver', 'saturday', 'noir', 'dark-modern'];
  
  // Remove all theme classes
  validThemes.forEach(theme => {
    app.element[0].classList.remove(`theme-${theme}`);
  });
  
  // Add the current theme class
  if (validThemes.includes(themeName)) {
    app.element[0].classList.add(`theme-${themeName}`);
  }
  
  console.log(`Heroes Unbound | Applied ${themeName} theme to ${app.object.type} sheet`);
});
