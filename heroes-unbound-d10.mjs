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
/** True for any of the Comic Page sheet classes. */
function huIsComicSheet(sheet) {
  if (sheet?.options?.classes?.includes?.('hcp-sheet')) return true;
  return !!sheet?.element?.[0]?.classList?.contains?.('hcp-sheet');
}

function huAddThemeHeaderButton(sheet, buttons) {
  // Only the Comic Page sheets have themes to pick since 9.49.0.
  if (!sheet.actor?.isOwner || !huIsComicSheet(sheet)) return buttons;
  buttons.unshift({
    label: 'Theme',
    class: 'hu-sheet-theme',
    icon: 'fas fa-palette',
    // Decided at click time: Comic Page sheets get their own theme list.
    onclick: () => hcpPromptTheme(sheet.actor)
  });
  return buttons;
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

/**
 * "3D", or "2D (3D − 1D)" when the Dice ± field changed the pool. Dice ±
 * covers the cases where the rules still change a pool: Action Dice (+),
 * Split Action, a Group's extra targets, Critical Strike, repeated
 * Physical/Mental Defense, and drained Attributes (−).
 */
function huPoolText(baseDice, diceAdjust) {
  if (!diceAdjust) return `${baseDice}D`;
  const sign = diceAdjust > 0 ? '+' : '&minus;';
  return `${baseDice + diceAdjust}D (${baseDice}D ${sign} ${Math.abs(diceAdjust)}D)`;
}

/** Chat label for a net Benefit: 1 = Minor (+1), 2 = Major (+2). */
function huBenefitLabel(benefit) {
  return benefit >= 2 ? 'Major Benefit (+2)' : 'Minor Benefit (+1)';
}

/* ------------------------------------ */
/* Roll Options                         */
/* ------------------------------------ */

/**
 * Every choice offered by the roll dialog, one table per tab. The dialog
 * builds its dropdowns and descriptions from these tables and the roll engine
 * builds each chat card's outcome from them, so adding an option means adding
 * an entry here and nothing else.
 *
 * Common fields:
 *   id, label   — identity and dropdown text
 *   desc        — rules text shown when the option is selected
 *   sheets      — null for every sheet, or a list of actor types
 *
 * Action options also carry:
 *   pool        — dice to fill in when chosen: a string like '3D', 'source'
 *                 (keep the rating the dialog was opened with), or null
 *                 (leave the field alone)
 *   tn          — TN to fill in, or null to leave it alone
 *   outcome(c)  — HTML describing what happens, from the finished roll
 *
 * outcome(c) and the defense resolvers receive a context:
 *   c.total     final Success Total (after Benefits)
 *   c.tn        TN used (0 means none)
 *   c.success   c.total >= c.tn
 *   c.level     Success Level 1-5 (0 on failure or with no TN)
 *   c.margin    c.total - c.tn
 *   c.rating    the pool's base rating in dice (before Dice ±)
 *   c.source    name of the Attribute/Power/Situation rolled, if any
 *   c.solo      true on the Solo/Group sheet
 */

const HU_LEVEL_NAMES = ['', 'Basic', 'Major', 'Superior', 'Legendary', 'Ultimate'];

function huLevelFromMargin(margin) {
  if (margin < 0) return 0;
  return Math.min(5, margin + 1);
}

function huPlural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

function huOutcome(text) { return `<p><strong class="hu-callout">${text}</strong></p>`; }
function huNote(text) { return `<p class="hu-outcome-note">${text}</p>`; }

/** Weight a Might (or Super Might) rating can lift, from the p.35 tables. */
function huLiftWeight(rating, superMight) {
  const r = Math.max(1, rating);
  if (superMight) {
    const tons = 2 * Math.pow(2, r - 1);
    return `${tons.toLocaleString()} tons`;
  }
  const kg = 50 * Math.pow(2, r - 1);
  return kg < 1000 ? `${kg}kg` : `${(kg / 1000).toLocaleString()} tons`;
}

const HU_LUCK_EFFECTS = [
  null,
  ['An object, feature of the environment, or unexpected circumstance puts you in a better position.',
   'Double roll on your next action.'],
  ['You notice something useful, discover an opportunity, or see an opponent encounter an unexpected difficulty.',
   'Minor Benefit (+1) on your next action, or a Minor Benefit (+1) against an opponent\'s next action.'],
  ['You benefit from an improbable development that removes an obstacle, helps someone you want to protect, or puts something you need within reach.',
   'Major Benefit (+2) or a double roll on your next action, or an opponent loses their next Dynamic Action.'],
  ['You and your allies notice something useful, discover an opportunity, or see opponents encounter unexpected difficulties.',
   'You and all allies gain a Minor Benefit (+1) on your next actions, or a Minor Benefit (+1) against all opponents\' next actions.'],
  ['You and your allies benefit from an improbable development that removes an obstacle, helps someone you want to protect, or puts something you need within reach.',
   'You and all allies gain a Major Benefit (+2) or a double roll on your next actions, or key opponents lose their next Dynamic Action.']
];

const HU_UNLUCK_EFFECTS = [
  null,
  ['Difficult terrain, faulty equipment, or a distraction throws you off.',
   'Your opponent gains a double roll on their next action.'],
  ['Something you were counting on fails, an opportunity slips away, or an opponent gains an unexpected advantage.',
   'The opposition gains a Minor Benefit (+1) on your next action.'],
  ['You suffer an improbable development, often tied to an existing Situation, that creates an obstacle, endangers someone you want to protect, or puts something you need out of reach.',
   'The opposition gains a Major Benefit (+2) on your next action.'],
  ['Something you and your allies were counting on fails, an opportunity slips away, or your opponents gain an unexpected advantage.',
   'The opposition gains a Minor Benefit (+1) against you and all allies on your next actions.'],
  ['You and your allies suffer an improbable development, often tied to an existing Situation, that creates an obstacle, endangers someone you want to protect, or puts something you need out of reach.',
   'The opposition gains a Major Benefit (+2) against you and all allies on your next actions.']
];

function huFortuneOutcome(table, level) {
  const [fiction, mech] = table[level];
  return huOutcome(mech) + huNote(`<em>In the fiction:</em> ${fiction} The effects should make sense in the fiction.`);
}

const HU_ROLL_OPTIONS = {
  action: [
    {
      id: 'standard', label: 'Standard Action', pool: 'source', tn: null, sheets: null,
      desc: 'Roll the relevant Attribute or Power against the TN the GM sets: Routine 1, Moderate 2, Challenging 3, Hard 4, and so on. On a static check, Benefits against you raise the TN instead.',
      outcome: () => ''
    },
    {
      id: 'push', label: 'Push the Limits', pool: '1D', tn: 0, sheets: null,
      desc: 'Once per Page in combat, as part of another action (as often as you like outside combat). Declare the action you\'re pushing for, then roll 1D, 2D, or 3D. You gain Action Dice equal to your Success Total and suffer that many consequences after the boosted action resolves.',
      outcome: (c) => {
        if (c.total <= 0) return huOutcome('No Action Dice, and no consequences.');
        const superMight = /super might/i.test(c.source || '');
        const cons = superMight ? Math.max(0, c.total - 1) : c.total;
        return huOutcome(`Gain ${huPlural(c.total, 'Action Die', 'Action Dice')}.`) +
          huNote('Spend at least one on the action you pushed for, and save any others for later in the scene:') +
          `<ul class="hu-outcome-list">` +
          `<li><strong>Boost:</strong> add them to an Attribute's rating for one Page.</li>` +
          `<li><strong>Enhance:</strong> give an Aptitude or Power that many Advantages for one Page, if the fiction supports it.</li>` +
          `<li><strong>Power Stunt:</strong> 1 die repurposes a Power as a different Power of the same rating for one Page.</li>` +
          `</ul>` +
          huNote(`After the boosted action resolves, take <strong>${huPlural(cons, 'consequence', 'consequences')}</strong>, distributed among your Resistances as you choose, even if that incapacitates you.` +
            (superMight ? ' (Super Might: one fewer than normal.)' : ' If you pushed with Super Might, take one fewer.'));
      }
    },
    {
      id: 'rally', label: 'Rally', pool: '3D', tn: 1, sheets: null,
      desc: 'Roll 3D against TN 1 as a Dynamic or Movement Action, even while incapacitated. Once per scene, and only if you suffered harm during it. Action Dice and double rolls can\'t be applied.',
      outcome: (c) => {
        if (!c.success) return huOutcome('No recovery this time.');
        if (c.margin >= 5) return huOutcome('Beat the TN by 5+: restore all Resistances to full!');
        return huOutcome(`Restore ${c.level}D to your Resistances.`) +
          huNote('Distribute as you choose, up to each Resistance\'s full rating. If any Resistance is still at 0D, you can\'t Rally again until all have recovered above 0D.');
      }
    },
    {
      id: 'assist', label: 'Assist Others', pool: 'source', tn: 3, sheets: null,
      desc: 'Describe how you help; if the GM agrees, roll a relevant Aptitude or Power against TN 3. Takes your Dynamic Action, and you can\'t assist before your Panel is drawn.',
      outcome: (c) => c.success
        ? huOutcome(`The lead hero gains ${huPlural(c.level, 'Action Die', 'Action Dice')}.`) +
          huNote('They must spend them immediately on the task at hand. Dice from several helpers stack.')
        : huOutcome('The assist fails. No Action Dice.')
    },
    {
      id: 'knockback', label: 'Resist Knockback', pool: 'source', tn: 1, sheets: null,
      desc: 'Only if you were aware of the attack. Spend a Dynamic or Movement Action and roll an appropriate Aptitude or Power against TN 1.',
      outcome: (c) => c.success
        ? huOutcome(`Knockback reduced by ${huPlural(c.level, 'hex', 'hexes')} (${c.level * 2}m).`) +
          huNote('Fully negating it means you don\'t fall prone; if any remains, the GM decides.')
        : huOutcome('Knockback is not reduced.')
    },
    {
      id: 'healing', label: 'Healing', pool: 'source', tn: 2, sheets: null,
      desc: 'Touch the target and spend a Dynamic Action; roll your Healing Power against TN 2.',
      outcome: (c) => c.success
        ? huOutcome(`Restore ${c.level}D to the target's Resistances.`) +
          huNote('Distribute among their Resistances as appropriate. Healing works from 0D at full effect and isn\'t limited by natural recovery rates.')
        : huOutcome('No healing this time.')
    },
    {
      id: 'regeneration', label: 'Regeneration', pool: 'source', tn: 2, sheets: null,
      desc: 'When you Rest in combat (or automatically out of combat), roll your Regeneration Power against TN 2.',
      outcome: (c) => c.success
        ? huOutcome(`Recover ${c.level}D to your Resistances.`) +
          huNote('Distribute as you choose. Regeneration isn\'t slowed when a Resistance is at 0D.')
        : huOutcome('No recovery this time.')
    },
    {
      id: 'recharge', label: 'Recharge', pool: null, tn: 2, sheets: null,
      desc: 'Ablative Powers only. At the start of each Page, as a Free Action, roll the Recharge Advantage\'s dice against TN 2.',
      outcome: (c) => c.success
        ? huOutcome(`Recover ${c.level}D of your Power's rating.`)
        : huOutcome('No dice recovered this Page.')
    },
    {
      id: 'luck', label: 'Luck', pool: 'source', tn: 1, sheets: null,
      desc: 'When Luck is triggered, roll your Luck rating against TN 1.',
      outcome: (c) => c.success ? huFortuneOutcome(HU_LUCK_EFFECTS, c.level) : huOutcome('Luck doesn\'t turn this time.')
    },
    {
      id: 'unluck', label: 'Unluck', pool: 'source', tn: 1, sheets: null,
      desc: 'When Unluck is triggered, roll your Unluck rating against TN 1.',
      outcome: (c) => c.success ? huFortuneOutcome(HU_UNLUCK_EFFECTS, c.level) : huOutcome('Unluck doesn\'t strike this time.')
    },
    {
      id: 'enrage', label: 'Enrage', pool: '2D', tn: 3, sheets: null,
      // The sheet stores trigger + intensity as one total: 2D can only be
      // Mild, 4D can only be Extreme, 3D could be either.
      poolFromSource: (n) => (n >= 4 ? '3D' : '2D'),
      desc: 'When your trigger occurs, roll your Enrage intensity against TN 3: 2D if Mild, 3D if Extreme. A 3D Enrage could be either (Mild with a common trigger, or Extreme with a rare one), so check the pool.',
      outcome: (c) => c.success
        ? huOutcome('You become enraged!') +
          huNote('On your next opportunity to act, you must make a Full Attack with your highest-rated Aptitude or Power, at an obvious threat in range if possible, otherwise the nearest creature or object you can reach.') +
          huNote('<strong>Mild:</strong> you regain control at the start of the Page after your forced attack. <strong>Extreme:</strong> at the start of each later Page, roll Enrage: Regain Control.')
        : huOutcome('You keep control.')
    },
    {
      id: 'enrageControl', label: 'Enrage: Regain Control', pool: '2D', tn: 3, sheets: null,
      desc: 'Extreme Enrage: at the start of each Page after your forced attack, roll 2D against TN 3.',
      outcome: (c) => c.success
        ? huOutcome('You regain control.')
        : huOutcome('Still enraged: make another Full Attack this Page.')
    },
    {
      id: 'dependence', label: 'Dependence', pool: '2D', tn: 0, sheets: null,
      desc: 'When deprived, roll your intensity\'s dice (the roll size listed with your Dependence, such as 2D or 4D) against TN 0.',
      outcome: (c) => huOutcome(`Suffer ${huPlural(c.total, 'consequence', 'consequences')}.`) +
        huNote('Distribute them as you choose. Until the deprivation ends, you can\'t recover by any means except Rally. Roll again after each interval without relief, or at the start of each of your Panels in combat.')
    },
    {
      id: 'susceptibility', label: 'Susceptibility', pool: '3D', tn: 0, sheets: null,
      desc: 'When exposed, roll 3D against TN 0. You can\'t defend against these consequences.',
      outcome: (c) => huOutcome(`Suffer ${huPlural(c.total, 'consequence', 'consequences')}.`) +
        huNote('Distribute them as you choose. In combat, roll again at the start of each of your Panels while the exposure continues. Until it ends, you can\'t recover them by any means except Rally.')
    },
    {
      id: 'sideEffect', label: 'Side Effect', pool: 'source', tn: 0, sheets: null,
      desc: 'When triggered, roll the Side Effect\'s Power against TN 0. You can\'t defend against it.',
      outcome: (c) => huOutcome(`Resolve the Power's effects on yourself at Success Total ${c.total}.`)
    },
    {
      id: 'lift', label: 'Exceptional Lift', pool: 'source', tn: 6, sheets: null,
      desc: 'To lift beyond your capacity, roll Might (or Super Might) against TN 6. Each Success Level lets you lift as though your rating were one higher. Benefits from leverage or help may apply.',
      outcome: (c) => {
        if (!c.success) return huOutcome('You can\'t budge it.') +
          huNote('You can\'t try the same lift again unless the circumstances change or you use Action Dice.');
        const superMight = /super might/i.test(c.source || '');
        const eff = c.rating + c.level;
        return huOutcome(`Lift as though your ${superMight ? 'Super Might' : 'Might'} were ${eff}D: up to ${huLiftWeight(eff, superMight)}.`);
      }
    },
    {
      id: 'escape', label: 'Escape a Grapple', pool: 'source', tn: null, sheets: null,
      desc: 'Spend a Dynamic Action and roll an appropriate Aptitude or Power. Set the TN to the grappler\'s original final Success Total.',
      outcome: (c) => {
        if (!c.success) return huOutcome('You\'re still held.');
        const extra = c.level - 1;
        return huOutcome('You escape or reverse the hold.') +
          (extra > 0 ? huNote(`The grappler also suffers ${huPlural(extra, 'consequence', 'consequences')}.`) : '');
      }
    }
  ],

  attack: [
    { id: 'standard', label: 'Standard Attack', sheets: null,
      desc: 'Roll the attacking Aptitude or Power. The defender rolls against your Attack Count; a hit inflicts one consequence plus one per point you beat the defense by.' },
    { id: 'fullAttack', label: 'Full Attack', sheets: null,
      desc: 'Declare with your Dynamic Action. Until the start of your next Panel you gain a Minor Benefit (+1) on all attack rolls, and opponents gain a Minor Benefit (+1) against your defenses. The +1 is added to your Benefits automatically; opponents tick "Target declared a Full Attack" when they attack you.' },
    { id: 'critical', label: 'Critical Strike', sheets: null,
      desc: 'Before rolling, sacrifice dice from your pool. If the attack hits, roll twice that many bonus dice and add their successes before determining consequences. For a kinetic Power attack, bonus dice can also trigger Knockback.' },
    { id: 'precision', label: 'Precision Strike', sheets: null,
      desc: 'Declare which Resistance you\'re aiming at. If you hit, the attack inflicts one fewer consequence, and the target must put them all on that Resistance.' },
    { id: 'tactical', label: 'Tactical Strike', sheets: null,
      desc: 'Declare an effect, such as disarming or blinding. Instead of consequences, a hit gives the target\'s opposition a Minor Benefit (+1) until the end of the target\'s next Panel; each extra Success Level upgrades it to Major (once) or adds a Panel.' },
    { id: 'grapple', label: 'Grapple', sheets: null,
      desc: 'A hit establishes a hold that restricts the target\'s movement and freedom of action. Each Success Level above Basic also inflicts one consequence.' },
    { id: 'multi', label: 'Multiple Targets', sheets: ['crowd'],
      desc: 'A Group can attack as many targets as it has members still in the fight. Declare the targets first; every attack loses 1D for each target beyond the first. Its defense is unaffected.' }
  ],

  defense: [
    { id: 'standard', label: 'Standard Defense', sheets: null,
      desc: 'Roll a suitable Aptitude, Power, or Resistance. Each Attribute can make only one attack or one defense per Page.' },
    { id: 'fullDefense', label: 'Full Defense', sheets: null,
      desc: 'Gain a Minor Benefit (+1) on all defenses until the start of your next Panel. Spends your Dynamic Action, and can be declared reactively. The +1 is added to your Benefits automatically.' },
    { id: 'defendOther', label: 'Defend Other', sheets: null,
      desc: 'With a delayed action, defend an ally against an incoming attack. What you stop doesn\'t affect them; what gets through resolves against them normally.' },
    { id: 'interpose', label: 'Interpose', sheets: null,
      desc: 'With a delayed action and enough movement left, step in front of an attack meant for an ally. You become the target and can defend with Fortitude or any other fitting Attribute.' },
    { id: 'repeat', label: 'Physical/Mental Defense (repeat)', sheets: null,
      desc: 'Physical or Mental Defense can defend more than once per Page at a cumulative −1D (enter it in Dice ±), resetting next Page. It never drops below 1D against attacks it covers.' }
  ],

  incoming: [
    { id: 'standard', label: 'Standard Attack' },
    { id: 'critical', label: 'Critical Strike' },
    { id: 'precision', label: 'Precision Strike' },
    { id: 'tactical', label: 'Tactical Strike' },
    { id: 'grapple', label: 'Grapple' }
  ]
};

function huRollOptions(tab, actorType) {
  // Hazards attack and defend plainly: no maneuvers.
  if (actorType === 'hazard' && (tab === 'attack' || tab === 'defense')) {
    return (HU_ROLL_OPTIONS[tab] || []).filter(o => o.id === 'standard');
  }
  return (HU_ROLL_OPTIONS[tab] || []).filter(o => !o.sheets || o.sheets.includes(actorType));
}

function huRollOption(tab, id) {
  return (HU_ROLL_OPTIONS[tab] || []).find(o => o.id === id) || null;
}

/**
 * Pick the Action option that matches what was rolled: a Power named
 * "Mending Touch (Healing)" opens on Healing, a Situation named
 * "When His Honor Is Questioned (Enrage)" opens on Enrage. When the
 * parentheses name a Mechanical Element, they decide: "Healing Light
 * (Attack)" is an Attack. Otherwise the whole name is read, so "Celestial
 * Healing" and "Healing Touch (Ranged)" still open on Healing.
 */
const HU_ELEMENT_IN_NAME = new RegExp('\\b(' + [
  // Mechanical Elements List, p.62
  'absorption', 'additional limbs', 'astral projection', 'attack', 'barrier', 'burrowing',
  'communication', 'control', 'density increase', 'dimensional travel', 'domination',
  'duplicate self', 'elongation', 'ensnare', 'form', 'growth', 'healing', 'illusions?',
  'intangibility', 'invention', 'life support', 'luck', 'mental defense', 'mimic aptitude',
  'mimic power', 'movement', 'multiform', 'obscure', 'omni-?power', 'physical defense',
  'regeneration', 'restructure', 'shape ?change', 'shrinking', 'summoning', 'super dexterity',
  'super intellect', 'super might', 'super presence', 'super senses?', 'super speed', 'surfaces',
  'telekinesis', 'telepathy', 'teleportation', 'time travel', 'undetectability', 'weaken',
  // Common shorthand and older names
  'blast', 'flight', 'invisibility', 'stretching', 'shapeshift'
].join('|') + ')\\b', 'i');

function huAutoActionOption(name) {
  const inParens = ((name || '').match(/\([^)]*\)/g) || []).join(' ');
  const n = name || '';
  const table = [
    [/\bhealing\b/i, 'healing'],
    [/\bregeneration\b/i, 'regeneration'],
    [/\bunluck\b/i, 'unluck'],
    [/\bluck\b/i, 'luck'],
    [/\benrage\b/i, 'enrage'],
    [/\bdependence\b/i, 'dependence'],
    [/\bsusceptibility\b/i, 'susceptibility'],
    [/\bside effects?\b/i, 'sideEffect']
  ];
  for (const [re, id] of table) if (re.test(inParens)) return id;
  // Only the Power options give way to another element in the parentheses;
  // a Situation such as "Dependence (Life Support)" is still a Dependence.
  const named = HU_ELEMENT_IN_NAME.test(inParens);
  for (const [re, id] of table) {
    if (named && ['healing', 'regeneration', 'luck'].includes(id)) continue;
    if (re.test(n)) return id;
  }
  return null;
}

/** True when a Situation's name marks it as one of the rolled Situations. */
function huIsRollableSituation(name) {
  return ['unluck', 'enrage', 'dependence', 'susceptibility', 'sideEffect'].includes(huAutoActionOption(name));
}

/* ------------------------------------ */
/* What a Sheet Can Roll                */
/* ------------------------------------ */

/**
 * Multiform and Omni-Power ratings are build budgets, not dice pools: you
 * build forms or generate Powers from them, you don't roll them.
 */
function huIsContainerPower(name) {
  return /\b(multiform|omni-?power)\b/i.test(name || '');
}

/** True when a Power's dice icon should appear on the sheet. */
function huIsRollablePower(name) {
  return !huIsContainerPower(name);
}

/** Strip the sheet's inline markup from a name for use as a plain label. */
function huPlainName(s) {
  return (s || '').replace(/<[^>]*>/g, '').replace(/\*/g, '')
    .replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * The rollable sub-power rows written into a Power's description, using the
 * same convention the sheet draws: "# Form" headings and "Name :: 3D" rows.
 * Display-only rows ("Name ::: 3D") and rows without a dice value are skipped,
 * exactly as they get no dice icon on the sheet.
 */
function huSubPowerRows(description) {
  const rows = [];
  let form = '';
  for (const raw of (description || '').split('\n')) {
    const line = raw.trimEnd();
    const head = line.match(/^\s*#\s+(.*)$/);
    if (head) { form = huPlainName(head[1]); continue; }
    if (/\s:::\s/.test(line)) continue;
    const row = line.match(/^\s*(.*?)\s::\s(.*)$/);
    if (!row) continue;
    const dice = huPlainName(row[2]).match(/(\d+)\s*D/i);
    if (!dice) continue;
    rows.push({ form, name: huPlainName(row[1]), pool: `${dice[1]}D` });
  }
  return rows;
}

/* ------------------------------------ */
/* Sub-Powers                           */
/* ------------------------------------ */

/**
 * Sub-powers (Multiform forms, Linked Powers, an Omni-Power's current
 * Powers) live in a Power's system.subPowers as rows:
 *   { form, name, rating, rollable, notes }
 * Before 9.39.0 they were typed into the description as markup
 * ("# Form", "Name :: 3D", "Name ::: 3D", "> note"). huSplitSubPowers turns
 * that markup into rows; huSubPowersToMarkup turns rows back into the same
 * markup so the sheets keep drawing them exactly as before.
 */
function huNormalizeRating(v) {
  const t = (v ?? '').toString().trim().toUpperCase();
  return /^\d+$/.test(t) ? `${t}D` : t;
}

/** A Sub-Power row with every field present and tidy. */
function huCleanSubPower(r = {}) {
  const row = {
    form: (r.form ?? '').toString().trim(),
    name: (r.name ?? '').toString().trim(),
    rating: huNormalizeRating(r.rating),
    // Omni-Power only: Creation Dice cost when Advantages or Limitations make
    // it differ from the rating. Empty means "same as the rating".
    cost: huNormalizeRating(r.cost),
    rollable: r.rollable !== false,
    notes: (r.notes ?? '').toString().split('\n').map(l => l.trim()).filter(Boolean).join('\n'),
    hasUses: !!r.hasUses,
    kinetic: !!r.kinetic,
    kbEnhanced: Math.max(0, parseInt(r.kbEnhanced, 10) || 0)
  };
  row.uses = row.hasUses ? Array.from({ length: parseInt(row.rating, 10) || 0 }, (_, i) => !!(r.uses || [])[i]) : [];
  return row;
}

/**
 * Small conveniences shared by the item sheets: description and notes boxes
 * grow to fit their text, and Enhanced KB appears only when Kinetic is ticked.
 */
function huItemSheetExtras(html) {
  html.find('textarea.hu-autogrow').each((i, el) => {
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
    fit();
    el.addEventListener('input', fit);
  });
  html.find('input.hu-kinetic').each((i, el) => {
    const scope = $(el).closest('.hu-sp-opts, .hu-options, .hu-hz-kb');
    $(el).on('change', () => scope.find('.hu-kb-enhanced').toggleClass('hu-hidden', !el.checked));
  });
}

function huHasSubPowerMarkup(text) {
  return (text || '').split('\n').some(l => /^\s*#\s+/.test(l) || /\s:::?\s/.test(l));
}

/**
 * Split a description into its plain text and its sub-power rows. Text
 * before the first heading or row stays in the description; "> " notes and
 * stray lines after a row become that row's notes.
 */
function huSplitSubPowers(description) {
  const rest = [];
  const rows = [];
  let form = '';
  let started = false;
  for (const raw of (description || '').split('\n')) {
    const line = raw.trimEnd();
    const head = line.match(/^\s*#\s+(.*)$/);
    const fixed = line.match(/^\s*(.*?)\s:::\s(.*)$/);
    const row = fixed ? null : line.match(/^\s*(.*?)\s::\s(.*)$/);
    const note = line.match(/^\s*>\s+(.*)$/);
    if (head) { form = head[1].trim(); started = true; continue; }
    if (fixed || row) {
      const m = fixed || row;
      rows.push(huCleanSubPower({ form, name: m[1].trim(), rating: m[2], rollable: !fixed }));
      started = true;
      continue;
    }
    if (!started) { rest.push(raw); continue; }
    if (line.trim() === '') continue;
    const last = rows[rows.length - 1];
    const text = note ? note[1] : line.trim();
    if (last) last.notes = last.notes ? `${last.notes}\n${text}` : text;
    else rest.push(raw);
  }
  while (rest.length && rest[rest.length - 1].trim() === '') rest.pop();
  return { rest: rest.join('\n'), rows };
}

function huSubPowersToMarkup(rows) {
  const lines = [];
  let form = null;
  for (const r of rows || []) {
    const f = (r.form || '').trim();
    if (f !== form) {
      if (f) lines.push(`# ${f}`);
      form = f;
    }
    const name = (r.name || '').trim() || '(unnamed)';
    const rating = huNormalizeRating(r.rating) || '—';
    lines.push(`${name} ${r.rollable === false ? ':::' : '::'} ${rating}`);
    for (const n of (r.notes || '').split('\n')) if (n.trim()) lines.push(`> ${n.trim()}`);
  }
  return lines.join('\n');
}

/** Description plus sub-power rows, as the text the sheets render. */
function huPowerDisplayText(sys) {
  const desc = sys?.description || '';
  const rows = Array.isArray(sys?.subPowers) ? sys.subPowers : [];
  if (!rows.length) return desc;
  const markup = huSubPowersToMarkup(rows);
  return desc.trim() ? `${desc}\n\n${markup}` : markup;
}

/** Shared helpers from the hero sheet: inline markup and attribute escaping. */
const HU_TEXT = { proto: null };
function huText() {
  if (!HU_TEXT.proto) HU_TEXT.proto = Object.create(HeroSheet.prototype);
  return HU_TEXT.proto;
}

/** Use boxes sized to a row's rating, kept in step with what's stored. */
function huSubUses(row) {
  const n = parseInt(row?.rating, 10) || 0;
  const prev = Array.isArray(row?.uses) ? row.uses : [];
  return Array.from({ length: n }, (_, i) => !!prev[i]);
}

/** Multiform Powers track which form the character is in. */
function huIsMultiform(name) {
  return /\bmultiform\b/i.test(name || '');
}

/** The form a Multiform Power is in, or '' when none is chosen. */
function huActiveForm(item) {
  if (!huIsMultiform(item?.name)) return '';
  return (item?.getFlag?.('heroes-unbound-d10', 'activeForm') ?? item?.flags?.['heroes-unbound-d10']?.activeForm) || '';
}

/** Omni-Powers generate Powers from a budget; several can be active at once. */
function huIsOmni(name) {
  return /\bomni-?power\b/i.test(name || '');
}

/**
 * One generated Power in an Omni-Power: rows sharing a Form / Group are one
 * (combined) Power; a row with no group stands alone.
 */
function huOmniKey(row) {
  const f = (row?.form || '').trim();
  return f ? `g:${f}` : `r:${(row?.name || '').trim()}`;
}

/** The generated Powers switched on, or [] when none is (all available). */
function huOmniActive(item) {
  if (!huIsOmni(item?.name)) return [];
  const a = item?.getFlag?.('heroes-unbound-d10', 'omniActive') ?? item?.flags?.['heroes-unbound-d10']?.omniActive;
  return Array.isArray(a) ? a : [];
}

function huDiceNum(v) {
  const m = huNormalizeRating(v).match(/(\d+)\s*D/i);
  return m ? parseInt(m[1], 10) : 0;
}

/** A row with no Name and no Rating: it describes the whole Power. */
function huIsPowerLevelRow(r) {
  return !(r?.name || '').toString().trim() && !(r?.rating || '').toString().trim();
}

/** A row's Creation Dice cost: its Cost when one is entered, else its rating. */
function huRowCost(r) {
  return (r?.cost ?? '').toString().trim() ? huDiceNum(r.cost) : huDiceNum(r?.rating);
}

/**
 * True when a Sub-Power row is usable now: always, unless its Power is a
 * Multiform in a chosen form and the row belongs to a different form, or an
 * Omni-Power with Powers switched on and this row's Power isn't one of them.
 */
function huRowIsActive(item, row) {
  if (huIsOmni(item?.name)) {
    const on = huOmniActive(item);
    return !on.length || on.includes(huOmniKey(row));
  }
  const active = huActiveForm(item);
  if (!active) return true;
  const f = (row?.form || '').trim();
  return !f || f === active;
}

/**
 * HTML for a Power's description and Sub-Powers, for any actor sheet. With
 * rows, the description's lines sit above the forms in the same grey type
 * they've always had; without rows, any old shorthand in the description
 * still draws as before.
 */
/** One Sub-Power row (name, use boxes, dice icon, rating) and its notes. */
function huSubRowHtml(t, r, i, f, itemId, source, rollableNow) {
  // A row with no Name and no Rating belongs to the whole Power, not to one
  // Mechanical Element: e.g. an Advantage bought once for a combined Power.
  // Only its notes show; its Cost still counts toward an Omni-Power budget.
  if (huIsPowerLevelRow(r)) {
    return (r.notes || '').split('\n').filter(n => n.trim())
      .map(n => `<span class="pdf-mf-note hu-power-note">${t._inlineMarkdown(n.trim())}</span>`).join('');
  }
  const nameHtml = t._inlineMarkdown(r.name || '');
  const rating = huNormalizeRating(r.rating) || '—';
  const value = (rating.match(/(\d+)\s*D/i) || [])[1];
  const rollName = (f ? huPlainName(f) + ' — ' : '') + huPlainName(r.name);
  let boxes = '';
  if (r.hasUses) {
    boxes = '<span class="pdf-mf-uses">' + huSubUses(r).map((u, k) =>
      `<input type="checkbox" class="hu-sub-use" data-item-id="${itemId}" data-sub-index="${i}" data-index="${k}"${u ? ' checked' : ''}>`
    ).join('') + '</span>';
  }
  let html;
  if (r.rollable !== false && value && rollableNow) {
    html = `<div class="pdf-mf-row"><span class="pdf-mf-name">${nameHtml}</span>${boxes}` +
      `<a class="pdf-mf-roll-icon" data-action="quickRoll" data-source="${source}" ` +
      `data-key="${t._attr(rollName)}" data-value="${value}D" data-sub-index="${i}" ` +
      `title="Quick Roll ${t._attr(rollName)}"><i class="fas ${huDieIcon()}"></i></a>` +
      `<span class="pdf-mf-chip">${t._inlineMarkdown(rating)}</span></div>`;
  } else {
    html = `<div class="pdf-mf-row"><span class="pdf-mf-name">${nameHtml}</span>${boxes}` +
      `<span class="pdf-mf-chip${r.rollable === false ? ' pdf-mf-chip-fixed' : ''}">${t._inlineMarkdown(rating)}</span></div>`;
  }
  for (const n of (r.notes || '').split('\n')) {
    if (n.trim()) html += `<span class="pdf-mf-note">${t._inlineMarkdown(n.trim())}</span>`;
  }
  return html;
}

/**
 * An Omni-Power's generated Powers. Each one (a group, or a row standing
 * alone) has a square toggle; any number can be on. With none on, all are
 * available, as before. The budget line sums the Cost of the Powers that are
 * on against the Omni-Power's rating. Powers that are off dim and lose their
 * dice icons.
 */
function huOmniHtml(sys, rows, desc, itemId, source, opts = {}) {
  const t = huText();
  const on = Array.isArray(opts.omniActive) ? opts.omniActive : [];
  const anyOn = on.length > 0;
  const budget = huDiceNum(sys?.rating);
  const groups = [];
  const byKey = {};
  rows.forEach((r, i) => {
    const k = huOmniKey(r);
    if (!byKey[k]) { byKey[k] = { key: k, form: (r.form || '').trim(), rows: [] }; groups.push(byKey[k]); }
    byKey[k].rows.push([r, i]);
  });
  const spent = groups.filter(g => on.includes(g.key))
    .reduce((s, g) => s + g.rows.reduce((n, [r]) => n + huRowCost(r), 0), 0);

  let html = '<div class="pdf-mf-forms hu-omni">';
  html += `<div class="hu-omni-bar"><span>Active: <strong class="${budget && spent > budget ? 'hu-omni-over' : ''}">${spent}D</strong> of ${budget}D</span>` +
    (anyOn ? `<a class="hu-omni-dismiss" data-item-id="${itemId}" title="Dismiss every generated Power">Dismiss all</a>` : '') + '</div>';
  for (const line of (desc || '').split('\n')) {
    if (line.trim()) html += `<span class="pdf-mf-loose">${t._inlineMarkdown(line)}</span>`;
  }
  for (const g of groups) {
    const isOn = on.includes(g.key);
    const state = !anyOn ? '' : (isOn ? ' hu-form-on' : ' hu-form-off');
    const single = !g.form;
    html += `<div class="pdf-mf-form hu-omni-group${single ? ' hu-omni-single' : ''}${state}">` +
      `<a class="hu-omni-toggle${isOn ? ' active' : ''}" data-item-id="${itemId}" data-omni-key="${t._attr(g.key)}" ` +
      `title="${isOn ? 'Dismiss this Power' : 'Generate this Power'}"></a>`;
    if (!single) html += `<div class="pdf-mf-form-head">${t._inlineMarkdown(g.form)}</div>`;
    // The Power's own notes (Advantages bought once) sit under its heading.
    const ordered = [...g.rows.filter(([r]) => huIsPowerLevelRow(r)), ...g.rows.filter(([r]) => !huIsPowerLevelRow(r))];
    for (const [r, i] of ordered) html += huSubRowHtml(t, r, i, g.form, itemId, source, !anyOn || isOn);
    html += '</div>';
  }
  return html + '</div>';
}

function huPowerDescriptionHtml(sys, itemId = '', source = 'power', opts = {}) {
  const multiform = huIsMultiform(opts.name);
  const active = multiform ? (opts.activeForm || '') : '';
  const t = huText();
  const rows = Array.isArray(sys?.subPowers) ? sys.subPowers : [];
  const desc = sys?.description || '';
  if (!rows.length) return desc ? t._parseMarkdown(desc, source) : '';
  if (huIsOmni(opts.name)) return huOmniHtml(sys, rows, desc, itemId, source, opts);

  let html = '<div class="pdf-mf-forms">';
  for (const line of desc.split('\n')) {
    if (line.trim()) html += `<span class="pdf-mf-loose">${t._inlineMarkdown(line)}</span>`;
  }
  let form = null;
  const close = () => { if (form) html += '</div>'; };
  rows.forEach((r, i) => {
    const f = (r.form || '').trim();
    if (f !== (form || '')) {
      close();
      form = f || null;
      if (form) {
        // Multiform: a dot in the left gutter picks the current form; the
        // others dim but stay rollable.
        const state = !active ? '' : (form === active ? ' hu-form-on' : ' hu-form-off');
        const dot = multiform
          ? `<a class="hu-form-dot${form === active ? ' active' : ''}" data-item-id="${itemId}" data-form="${t._attr(form)}" ` +
            `title="${form === active ? 'Current form (click to return to base form)' : 'Switch to this form'}"></a>`
          : '';
        html += `<div class="pdf-mf-form${multiform ? ' hu-mf-selectable' : ''}${state}">${dot}<div class="pdf-mf-form-head">${t._inlineMarkdown(form)}</div>`;
      }
    }
    html += huSubRowHtml(t, r, i, f, itemId, source, true);
  });
  close();
  return html + '</div>';
}

/**
 * What an attack's Knockback comes from: a Sub-Power row's own Kinetic and
 * Enhanced KB settings, or the Power's.
 */
function huKbSource(actor, itemId, subIndex) {
  if (itemId === '__hazard') {
    const s = actor?.system || {};
    if (!s.knockback) return null;
    const mult = Math.max(1, parseInt(s.kbMultiplier, 10) || 1);
    return { type: 'power', system: { knockback: true, knockbackEnhanced: Math.round(Math.log2(mult)) } };
  }
  const item = itemId ? actor?.items?.get(itemId) : null;
  if (!item) return null;
  const i = subIndex === null || subIndex === undefined || subIndex === '' ? null : parseInt(subIndex, 10);
  if (i === null || Number.isNaN(i)) return item;
  const row = (item.system?.subPowers || [])[i];
  if (!row) return item;
  return { type: 'power', system: { knockback: !!row.kinetic, knockbackEnhanced: parseInt(row.kbEnhanced, 10) || 0 } };
}

// Sub-Power use boxes and Multiform form dots on any actor sheet.
Hooks.on('renderActorSheet', (app, html) => {
  const root = html?.find ? html : $(html);
  root.find('.hu-form-dot').on('click', async (ev) => {
    ev.preventDefault();
    if (!app.isEditable) return;
    const el = ev.currentTarget;
    const item = app.actor?.items?.get(el.dataset.itemId);
    if (!item) return;
    const form = el.dataset.form;
    const current = huActiveForm(item);
    const actorName = app.actor.name;
    if (current === form) {
      await item.unsetFlag('heroes-unbound-d10', 'activeForm');
      ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: app.actor }),
        content: `<div class="hu-chat hu-chat-form"><p><strong>${huEsc(actorName)}</strong> returns to base form.</p></div>`
      });
    } else {
      await item.setFlag('heroes-unbound-d10', 'activeForm', form);
      ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: app.actor }),
        content: `<div class="hu-chat hu-chat-form"><p><strong>${huEsc(actorName)}</strong> shifts to <strong>${huEsc(form)}</strong>.</p></div>`
      });
    }
  });
  // Omni-Power: switch generated Powers on and off; any number at once.
  const omniLabel = (item, key) => {
    const rows = (item.system?.subPowers || []).filter(r => huOmniKey(r) === key);
    if (!rows.length) return '';
    const form = (rows[0].form || '').trim();
    if (!form) return `${huPlainName(rows[0].name)} ${huNormalizeRating(rows[0].rating)}`.trim();
    const parts = rows.map(r => `${huPlainName(r.name)} ${huNormalizeRating(r.rating)}`.trim()).join(', ');
    return `${huPlainName(form)} (${parts})`;
  };
  root.find('.hu-omni-toggle').on('click', async (ev) => {
    ev.preventDefault();
    if (!app.isEditable) return;
    const el = ev.currentTarget;
    const item = app.actor?.items?.get(el.dataset.itemId);
    if (!item) return;
    const key = el.dataset.omniKey;
    const on = huOmniActive(item).slice();
    const wasOn = on.includes(key);
    const next = wasOn ? on.filter(k => k !== key) : [...on, key];
    if (next.length) await item.setFlag('heroes-unbound-d10', 'omniActive', next);
    else await item.unsetFlag('heroes-unbound-d10', 'omniActive');
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: app.actor }),
      content: `<div class="hu-chat hu-chat-form"><p><strong>${huEsc(app.actor.name)}</strong> ${wasOn ? 'dismisses' : 'generates'} <strong>${huEsc(omniLabel(item, key))}</strong>.</p></div>`
    });
  });
  root.find('.hu-omni-dismiss').on('click', async (ev) => {
    ev.preventDefault();
    if (!app.isEditable) return;
    const item = app.actor?.items?.get(ev.currentTarget.dataset.itemId);
    if (!item || !huOmniActive(item).length) return;
    await item.unsetFlag('heroes-unbound-d10', 'omniActive');
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: app.actor }),
      content: `<div class="hu-chat hu-chat-form"><p><strong>${huEsc(app.actor.name)}</strong> dismisses every Power generated by <strong>${huEsc(huPlainName(item.name))}</strong>.</p></div>`
    });
  });
  root.find('.hu-sub-use').on('change', async (ev) => {
    const el = ev.currentTarget;
    const item = app.actor?.items?.get(el.dataset.itemId);
    if (!item) return;
    const rows = (item.system.subPowers || []).map(r => ({ ...r }));
    const i = parseInt(el.dataset.subIndex, 10);
    if (!rows[i]) return;
    const uses = huSubUses(rows[i]);
    uses[parseInt(el.dataset.index, 10)] = el.checked;
    rows[i].uses = uses;
    await item.update({ 'system.subPowers': rows });
  });
});

/**
 * Build checks for a hero or villain, from the rules in Chapter 3: the two
 * budgets, the cap on each Situation type, the 2D-5D range of Aptitudes and
 * Resistances, and every Power costing at least 1D. Each is a plain sentence
 * naming what to fix. They are advice only; nothing is blocked.
 */
function huBuildWarnings(context, ledger) {
  const out = [];
  const sys = context.system || {};
  const dice = v => { const m = String(v ?? '').match(/(-?\d+)/); return m ? parseInt(m[1], 10) : null; };
  const label = k => k.charAt(0).toUpperCase() + k.slice(1);
  const target = ledger?.totalDice ?? 20;

  // The two budgets.
  const sit = ledger?.situations?.sum ?? 0;
  if (sys.isVillain) {
    const own = ledger?.situations?.situations ?? 0;
    if (own > 30) out.push(`Situations: villains can have up to 30D; this one has ${own}D.`);
  } else if (sit < target) {
    out.push(`Situations: ${target - sit}D left to place (${sit}D of ${target}D).`);
  } else if (sit > target) {
    out.push(`Situations: ${sit - target}D over (${sit}D of ${target}D).`);
  }
  const build = ledger?.build?.sum ?? 0;
  if (build < target) out.push(`Creation Dice: ${target - build}D left to spend (${build}D of ${target}D).`);
  else if (build > target) out.push(`Creation Dice: ${build - target}D overspent (${build}D of ${target}D).`);

  // No more than 10D in one Situation type (Alter Ego 5D, Always On 4D, Unluck 3D).
  const caps = { 'alter ego': 5, 'always on': 4, 'unluck': 3 };
  const aliases = { 'secret identity': 'identity', 'public identity': 'identity', 'dnpc': 'dependent npc' };
  const byType = {};
  for (const s of context.items?.situation || []) {
    const m = String(s.name || '').match(/\(([^()]*)\)\s*$/);
    if (!m) continue;
    let type = m[1].trim().toLowerCase().replace(/\s+/g, ' ');
    type = aliases[type] || type;
    (byType[type] ||= { name: m[1].trim(), dice: 0 }).dice += dice(s.system?.value) || 0;
  }
  for (const [type, t] of Object.entries(byType)) {
    const cap = caps[type] ?? 10;
    if (t.dice > cap) out.push(`${t.name} Situations: ${t.dice}D in all, over the ${cap}D limit for one type.`);
  }

  // Aptitudes and Resistances start at 2D and top out at 5D.
  for (const [group, title] of [['aptitudes', 'Aptitudes'], ['resistances', 'Resistances']]) {
    for (const [key, a] of Object.entries(sys[group] || {})) {
      const n = dice(a?.max);
      if (n === null) continue;
      if (n > 5) out.push(`${label(key)} is ${n}D; ${title} top out at 5D.`);
      else if (n < 2) out.push(`${label(key)} is ${n}D; ${title} start at 2D.`);
    }
  }

  // Every Power costs at least 1D, and its cost (Allocation) is what the Build counts.
  for (const p of context.items?.power || []) {
    const alloc = dice(p.system?.allocation);
    const rated = (dice(p.system?.rating) || 0) > 0 || (p.system?.subPowers || []).length > 0;
    const name = String(p.name || 'A Power').replace(/\s*\([^)]*\)\s*$/, '');
    if (alloc === null) { if (rated) out.push(`${name}: no Allocation entered, so it isn't counted in the Build.`); }
    else if (alloc < 1) out.push(`${name}: costs ${alloc}D; Limitations can't bring a Power below 1D.`);
  }
  return out;
}

/**
 * The update that moves a Power's sub-power markup into rows, or null when
 * there's nothing to move (no markup, or rows already exist).
 */
function huSubPowerConversion(itemSource) {
  if (itemSource?.type !== 'power') return null;
  const sys = itemSource.system || {};
  if (Array.isArray(sys.subPowers) && sys.subPowers.length) return null;
  if (!huHasSubPowerMarkup(sys.description)) return null;
  const { rest, rows } = huSplitSubPowers(sys.description);
  if (!rows.length) return null;
  return { 'system.description': rest, 'system.subPowers': rows };
}

/** GM only, on world load: convert every Power in the world that still uses markup. */
async function huMigrateSubPowers() {
  if (!game.user?.isGM) return;
  let count = 0;
  const convert = async (item) => {
    const update = huSubPowerConversion(item.toObject());
    if (!update) return;
    await item.update(update);
    count++;
  };
  for (const item of game.items ?? []) await convert(item);
  for (const actor of game.actors ?? []) {
    for (const item of actor.items ?? []) await convert(item);
  }
  if (count) {
    console.log(`Heroes Unbound | Moved sub-powers into tables on ${count} Power(s)`);
    ui.notifications?.info(`Heroes Unbound: moved sub-powers into the new Sub-Powers table on ${count} Power(s).`);
  }
}

function huCap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

/**
 * Everything on an actor's sheet that carries a dice icon, grouped for the
 * "Roll with" list. Each entry: { group, label, pool, name, key }.
 *   name — used to recognise the roll (Healing, Enrage, Super Might...)
 *   key  — the same key the sheet's dice icon passes, to preselect the row
 *          the dialog was opened from
 */
function huRollSources(actor) {
  const sys = actor?.system || {};
  const out = [];
  const add = (group, label, pool, name, key, itemId = null, subIndex = null) => {
    if (!pool) return;
    out.push({ group, label, pool: String(pool).toUpperCase(), name: name || label, key: key || label, itemId, subIndex });
  };
  const val = (v) => (typeof v === 'string' && /\d/.test(v) ? v : null);
  const positive = (v) => (parseInt(v, 10) || 0) > 0;

  if (actor.type === 'hero') {
    for (const [k, a] of Object.entries(sys.aptitudes || {})) add('Aptitudes', huCap(k), val(a.max), huCap(k), k);
    for (const [k, r] of Object.entries(sys.resistances || {})) add('Resistances', huCap(k), val(r.current), huCap(k), k);
  } else if (actor.type === 'crowd' || actor.type === 'hazard') {
    add('Rating', 'Rating', val(sys.rating?.current), 'Rating', 'Rating');
  } else if (actor.type === 'baseops') {
    add('Defenses', 'Security', val(sys.defenses?.security?.value), 'Security', 'Security');
    for (const [k, a] of Object.entries(sys.aptitudes || {})) if (positive(a.value)) add('Aptitudes', huCap(k), a.value, huCap(k), huCap(k));
    for (const [k, r] of Object.entries(sys.resistances || {})) if (positive(r.max)) add('Resistances', huCap(k), val(r.current), huCap(k), huCap(k));
  } else if (actor.type === 'vehicle') {
    add('Defenses', 'Physical Defense', val(sys.defenses?.physicalDefense?.value), 'Physical Defense', 'Physical Defense');
    add('Defenses', 'Security', val(sys.defenses?.security?.value), 'Security', 'Security');
    for (const [k, a] of Object.entries(sys.aptitudes || {})) if (positive(a.value)) add('Aptitudes', huCap(k), a.value, huCap(k), huCap(k));
    for (const [k, r] of Object.entries(sys.resistances || {})) if (positive(r.max)) add('Resistances', huCap(k), val(r.current), huCap(k), huCap(k));
  }

  const items = actor.items ? Array.from(actor.items) : [];
  const powers = items.filter(i => i.type === 'power')
    .sort((a, b) => (a.sort || 0) - (b.sort || 0));
  for (const p of powers) {
    const pname = huPlainName(p.name);
    const pid = p.id ?? p._id;
    if (!huIsContainerPower(p.name) && val(p.system?.rating)) add('Powers', pname, p.system.rating, p.name, p.name, pid, null);
    const table = Array.isArray(p.system?.subPowers) ? p.system.subPowers : [];
    if (table.length) {
      table.forEach((r, i) => {
        const dice = (huNormalizeRating(r.rating).match(/(\d+)\s*D/i) || [])[1];
        if (r.rollable === false || !dice) return;
        if (!huRowIsActive(p, r)) return;
        const form = huPlainName(r.form), name = huPlainName(r.name);
        add('Powers', [pname, form, name].filter(Boolean).join(' › '), `${dice}D`, name, (form ? form + ' — ' : '') + name, pid, i);
      });
    } else {
      for (const r of huSubPowerRows(p.system?.description)) {
        const label = [pname, r.form, r.name].filter(Boolean).join(' › ');
        const key = (r.form ? r.form + ' — ' : '') + r.name;
        add('Powers', label, r.pool, r.name, key, pid, null);
      }
    }
  }
  return out;
}

/* ------------------------------------ */
/* Roll Type Picker                     */
/* ------------------------------------ */

const HU_ROLL_TYPES = [
  { id: 'action', label: 'Action', icon: 'fa-running' },
  { id: 'attack', label: 'Attack', icon: 'fa-fist-raised' },
  { id: 'defense', label: 'Defense', icon: 'fa-shield-alt' }
];

/**
 * The dice icon on a sheet row asks what kind of roll this is before opening
 * the roll window. No choice is suggested: the player decides. Rolled
 * Situations (Unluck, Enrage...) are always Actions, so they skip the question.
 */
function huQuickRoll(sheet, opts) {
  if (opts.sourceType === 'situation') return huOpenRollDialog(sheet, { ...opts, tab: 'action' });
  const buttons = {};
  for (const t of HU_ROLL_TYPES) {
    if (sheet.actor.type === 'hazard' && t.id === 'action') continue;
    buttons[t.id] = {
      icon: `<i class="fas ${t.icon}"></i>`,
      label: t.label,
      callback: () => huOpenRollDialog(sheet, { ...opts, tab: t.id })
    };
  }
  new HUDialog({
    title: `Roll — ${huPlainName(opts.source)}`,
    content: `<div class="hu-roll-picker">
        <div class="hu-roll-picker-source">${huEsc(huPlainName(opts.source))} <span>${huEsc(opts.pool)}</span></div>
        <p>What kind of roll is this?</p>
      </div>`,
    buttons: { ...buttons, cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' } },
    // Enter needs a default; Cancel is the one choice that leads nowhere.
    default: 'cancel'
  }, { width: 460, classes: ['dialog', 'hu-roll-picker-window'] }).render(true);
}

/* ------------------------------------ */
/* Roll Dialog                          */
/* ------------------------------------ */

const HU_FIELD = 'display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; margin-bottom: 8px;';
const HU_INPUT = 'width: 52px !important; max-width: 52px; min-width: 52px; box-sizing: border-box;';

/**
 * Common Combat Benefits (p.23), split by who they favor. Each side ticks
 * only what favors them; the defense card nets the two and caps it at +2.
 * Circumstances caused by the attacker but helping the defender (moving
 * before attacking) sit on the defender's list: they have every reason to
 * look for them.
 *   values: [n]            a checkbox worth n
 *   choices: [[n, text]]   a dropdown of mutually exclusive grades
 */
const HU_BENEFITS = {
  attack: [
    { id: 'aim', short: 'Aim', label: 'Aim (spent last Page aiming)', values: [1] },
    { id: 'surprise', label: 'Surprise', choices: [[1, 'Target in combat but unaware (+1)'], [2, 'Target out of combat, completely unaware (+2)']] },
    { id: 'proneMelee', short: 'Prone target', label: 'Target is prone (melee attack)', values: [1] },
    { id: 'targetFullAttack', short: 'Target in Full Attack', label: 'Target declared a Full Attack', values: [1] },
    { id: 'other', label: 'Other', choices: [[1, '+1'], [2, '+2']] }
  ],
  defense: [
    { id: 'concealment', label: 'Concealment', choices: [[1, 'Partially concealed (+1)'], [2, 'Mostly concealed (+2)']] },
    { id: 'range', label: 'Range', choices: [[1, 'Long range (+1)'], [2, 'Extreme range (+2)']] },
    { id: 'moved', short: 'Move & Attack', label: 'Attacker moved before attacking', values: [1] },
    { id: 'proneRanged', short: 'Prone vs. ranged', label: 'You are prone (ranged attack)', values: [1] },
    { id: 'other', label: 'Other', choices: [[1, '+1'], [2, '+2']] }
  ]
};

/** Collapsed checklist of the Benefits that favor this side. */
function huBenefitChecklist(side, actorType = '') {
  const list = actorType === 'hazard' && side === 'attack'
    ? HU_BENEFITS[side].filter(b => b.id === 'other') : HU_BENEFITS[side];
  const rows = list.map(b => {
    if (b.values) {
      return `<label class="hu-benefit-row"><input type="checkbox" name="hub_${b.id}" data-value="${b.values[0]}" data-label="${huEsc(b.label)}" /> ` +
        `${b.label} (+${b.values[0]})</label>`;
    }
    return `<div class="hu-benefit-row hu-benefit-choice"><span>${b.label}:</span>` +
      `<select name="hub_${b.id}" data-label="${huEsc(b.label)}"><option value="0">&mdash;</option>` +
      b.choices.map(([v, t]) => `<option value="${v}">${t}</option>`).join('') + `</select></div>`;
  }).join('');
  const who = side === 'attack' ? 'favor your attack' : 'favor your defense';
  return `<details class="hu-roll-benefits">
      <summary>Benefits that ${who}: <span class="hu-benefit-sum">none</span></summary>
      <div class="hu-benefit-auto"></div>
      ${rows}
      <p class="hu-benefit-hint">Tick only what favors you. ${side === 'attack'
        ? 'The defender ticks theirs when they click Defend; the defense card nets the two (max +2).'
        : 'The defense card nets these against the attacker\'s (max +2).'} Resistance Reduction and Enhanced Effect aren't Benefits.</p>
    </details>`;
}

/** Benefits ticked in a form, plus any the chosen maneuver grants. */
function huReadBenefits(form, side, maneuverId) {
  const list = [];
  if (side === 'attack' && maneuverId === 'fullAttack') list.push({ label: 'Full Attack', value: 1 });
  if (side === 'defense' && maneuverId === 'fullDefense') list.push({ label: 'Full Defense', value: 1 });
  for (const b of HU_BENEFITS[side]) {
    const el = form.find(`[name="hub_${b.id}"]`);
    if (!el.length) continue;
    if (b.values) {
      if (el.prop('checked')) list.push({ label: b.short || b.label, value: b.values[0] });
    } else {
      const v = parseInt(el.val(), 10) || 0;
      if (v > 0) list.push({ label: b.short || b.label, value: v });
    }
  }
  return list;
}

function huBenefitSum(list) { return (list || []).reduce((n, b) => n + (b.value || 0), 0); }

/** "Aim (+1), Range (+2)", or "none". */
function huBenefitText(list) {
  return list && list.length ? list.map(b => `${huEsc(b.label)} (+${b.value})`).join(', ') : 'none';
}

function huOptionSelect(name, options, selected) {
  return `<select name="${name}" style="width: 100%;">` +
    options.map(o => `<option value="${o.id}"${o.id === selected ? ' selected' : ''}>${o.label}</option>`).join('') +
    `</select>`;
}

function huEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The "Roll with" list: grouped sheet entries, a forced first choice, and Other. */
function huSourceSelect(sources, type, selectedIdx) {
  const prompt = type === 'defense' ? 'Choose what you defend with…'
    : type === 'attack' ? 'Choose what you attack with…' : 'Choose what you roll…';
  let html = `<select name="rollWith" style="width: 100%;">` +
    `<option value=""${selectedIdx === null ? ' selected' : ''}>${prompt}</option>`;
  let group = null;
  sources.forEach((s, i) => {
    if (s.group !== group) {
      if (group !== null) html += '</optgroup>';
      group = s.group;
      html += `<optgroup label="${huEsc(group)}">`;
    }
    html += `<option value="${i}"${i === selectedIdx ? ' selected' : ''}>${huEsc(s.label)} ${huEsc(s.pool)}</option>`;
  });
  if (group !== null) html += '</optgroup>';
  html += `<option value="other"${selectedIdx === 'other' ? ' selected' : ''}>Other (type the pool)</option></select>`;
  return html;
}

/**
 * Index of the entry the dialog was opened from, matched the way the sheet
 * keys its icons. The clicked row's own item settles it when two Powers (or
 * two rows of one Power) share a name and rating.
 */
function huFindSource(sources, key, pool, itemId = null, subIndex = null) {
  if (!key) return null;
  const k = huPlainName(key).toLowerCase();
  const p = String(pool || '').toUpperCase();
  const same = (s) => huPlainName(s.key).toLowerCase() === k && s.pool === p;
  const row = subIndex === null || subIndex === '' ? null : Number(subIndex);
  let idx = itemId ? sources.findIndex(s => same(s) && s.itemId === itemId && (s.subIndex ?? null) === row) : -1;
  if (idx < 0) idx = sources.findIndex(same);
  if (idx < 0) idx = sources.findIndex(s => huPlainName(s.key).toLowerCase() === k);
  return idx < 0 ? null : idx;
}

/** Map an attack maneuver to what the defender should pick under Incoming. */
function huIncomingFor(attackOptionId) {
  return ['critical', 'precision', 'tactical', 'grapple'].includes(attackOptionId) ? attackOptionId : 'standard';
}

/**
 * The roll window. One kind of roll per window: the sheet's Action, Attack
 * and Defense buttons each open their own; a dice icon asks first.
 *
 * opts: {
 *   tab        'action' | 'attack' | 'defense'
 *   pool       rating of the row it was opened from (e.g. '3D')
 *   source     that row's name; sourceType its kind (aptitude, power...)
 *   kbItemId   Power whose Knockback settings apply to an attack
 *   linked     attack details when opened from an attack card's Defend button
 * }
 */
function huOpenRollDialog(sheet, opts = {}) {
  const actorType = sheet.actor.type;
  const type = opts.tab || 'action';
  const linked = opts.linked || null;
  const sources = huRollSources(sheet.actor);
  let selectedIdx = opts.source ? huFindSource(sources, opts.source, opts.pool, opts.kbItemId, opts.kbSubIndex ?? null) : null;
  if (opts.source && selectedIdx === null) {
    // Opened from something the list doesn't carry (a Situation, say):
    // put it at the top so it's still the selection.
    sources.unshift({ group: 'This roll', label: huPlainName(opts.source), pool: opts.pool || '0D', name: opts.source, key: opts.source });
    selectedIdx = 0;
  }
  if (selectedIdx !== null && opts.kbItemId && !sources[selectedIdx].itemId) {
    sources[selectedIdx].itemId = opts.kbItemId;
    sources[selectedIdx].subIndex = opts.kbSubIndex ?? null;
  }
  const pool = selectedIdx !== null ? sources[selectedIdx].pool : (opts.pool || '0D');
  const sourceName = selectedIdx !== null ? sources[selectedIdx].name : '';

  const auto = type === 'action' && sourceName ? huAutoActionOption(sourceName) : null;
  const actionId = auto || 'standard';
  const actionOpt = huRollOption('action', actionId);

  // Dice an Action option puts in the pool field, or null to leave it alone.
  const presetPool = (o, base, name) => {
    if (!o || !o.pool) return null;
    if (o.pool === 'source') return name ? base : null;
    if (o.poolFromSource && name) return o.poolFromSource(parseInt(base, 10) || 0);
    return o.pool;
  };
  const startPool = (type === 'action' && presetPool(actionOpt, pool, sourceName)) || pool;
  const startTn = type === 'action' && actionOpt.tn !== null && actionOpt.tn !== undefined ? actionOpt.tn : 0;

  const typeLabel = { action: 'Action', attack: 'Attack', defense: 'Defense' }[type];
  const incoming = linked ? huIncomingFor(linked.optionId) : 'standard';
  const linkedNote = linked ? `<div class="hu-roll-linked">Defending against <strong>${huEsc(linked.attackerName)}</strong>` +
      (linked.sourceLabel ? ` — ${huEsc(linked.sourceLabel)}` : '') +
      `: Attack Count <strong>${linked.attackCount}</strong>` +
      (linked.optionId && linked.optionId !== 'standard' ? `, ${huRollOption('attack', linked.optionId)?.label || ''}` : '') +
      `</div>` : '';

  const panel = {
    action: `
      ${huOptionSelect('actionOpt', huRollOptions('action', actorType), actionId)}
      <p class="hu-roll-desc" data-for="action"></p>`,
    attack: `
      ${huOptionSelect('attackOpt', huRollOptions('attack', actorType), 'standard')}
      <p class="hu-roll-desc" data-for="attack"></p>
      <div class="form-group hu-sub" data-sub="critical" style="${HU_FIELD}"><label>Dice sacrificed:</label>
        <input type="number" name="sacrifice" value="1" min="0" style="${HU_INPUT}" /></div>
      <div class="form-group hu-sub" data-sub="precision" style="${HU_FIELD}"><label>Aimed at:</label>
        <select name="aimedAt"><option>Fortitude</option><option>Reaction</option><option>Mind</option><option>Composure</option></select></div>
      <div class="form-group hu-sub" data-sub="tactical"><label>Intended effect:</label>
        <input type="text" name="tacticalEffect" placeholder="e.g. knock the gun away" style="width: 100%;" /></div>
      <div class="form-group hu-sub" data-sub="multi" style="${HU_FIELD}"><label>Targets:</label>
        <input type="number" name="targets" value="2" min="1" style="${HU_INPUT}" /></div>
      ${huBenefitChecklist('attack', actorType)}`,
    defense: `
      ${huOptionSelect('defenseOpt', huRollOptions('defense', actorType), 'standard')}
      <p class="hu-roll-desc" data-for="defense"></p>
      <div class="form-group" style="display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; margin-top: 6px;">
        <label>Incoming:</label>${huOptionSelect('incomingOpt', HU_ROLL_OPTIONS.incoming, incoming)}</div>
      <div class="form-group hu-sub-in" data-sub="critical" style="${HU_FIELD}"><label>Dice the attacker sacrificed:</label>
        <input type="number" name="critSacrifice" value="${linked?.sacrifice ?? 1}" min="0" style="${HU_INPUT}" /></div>
      ${linked
        ? `<p class="hu-benefit-attacker">Attacker's Benefits: <strong>${huBenefitText(linked.benefits)}</strong></p>`
        : `<div class="form-group" style="${HU_FIELD}"><label title="Total of the Benefits the attacker claimed; the card nets them against yours">Attacker's Benefits:</label>
            <input type="number" name="attackerBenefit" value="0" min="0" style="${HU_INPUT}" /></div>`}
      ${huBenefitChecklist('defense', actorType)}`
  }[type];

  const content = `
    <form class="hu-roll-dialog" data-tab="${type}">
      ${linkedNote}
      <div class="form-group hu-roll-with"><label>${type === 'defense' ? 'Defend with' : 'Roll with'}:</label>
        ${huSourceSelect(sources, type, selectedIdx)}</div>
      <div class="hu-roll-body">
        <div class="hu-roll-fields">
          <div class="form-group" style="${HU_FIELD}"><label>Dice Pool:</label>
            <input type="text" name="pool" value="${huEsc(startPool)}" style="${HU_INPUT}" /></div>
          ${type === 'action' ? `<div class="form-group" style="${HU_FIELD}"><label>TN:</label>
            <input type="number" name="tn" value="${startTn}" style="${HU_INPUT}" /></div>` : ''}
          ${type === 'defense' ? `<div class="form-group" style="${HU_FIELD}"><label>Attack Count:</label>
            <input type="number" name="attackCount" value="${linked ? linked.attackCount : 0}" style="${HU_INPUT}" /></div>` : ''}
          <div class="form-group" style="${HU_FIELD}">
            <label title="Action Dice add; Split Action, repeated Physical/Mental Defense and drained Attributes subtract">Dice &plusmn;:</label>
            <input type="text" name="modifier" value="0D" placeholder="+/-" style="${HU_INPUT}" /></div>
          ${type === 'action' ? `<div class="form-group" style="${HU_FIELD}">
            <label title="Net the Benefits on both sides first; only the favored side enters the difference (max +2). On static checks, Benefits against you raise the TN instead.">Benefit:</label>
            <select name="benefit" style="${HU_INPUT}"><option value="0">&mdash;</option><option value="1">+1</option><option value="2">+2</option></select></div>` : ''}
          <div class="form-group"><label><input type="checkbox" name="double" /> Double Roll</label></div>
        </div>
        <div class="hu-roll-panel">${panel}</div>
      </div>
    </form>`;

  const readSpec = (form) => {
    const num = (n) => parseInt(form.find(`[name="${n}"]`).val(), 10) || 0;
    const pick = form.find('[name="rollWith"]').val();
    const src = pick !== '' && pick !== 'other' ? sources[parseInt(pick, 10)] : null;
    return {
      type,
      pool: form.find('[name="pool"]').val(),
      modifier: form.find('[name="modifier"]').val() || '0D',
      benefit: num('benefit'),
      double: form.find('[name="double"]').prop('checked'),
      tn: num('tn'),
      attackCount: num('attackCount'),
      optionId: form.find(`[name="${type}Opt"]`).val(),
      sacrifice: Math.max(0, num('sacrifice')),
      aimedAt: form.find('[name="aimedAt"]').val(),
      tacticalEffect: (form.find('[name="tacticalEffect"]').val() || '').trim(),
      targets: Math.max(1, num('targets')),
      incomingId: form.find('[name="incomingOpt"]').val(),
      critSacrifice: Math.max(0, num('critSacrifice')),
      benefits: type === 'action' ? [] : huReadBenefits(form, type, form.find(`[name="${type}Opt"]`).val()),
      attackerBenefits: linked ? (linked.benefits || [])
        : (num('attackerBenefit') > 0 ? [{ label: 'Claimed', value: num('attackerBenefit') }] : []),
      kbItemId: src ? (src.itemId || null) : (opts.kbItemId || null),
      kbSubIndex: src ? src.subIndex : (opts.kbSubIndex ?? null),
      source: src ? src.name : '',
      sourceLabel: src ? src.label : '',
      linked
    };
  };

  const dialog = new HUDialog({
    title: `${typeLabel} Roll — ${sheet.actor.name}`,
    content,
    buttons: {
      roll: {
        icon: `<i class="fas ${huDieIcon()}"></i>`,
        label: 'Roll',
        callback: async (html) => huExecuteRoll(sheet, readSpec(html.find('form.hu-roll-dialog')))
      },
      cancel: { label: 'Cancel' }
    },
    render: (html) => {
      const form = html.find('form.hu-roll-dialog');
      const app = form.closest('.app, .application, .window-app');
      const rollButton = app.find('[data-button="roll"]');
      // Let the window grow or shrink to fit whatever is showing: a longer
      // description, a maneuver's extra field, or the opened Common Benefits.
      const fit = () => { try { dialog.setPosition({ height: 'auto' }); } catch (e) { /* not rendered yet */ } };
      form.find('details').on('toggle', fit);
      const show = () => {
        const opt = huRollOption(type, form.find(`[name="${type}Opt"]`).val());
        form.find('.hu-roll-desc').text(opt ? opt.desc : '');
        const atk = form.find('[name="attackOpt"]').val();
        form.find('.hu-sub').each(function () { $(this).toggle($(this).data('sub') === atk); });
        const inc = form.find('[name="incomingOpt"]').val();
        form.find('.hu-sub-in').each(function () { $(this).toggle($(this).data('sub') === inc); });
        if (type !== 'action') {
          const list = huReadBenefits(form, type, form.find(`[name="${type}Opt"]`).val());
          const sum = huBenefitSum(list);
          form.find('.hu-benefit-sum').text(sum ? `+${sum} (${list.map(b => b.label).join(', ')})` : 'none');
          const auto = list.filter(b => b.label === 'Full Attack' || b.label === 'Full Defense');
          form.find('.hu-benefit-auto').html(auto.length
            ? `<p class="hu-benefit-row"><i class="fas fa-check"></i> ${auto[0].label} (+1), from your maneuver</p>` : '');
        }
        // Nothing rolls until something is chosen in "Roll with".
        const chosen = form.find('[name="rollWith"]').val() !== '';
        rollButton.prop('disabled', !chosen).toggleClass('hu-disabled', !chosen)
          .attr('title', chosen ? '' : 'Choose what you roll with first');
        fit();
      };
      const applyAction = (opt, base, name) => {
        if (!opt) return;
        const dice = presetPool(opt, base, name);
        if (dice) form.find('[name="pool"]').val(dice);
        if (opt.tn !== null && opt.tn !== undefined) form.find('[name="tn"]').val(opt.tn);
      };
      form.find('[name="rollWith"]').on('change', function () {
        const v = $(this).val();
        if (v !== '' && v !== 'other') {
          const s = sources[parseInt(v, 10)];
          form.find('[name="pool"]').val(s.pool);
          if (type === 'action') {
            const id = huAutoActionOption(s.name);
            if (id) {
              form.find('[name="actionOpt"]').val(id);
              applyAction(huRollOption('action', id), s.pool, s.name);
            }
          }
        }
        if (v === 'other') form.find('[name="pool"]').trigger('focus').trigger('select');
        show();
      });
      form.find('[name="actionOpt"]').on('change', function () {
        const pick = form.find('[name="rollWith"]').val();
        const s = pick !== '' && pick !== 'other' ? sources[parseInt(pick, 10)] : null;
        applyAction(huRollOption('action', $(this).val()), s ? s.pool : form.find('[name="pool"]').val(), s ? s.name : '');
        show();
      });
      form.find('[name="attackOpt"], [name="defenseOpt"], [name="incomingOpt"]').on('change', show);
      form.find('[name^="hub_"]').on('change', show);
      form.find('[name="pool"]').on('blur', function () {
        const val = $(this).val().toString().trim().toUpperCase();
        if (!val) { $(this).val('0D'); return; }
        const m = val.match(/^(\d+)[dD]?$/);
        if (m) $(this).val(m[1] + 'D');
      });
      form.find('[name="modifier"]').on('blur', function () {
        const val = $(this).val().toString().trim().toUpperCase();
        if (!val) { $(this).val('0D'); return; }
        const m = val.match(/^([+-]?\d+)[dD]?$/);
        if (m) $(this).val(parseInt(m[1], 10) + 'D');
      });
      show();
    },
    default: 'roll'
  }, { width: 560, height: 'auto', classes: ['dialog', 'hu-roll-window'] });
  dialog.render(true);
}

/* ------------------------------------ */
/* Defend From an Attack Card           */
/* ------------------------------------ */

/**
 * Who clicks Defend decides who defends: the GM's selected token, otherwise
 * the player's selected token or assigned character.
 */
function huDefenderActor() {
  const token = canvas?.tokens?.controlled?.[0];
  if (token?.actor) return token.actor;
  return game.user?.character || null;
}

function huDefendFromMessage(message) {
  const data = message.getFlag?.('heroes-unbound-d10', 'attack');
  if (!data) return;
  const actor = huDefenderActor();
  if (!actor) {
    ui.notifications?.warn('Select the defending token first (or assign yourself a character).');
    return;
  }
  if (!actor.isOwner) {
    ui.notifications?.warn(`You don't control ${actor.name}.`);
    return;
  }
  huOpenRollDialog(actor.sheet, { tab: 'defense', linked: data });
}

/* ------------------------------------ */
/* Roll Engine                          */
/* ------------------------------------ */

/** Roll a pool (with an optional Double Roll) and return dice text. */
async function huRollPool(sheet, dice, double, suffix = '') {
  if (dice <= 0) {
    return { roll: await new Roll('0').evaluate(), result: 0, lines: [], zero: true };
  }
  const roll = await new Roll(`${dice}d${huDieSize()}`).evaluate();
  let best = roll, result = sheet._countSuccesses(roll);
  if (!double) return { roll, result, lines: [`[${sheet._formatDice(roll)}]${suffix}`], zero: false, double: false };
  // Double Roll: show both rolls with their successes, then what's kept.
  const roll2 = await new Roll(`${dice}d${huDieSize()}`).evaluate();
  const r2 = sheet._countSuccesses(roll2);
  const lines = [
    `Roll 1: [${sheet._formatDice(roll)}] → ${huPlural(result, 'success', 'successes')}`,
    `Roll 2: [${sheet._formatDice(roll2)}] → ${huPlural(r2, 'success', 'successes')}`
  ];
  if (r2 > result) { best = roll2; result = r2; }
  lines.push(`<em>Double Roll: keeping ${result}</em>`);
  return { roll: best, result, lines, zero: false, double: true };
}

/** Show a secondary roll (bonus dice) with Dice So Nice, if it's installed. */
async function huShowRoll(roll) {
  if (game.dice3d?.showForRoll) {
    try { await game.dice3d.showForRoll(roll, game.user, true); } catch (e) { /* cosmetic */ }
  }
}

/**
 * Roll whatever the dialog describes and post one chat card that says what
 * happens. spec comes from huOpenRollDialog's readSpec.
 */
async function huExecuteRoll(sheet, spec) {
  const type = spec.type;
  const opt = huRollOption(type, spec.optionId) || huRollOption(type, 'standard');
  const base = sheet._parseDiceString(spec.pool);
  let adjust = sheet._parseModifierString(spec.modifier);
  const notes = [];

  // A kinetic Hazard's Knockback comes from the Hazard itself.
  if (type === 'attack' && sheet.actor.type === 'hazard') spec.kbItemId = '__hazard';
  if (type === 'attack' && opt.id === 'critical' && spec.sacrifice > 0) {
    adjust -= spec.sacrifice;
    notes.push(`${spec.sacrifice}D sacrificed for a Critical Strike.`);
  }
  if (type === 'attack' && opt.id === 'multi' && spec.targets > 1) {
    adjust -= (spec.targets - 1);
    notes.push(`${spec.targets} targets: &minus;${spec.targets - 1}D to every attack. Roll once per target.`);
  }
  const dice = base + adjust;

  const title = { action: 'Action Roll', attack: 'Attack Roll', defense: 'Defense Roll' }[type];
  let flavor = `<div class="hu-chat hu-chat-${type}"><h3>${title}</h3>`;
  if (opt.id !== 'standard') flavor += `<p class="hu-chat-sub">${opt.label}</p>`;
  if (spec.sourceLabel) flavor += `<p class="hu-chat-with">${huEsc(spec.sourceLabel)}</p>`;
  if (type === 'defense' && spec.linked) {
    const l = spec.linked;
    flavor += `<p class="hu-chat-vs">vs ${huEsc(l.attackerName)}${l.sourceLabel ? ' — ' + huEsc(l.sourceLabel) : ''}</p>`;
  }
  for (const n of notes) flavor += `<p>${n}</p>`;

  const suffix = type === 'action' && spec.tn > 0 ? ` vs TN ${spec.tn}`
    : '';
  const rolled = await huRollPool(sheet, dice, spec.double, suffix);
  if (rolled.zero) {
    flavor += `<p>Pool: ${huPoolText(base, adjust)} &mdash; a pool at 0D or below can't be rolled. 0 successes.</p>`;
  } else {
    if (rolled.double) {
      flavor += `<p>Rolled ${huPoolText(base, adjust)} twice:</p>`;
      for (const l of rolled.lines) flavor += `<p>${l}</p>`;
    } else {
      flavor += `<p>Rolled ${huPoolText(base, adjust)}: ${rolled.lines[0]}</p>`;
    }
  }
  let total = rolled.result;
  if (spec.benefit > 0) {
    flavor += `<p>${huPlural(total, 'success', 'successes')} + ${huBenefitLabel(spec.benefit)}</p>`;
    total += spec.benefit;
  }

  const solo = sheet.actor.type === 'crowd';
  const message = { speaker: ChatMessage.getSpeaker({ actor: sheet.actor }) };
  if (type === 'action') flavor += huActionCard(opt, spec, total, base, solo);
  else if (type === 'attack') {
    flavor += huAttackCard(sheet, opt, spec, total, rolled);
    message.flags = { 'heroes-unbound-d10': { attack: {
      attackCount: total,
      optionId: opt.id,
      sacrifice: opt.id === 'critical' ? spec.sacrifice : 0,
      aimedAt: opt.id === 'precision' ? spec.aimedAt : '',
      tacticalEffect: opt.id === 'tactical' ? spec.tacticalEffect : '',
      kbItemId: spec.kbItemId || null,
      kbSubIndex: spec.kbSubIndex ?? null,
      actorUuid: sheet.actor.uuid || null,
      attackerName: sheet.actor.name,
      sourceLabel: spec.sourceLabel || '',
      benefits: spec.benefits || [],
      dice: (rolled.roll.terms?.[0]?.results || []).map(r => r.result)
    } } };
  } else flavor += await huDefenseCard(sheet, opt, spec, total, solo);

  rolled.roll.toMessage({ ...message, flavor: flavor + '</div>' });
}

function huActionCard(opt, spec, total, base, solo) {
  const tn = spec.tn;
  const margin = total - tn;
  const success = tn <= 0 || total >= tn;
  const level = tn > 0 ? huLevelFromMargin(margin) : 0;
  let out = '';
  if (tn > 0) {
    out += `<p>Count: <strong>${total}</strong> vs TN: <strong>${tn}</strong> (Margin: ${margin >= 0 ? '+' : ''}${margin})</p>`;
    out += success
      ? `<p><strong class="hu-success">✓ Success Level: ${level} (${HU_LEVEL_NAMES[level]})</strong></p>`
      : `<p><strong class="hu-failure">✗ FAILURE</strong></p>`;
  } else {
    out += `<p><strong class="hu-callout">Success Total: ${total}</strong></p>`;
  }
  const text = opt.outcome({ total, tn, success, level, margin, rating: base, source: spec.source, solo });
  if (text) out += `<div class="hu-outcome">${text}</div>`;
  return out;
}

const HU_DEFEND_BUTTON = `<button type="button" class="hu-defend-btn"><i class="fas fa-shield-alt"></i> Defend</button>`;

function huAttackCard(sheet, opt, spec, total, rolled) {
  const claimed = spec.benefits || [];
  let out = `<p><strong class="hu-callout">Attack Count: ${total}</strong>${claimed.length ? ' <span class="hu-before">before Benefits</span>' : ''}</p>`;
  if (claimed.length) {
    out += `<p class="hu-benefit-line">Claimed: ${huBenefitText(claimed)}. Netted against the defender's on the defense card.</p>`;
  }
  const kbItem = huKbSource(sheet.actor, spec.kbItemId, spec.kbSubIndex);
  if (sheet.actor.type === 'hazard') {
    out += huNote('<strong>One roll against everyone exposed.</strong> Each target defends separately: select your token and click Defend.');
  }

  if (opt.id === 'critical' && spec.sacrifice > 0) {
    out += `<div class="hu-outcome">` +
      huNote(`If it hits, the defense card rolls ${spec.sacrifice * 2}D bonus dice and adds their successes before counting consequences${kbItem?.system?.knockback ? ', and checks Knockback' : ''}.`) +
      `</div>`;
  } else if (opt.id === 'precision') {
    out += `<div class="hu-outcome">` + huOutcome(`Aimed at ${huEsc(spec.aimedAt)}.`) +
      huNote(`If it hits, it inflicts one fewer consequence, and all of them go to ${huEsc(spec.aimedAt)}.`) + `</div>`;
  } else if (opt.id === 'tactical') {
    out += `<div class="hu-outcome">` + huOutcome(spec.tacticalEffect ? `Intended effect: ${huEsc(spec.tacticalEffect)}.` : 'Tactical Strike.') +
      huNote('No consequences: if it hits, the target\'s opposition gains a Benefit instead. The GM decides how the effect plays out.') + `</div>`;
  } else if (opt.id === 'grapple') {
    out += `<div class="hu-outcome">` + huNote('If it hits, the target is held; each Success Level above Basic also inflicts one consequence.') + `</div>`;
  } else if (opt.id === 'fullAttack') {
    out += `<div class="hu-outcome">` + huNote('Until the start of your next Panel: +1 on your attacks, and opponents gain +1 against your defenses.') + `</div>`;
  }

  // Knockback uses the final total. With Benefits claimed, that total
  // depends on the defender's Benefits, so the defense card works it out.
  if (!['critical', 'tactical', 'grapple'].includes(opt.id)) {
    if (!claimed.length) out += huKnockbackBlock(kbItem, total, rolled.roll);
    else if (kbItem?.system?.knockback && huMaxFaceCount(rolled.roll)) {
      out += `<p class="hu-kb"><strong>Knockback:</strong> possible; the defense card works out the distance once Benefits are netted.</p>`;
    }
  }
  out += `<div class="hu-defend-row">${HU_DEFEND_BUTTON}<span>Select your token first.</span></div>`;
  return out;
}

async function huDefenseCard(sheet, opt, spec, rawTotal, solo) {
  const linked = spec.linked;
  const inc = spec.incomingId || 'standard';
  const who = opt.id === 'defendOther' ? 'your ally' : (solo ? 'the target' : 'you');
  let out = '';

  // Net the two sides' Benefits, cap at +2, and add it to the favored side.
  const atkList = spec.attackerBenefits || [];
  const defList = spec.benefits || [];
  const atkSum = huBenefitSum(atkList), defSum = huBenefitSum(defList);
  const raw = atkSum - defSum;
  const net = Math.max(-2, Math.min(2, raw));
  const attack = spec.attackCount + Math.max(net, 0);
  const total = rawTotal + Math.max(-net, 0);
  if (atkSum || defSum) {
    const names = (list) => list.length
      ? list.map(b => huEsc(b.label) + (b.value > 1 ? ` (+${b.value})` : '')).join(', ') : 'none';
    const result = net > 0 ? `Attacker +${net}` : net < 0 ? `Defender +${-net}` : 'they cancel out';
    out += `<div class="hu-benefit-block">` +
      `<div><strong>Attacker</strong> +${atkSum}: ${names(atkList)}</div>` +
      `<div><strong>Defender</strong> +${defSum}: ${names(defList)}</div>` +
      `<div class="hu-benefit-net">Net: ${result}${Math.abs(raw) > 2 ? ' (capped at +2)' : ''}</div>` +
      `</div>`;
  }
  const plus = (n, b) => (b > 0 ? ` (${n} + ${b})` : '');
  out += `<p>Defense Count: <strong>${total}</strong>${plus(rawTotal, Math.max(-net, 0))} vs Attack Count: <strong>${attack}</strong>${plus(spec.attackCount, Math.max(net, 0))}</p>`;
  if (total === attack) out += `<p class="hu-tie-note">A tie hits: the defense has to beat the attack.</p>`;

  // Knockback here, when it depends on the netted total (Benefits claimed)
  // or on bonus dice (Critical Strike). Counts the attack's own dice too.
  const kbHere = (full, extraResults = []) => {
    if (!linked?.kbItemId || !linked.actorUuid || typeof fromUuidSync !== 'function') return '';
    const attacker = fromUuidSync(linked.actorUuid);
    const item = huKbSource(attacker, linked.kbItemId, linked.kbSubIndex);
    const results = [...(linked.dice || []), ...extraResults].map(r => ({ result: r }));
    return huKnockbackBlock(item, full, { terms: [{ results }] });
  };
  if (inc !== 'standard') out += `<p class="hu-chat-sub">Incoming: ${huRollOption('incoming', inc).label}</p>`;

  const margin = attack - total;
  if (margin < 0) {
    out += `<p><strong class="hu-success">✓ DEFENDED — No effect</strong></p>`;
    if (opt.id === 'fullDefense') out += huNote('Full Defense: +1 on your defenses until the start of your next Panel.');
    return out;
  }

  const knockout = solo
    ? 'rating reduced to 0D; out of the fight'
    : (opt.id === 'defendOther' ? 'all of your ally\'s Resistances reduced to 0D; they are incapacitated' : 'all Resistances reduced to 0D; target incapacitated');
  const hitLine = (cons) => `<p><strong class="hu-failure">✗ HIT — ${huPlural(cons, 'Consequence', 'Consequences')}${opt.id === 'defendOther' ? ' to your ally' : ''}</strong></p>`;
  // Hazards lose 1D per consequence and dissipate at 0D (p.94).
  const isHazard = sheet.actor.type === 'hazard';
  const hzNow = isHazard ? sheet._parseDiceString(sheet.actor.system?.rating?.current || '0D') : 0;
  const hazardHit = (cons) => {
    const left = hzNow - cons;
    return hitLine(cons) + huOutcome(left > 0
      ? `The Hazard loses ${cons}D: ${hzNow}D → ${left}D.`
      : `The Hazard loses ${cons}D (${hzNow}D → 0D) and dissipates.`);
  };

  if (inc === 'critical') {
    // The attack hit, so now the bonus dice are rolled, in the open.
    const n = spec.critSacrifice * 2;
    let bonus = 0, bonusRoll = null;
    if (n > 0) {
      bonusRoll = await new Roll(`${n}d${huDieSize()}`).evaluate();
      await huShowRoll(bonusRoll);
      bonus = sheet._countSuccesses(bonusRoll);
      out += `<p>Critical Strike bonus dice (${n}D): [${sheet._formatDice(bonusRoll)}] &rarr; +${bonus}</p>`;
    }
    const full = attack + bonus;
    out += `<p>${attack} + ${bonus} bonus = <strong>${full}</strong> for consequences.</p>`;
    const m = full - total;
    if (isHazard) out += hazardHit(m + 1);
    else if (m >= 5) out += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — ${knockout}</strong></p>`;
    else out += hitLine(m + 1);
    // Knockback counts the attack's dice and the bonus dice together.
    out += kbHere(full, (bonusRoll?.terms?.[0]?.results || []).map(r => r.result));
  } else if (inc === 'precision') {
    const cons = margin >= 5 ? 5 : margin;
    const where = linked?.aimedAt || 'the Resistance the attacker declared';
    if (cons <= 0) out += `<p><strong class="hu-callout">HIT — but a Basic Precision Strike inflicts no consequences</strong></p>`;
    else {
      out += isHazard ? hazardHit(cons) : hitLine(cons) + huNote(`All of them go to ${huEsc(where)}.`);
      if (atkSum) out += kbHere(attack);
    }
  } else if (inc === 'tactical') {
    const level = huLevelFromMargin(margin);
    out += `<p><strong class="hu-failure">✗ TACTICAL STRIKE LANDS — Success Level ${level} (${HU_LEVEL_NAMES[level]})</strong></p>`;
    if (linked?.tacticalEffect) out += huOutcome(`Intended effect: ${huEsc(linked.tacticalEffect)}.`);
    out += huNote(`No consequences. Instead, ${who === 'you' ? 'your' : who + '\'s'} opposition gains a Minor Benefit (+1) until the end of ${who === 'you' ? 'your' : 'their'} next Panel.` +
      (level > 1 ? ` The attacker makes ${huPlural(level - 1, 'more choice', 'more choices')}: upgrade it to Major (+2) once, and/or add one Panel per choice.` : '') +
      ' The GM decides how the declared effect plays out.');
    out += huNote(`<strong>Keep track:</strong> while it lasts, tick Other +${level > 1 ? '1 or +2' : '1'} on rolls against ${who === 'you' ? 'you' : who === 'your ally' ? 'your ally' : 'the target'}.`);
  } else if (inc === 'grapple') {
    const level = huLevelFromMargin(margin);
    const cons = level - 1;
    out += `<p><strong class="hu-failure">✗ GRAPPLED — ${who === 'you' ? 'you are' : who + ' is'} held</strong></p>`;
    out += huNote('Movement and freedom of action are restricted; Powers whose Fictional Elements work around the hold still work. The GM rules on the details.' +
      (cons > 0 ? ` The hold also inflicts ${huPlural(cons, 'consequence', 'consequences')}.` : '') +
      ` To break free, spend a Dynamic Action on Escape a Grapple against TN ${attack}.`);
  } else {
    if (isHazard) out += hazardHit(margin + 1);
    else if (margin >= 5) out += `<p><strong class="hu-failure">✗ BEAT THE DEFENSE BY 5+ — ${knockout}</strong></p>`;
    else out += hitLine(margin + 1);
    if (atkSum && !isHazard) out += kbHere(attack);
  }
  return out;
}




// Defend buttons on attack cards. renderChatMessageHTML hands over a plain
// element in v13 and v14.
Hooks.on('renderChatMessageHTML', (message, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  root?.querySelectorAll?.('.hu-defend-btn').forEach(btn => {
    btn.addEventListener('click', (ev) => { ev.preventDefault(); huDefendFromMessage(message); });
  });
});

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
    hint: 'Retired in 9.49.0: item editors and classic sheets now use one fixed look. Kept registered so stored values still read.',
    scope: 'client',
    config: false,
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
    hint: 'Retired in 9.49.0 with the Color Theme.',
    scope: 'client',
    config: false,
    type: Boolean,
    default: false,
    onChange: () => {
      for (const app of Object.values(ui.windows)) if (app?.actor || app?.item) app.render(false);
    }
  });

  // The Custom Theme menu was retired with the Color Theme in 9.49.0.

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

  // Register sheet applications. Since 9.50.0 the Comic Page sheets are the
  // only actor sheets. The classic sheet classes stay in this file because the
  // Comic Page sheets extend them (rolls, drag and drop, edit mode, printing).
  HUActors.unregisterSheet('core', HUActorSheet);
  HUActors.registerSheet('heroes-unbound-d10', HeroComicSheet, {
    types: ['hero'],
    makeDefault: true,
    label: 'HUD10.Sheet.HeroComic'
  });
  HUActors.registerSheet('heroes-unbound-d10', CrowdComicSheet, {
    types: ['crowd'],
    makeDefault: true,
    label: 'HUD10.Sheet.CrowdComic'
  });
  HUActors.registerSheet('heroes-unbound-d10', HazardComicSheet, {
    types: ['hazard'],
    makeDefault: true,
    label: 'HUD10.Sheet.HazardComic'
  });
  HUActors.registerSheet('heroes-unbound-d10', BaseComicSheet, {
    types: ['baseops'],
    makeDefault: true,
    label: 'HUD10.Sheet.BaseComic'
  });
  HUActors.registerSheet('heroes-unbound-d10', VehicleComicSheet, {
    types: ['vehicle'],
    makeDefault: true,
    label: 'HUD10.Sheet.VehicleComic'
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
      if (power) {
        const uses = Array.isArray(power.system.uses) ? power.system.uses : [];
        return { power, remaining: uses.filter(u => !u).length, uses, subIndex: null };
      }
      // A Super Speed Sub-Power (a speedster form, say) with use boxes.
      for (const p of actor.items.filter(i => i.type === 'power')) {
        const rows = p.system?.subPowers || [];
        const i = rows.findIndex(r => r.hasUses && /super\s*speed/i.test(r.name || '') && huRowIsActive(p, r));
        if (i >= 0) {
          const uses = huSubUses(rows[i]);
          return { power: p, remaining: uses.filter(u => !u).length, uses, subIndex: i };
        }
      }
      return null;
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
    if (speed.subIndex === null) await speed.power.update({ 'system.uses': uses });
    else {
      const rows = (speed.power.system.subPowers || []).map(r => ({ ...r }));
      rows[speed.subIndex].uses = uses;
      await speed.power.update({ 'system.subPowers': rows });
    }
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
  // Shared pieces of the Comic Page Base and Vehicle sheets, used as
  // partials by their full path.
  return huLoadTemplates([
    'systems/heroes-unbound-d10/templates/sheets/actor/parts/hcp-distinctions.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/parts/hcp-powers.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/parts/hcp-footer.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/parts/hcp-qualities.hbs'
  ]);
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

  // Multiform and Omni-Power ratings are budgets, so they get no dice icon.
  Handlebars.registerHelper('huRollablePower', function(name) {
    return huIsRollablePower(name);
  });

  // Situations that are rolled (Unluck, Enrage, Dependence, Susceptibility,
  // Side Effect) get a quick-roll icon on the hero sheet.
  Handlebars.registerHelper('huRollableSituation', function(name) {
    return huIsRollableSituation(name);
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
      if (itemData.type === 'power') {
        // Description plus the Sub-Powers table, drawn as forms and rows.
        itemData.system.parsedDescription = huPowerDescriptionHtml(itemData.system, itemData._id, 'power', { name: itemData.name, activeForm: itemData.flags?.['heroes-unbound-d10']?.activeForm, omniActive: itemData.flags?.['heroes-unbound-d10']?.omniActive });
      } else if (itemData.system.description) {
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

    // Rulebook checks for the build, listed under the balance row.
    context.buildWarnings = huBuildWarnings(context, context.balanceLedger);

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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    // Typed HTML shows as text, never as markup.
    text = huEsc(text);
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
        let headHtml = this._inlineMarkdown(headMatch[1]);
        let headClass = 'pdf-mf-form-head';
        if (source === 'situation') {
          // A Situation nested in a Dependent NPC reads like a top-level one:
          // name in bold, the (Type) in regular weight. Its dice stay inline,
          // in regular weight after the type, so they read as part of the
          // Dependent NPC's total rather than as a rating of their own.
          let dice = '';
          headHtml = headHtml.replace(/\s+(\d+\s*D)\s*$/i, (m, d) => { dice = d.replace(/\s+/g, ''); return ''; });
          headHtml = headHtml.replace(/(\([^)]*\))/g, '<span class="item-name-regular">$1</span>');
          if (dice) headHtml += ` <span class="item-name-regular hu-nest-dice">${dice}</span>`;
          headHtml = `<span class="hu-nest-name">${headHtml}</span>`;
          headClass += ' hu-nest-head';
        }
        html += `<div class="pdf-mf-form"><div class="${headClass}">${headHtml}</div>`;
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

  /**
   * Extra movement modes listed under Run: system.moves, an array of
   * { label, value } typed by hand (Fly, Swim, Swing...). Run itself stays
   * in system.movement.
   */
  _moveDialog(title, move, onSave) {
    const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    new HUDialog({
      title,
      content: `<form>
        <div class="form-group"><label>Type</label><input type="text" name="label" value="${esc(move.label)}" placeholder="e.g. Fly, Swim, Swing" autofocus></div>
        <div class="form-group"><label>Speed</label><input type="text" name="value" value="${esc(move.value)}" placeholder="e.g. 160kph / 15 hexes"></div>
      </form>`,
      buttons: {
        save: { icon: '<i class="fas fa-check"></i>', label: 'Save', callback: html => {
          const label = html.find('[name="label"]').val().trim();
          const value = html.find('[name="value"]').val().trim();
          if (label || value) onSave({ label, value });
        }},
        cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' }
      },
      default: 'save'
    }).render(true);
  }

  _getMoves() {
    const m = this.actor.system.moves;
    return Array.isArray(m) ? foundry.utils.deepClone(m) : [];
  }

  async _onAddMove(event) {
    event.preventDefault();
    this._moveDialog('Add Movement', {}, move => {
      const moves = this._getMoves();
      moves.push(move);
      this.actor.update({ 'system.moves': moves });
    });
  }

  async _onEditMove(event) {
    event.preventDefault();
    const index = Number(event.currentTarget.dataset.index);
    const moves = this._getMoves();
    if (!moves[index]) return;
    this._moveDialog('Edit Movement', moves[index], move => {
      moves[index] = move;
      this.actor.update({ 'system.moves': moves });
    });
  }

  async _onDeleteMove(event) {
    event.preventDefault();
    const index = Number(event.currentTarget.dataset.index);
    const moves = this._getMoves();
    if (!moves[index]) return;
    moves.splice(index, 1);
    await this.actor.update({ 'system.moves': moves });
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
    // Extra movement modes under Run (Fly, Swim, Swing...)
    html.find('[data-action="addMove"]').click(this._onAddMove.bind(this));
    html.find('[data-action="editMove"]').click(this._onEditMove.bind(this));
    html.find('[data-action="deleteMove"]').click(this._onDeleteMove.bind(this));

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
    const key = element.dataset.key || '';
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    huQuickRoll(this, { pool: value, kbItemId, kbSubIndex: element.dataset.subIndex ?? null, source: key, sourceType: element.dataset.source || '' });
  }

  /** Inline style the sheet window takes while printing. */
  _printSheetCss() {
    return 'position: static !important; width: 8in !important; max-width: 8in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: scale(0.95) !important; transform-origin: top center !important;';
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
    sheet.style.cssText = this._printSheetCss();
    
    // Print, with the window isolated from the rest of Foundry's page.
    const undoIsolate = huPrintIsolate(windowApp || sheet);
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      undoIsolate();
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

  async _onRollAttack(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'attack' });
  }

  async _onRollAction(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'action' });
  }

  async _onRollDefense(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'defense' });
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

/**
 * Comic Page hero sheet (experimental). Same behaviour as HeroSheet — every
 * control keeps its data-action hook, so all listeners are inherited — with
 * the layout of the printed comic-page sheet. Registered alongside HeroSheet,
 * not as the default: pick it per actor from the sheet configuration menu.
 */
/**
 * Themes made for the Comic Page sheets, in the order the picker lists them.
 * The first is the default: an actor with no comicTheme flag gets it. Ids are
 * stored on actors, so existing ones keep their ids when renamed.
 */
const HCP_THEMES = {
  default: 'Default',
  golden: 'Golden Age (Pulp)',
  'golden-war': 'Golden Age (War)',
  silver: 'Silver Age (Standard)',
  'silver-cosmic': 'Silver Age (Cosmic)',
  bronze: 'Bronze Age (Street Level)',
  'bronze-cosmic': 'Bronze Age (Cosmic)',
  noir: 'Noir',
  modern: 'Modern (Global Defenders)',
  deco: 'Art Deco',
  tropical: 'Tropical Modern',
  gothic: 'Gothic',
  atomic: 'Atomic Age',
  saturday: 'Saturday Morning',
  cyber: 'Cyberpunk / Near Future'
};
const HCP_DEFAULT_THEME = 'default';

function hcpThemeOf(actor) {
  const t = actor?.getFlag?.('heroes-unbound-d10', 'comicTheme');
  return HCP_THEMES[t] ? t : HCP_DEFAULT_THEME;
}

async function hcpPromptTheme(actor) {
  const current = hcpThemeOf(actor);
  const options = Object.entries(HCP_THEMES).map(([id, label]) =>
    `<option value="${id}"${id === current ? ' selected' : ''}>${label}</option>`).join('');
  const picked = await HUDialog.prompt({
    title: `Comic Page Theme \u2014 ${actor.name}`,
    content: `<form><div class="form-group">
        <label>Theme for this sheet</label>
        <div class="form-fields"><select name="comicTheme">${options}</select></div>
        <p class="notes">Stored on the actor. These themes are made for the Comic Page sheet; the classic sheet keeps its own.</p>
      </div></form>`,
    label: 'Apply',
    callback: html => html.find('[name="comicTheme"]').val(),
    rejectClose: false
  });
  if (!picked) return;
  if (picked === HCP_DEFAULT_THEME) await actor.unsetFlag('heroes-unbound-d10', 'comicTheme');
  else await actor.setFlag('heroes-unbound-d10', 'comicTheme', picked);
}

/** Swap the classic theme picker for the Comic Page one in a title bar. */
function hcpThemeButtons(sheet, buttons) {
  const theme = buttons.find(b => b.class === 'hu-sheet-theme');
  if (theme) theme.onclick = () => hcpPromptTheme(sheet.actor);
  return buttons;
}

/** Put the actor's Comic Page theme class on the sheet window. */
function hcpApplyTheme(sheet) {
  const el = sheet.element;
  if (!el?.length) return;
  Object.keys(HCP_THEMES).forEach(t => el.removeClass(`hcp-theme-${t}`));
  el.addClass(`hcp-theme-${hcpThemeOf(sheet.actor)}`);
}

/**
 * Export to PDF for the Comic Page Base and Vehicle sheets: 7.5in, unscaled,
 * so the browser can centre it on a Letter page (see HeroComicSheet).
 */
/**
 * Isolate one sheet window for printing. Foundry's page around the window
 * (its body layout and the other things on it) can push a centred sheet off
 * to one side on paper, so while printing everything outside the window's own
 * chain of parents is hidden and that chain is made plain blocks. Returns the
 * function that undoes it.
 */
function huPrintIsolate(win) {
  if (!win) return () => {};
  const path = [];
  for (let el = win; el && el !== document.body && el !== document.documentElement; el = el.parentElement) path.push(el);
  path.forEach(el => el.classList.add('hu-print-path'));
  win.classList.add('hu-print-target');
  document.documentElement.classList.add('hu-printing');
  return () => {
    path.forEach(el => el.classList.remove('hu-print-path'));
    win.classList.remove('hu-print-target');
    document.documentElement.classList.remove('hu-printing');
  };
}

function hcpPrintSheet(sheet, event) {
  event?.preventDefault?.();
  const win = sheet.element[0];
  const content = win?.querySelector('.window-content');
  const winStyle = win?.getAttribute('style') || '';
  const contentStyle = content?.getAttribute('style') || '';
  if (content) content.style.cssText = 'position: static !important; width: 100% !important; max-width: none !important; left: 0 !important; margin: 0 !important; padding: 0 !important; transform: none !important; height: auto !important; max-height: none !important; overflow: visible !important;';
  if (win) win.style.cssText = 'position: static !important; width: 7.5in !important; max-width: 7.5in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: none !important;';
  const undoIsolate = huPrintIsolate(win);
  window.print();
  setTimeout(() => {
    undoIsolate();
    if (win) win.setAttribute('style', winStyle);
    if (content) content.setAttribute('style', contentStyle);
  }, 100);
}

/**
 * Comic Page text boxes that size themselves to their text: Anchoring
 * Statements, the name fields (Real Name, Team Name, Owner...), Connected To
 * and Areas & Spread. They re-fit when typed in, when the window's width
 * changes, and once web fonts have loaded: a box measured with a fallback
 * font before the theme's font arrives can come out a line short.
 * Name fields stay one logical line: Enter finishes editing instead of
 * adding a line break.
 */
function hcpFitTextareas(sheet, html) {
  const areas = html.find('textarea.hcp-fit, textarea.hu-autogrow').toArray();
  if (!areas.length) return;
  const fit = el => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; };
  const fitAll = () => areas.forEach(fit);
  areas.forEach(el => {
    fit(el);
    el.addEventListener('input', () => fit(el));
  });
  html.find('textarea.hcp-oneline').on('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); }
  });
  document.fonts?.ready?.then(fitAll);
  sheet._hcpResize?.disconnect();
  const form = html.closest('form.hcp')[0] || html.find('form.hcp')[0] || html[0];
  if (form && typeof ResizeObserver !== 'undefined') {
    let lastWidth = form.clientWidth;
    sheet._hcpResize = new ResizeObserver(() => {
      if (form.clientWidth === lastWidth) return;
      lastWidth = form.clientWidth;
      fitAll();
    });
    sheet._hcpResize.observe(form);
  }
}

/** Resistance rows for the Comic Page Base/Vehicle templates. */
function hcpResistanceRows(system, keys) {
  return keys.map(key => {
    const r = system?.resistances?.[key] || {};
    return { key, label: key.toUpperCase(), title: key.charAt(0).toUpperCase() + key.slice(1), max: r.max ?? '', current: r.current ?? '' };
  });
}

class HeroComicSheet extends HeroSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'hero', 'hcp-sheet'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/hero-comic-sheet.hbs',
      width: 820,
      height: 900
    });
  }

  /**
   * Print at 7.5in, unscaled: narrower than Letter's printable width, so the
   * browser can centre it (the classic 8in sheet overflows the printable
   * area and is pinned to the left margin).
   */
  _printSheetCss() {
    return 'position: static !important; width: 7.5in !important; max-width: 7.5in !important; height: auto !important; max-height: none !important; overflow: visible !important; margin-left: auto !important; margin-right: auto !important; float: none !important; left: auto !important; right: auto !important; transform: none !important;';
  }

  /** The Theme button opens the Comic Page themes instead of the classic list. */
  _getHeaderButtons() {
    return hcpThemeButtons(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    hcpApplyTheme(this);
  }

  activateListeners(html) {
    super.activateListeners(html);
    hcpFitTextareas(this, html);
  }

  async close(options) {
    this._hcpResize?.disconnect();
    this._hcpResize = null;
    return super.close(options);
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
    const key = element.dataset.key || '';
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    huQuickRoll(this, { pool: value, kbItemId, kbSubIndex: element.dataset.subIndex ?? null, source: key, sourceType: element.dataset.source || '' });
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
    
    // Print, with the window isolated from the rest of Foundry's page.
    const undoIsolate = huPrintIsolate(windowApp || sheet);
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      undoIsolate();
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

  async _onRollAttack(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'attack' });
  }

  async _onRollAction(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'action' });
  }

  async _onRollDefense(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'defense' });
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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    
    // Typed HTML shows as text; then markdown-style formatting becomes HTML
    return huEsc(text)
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
/* Hazard Sheet                         */
/* ------------------------------------ */

/**
 * Hazards (pp.92–94) reuse the Solo/Group sheet's machinery — one rating with
 * Max and Current, Qualities, dice steppers — plus Knockback settings for
 * kinetic Hazards and an Areas & Spread box.
 */
class HazardSheet extends CrowdSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'crowd', 'hazard'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/hazard-sheet.hbs',
      width: 700,
      height: 640
    });
  }

  getData() {
    const context = super.getData();
    const sys = context.system;
    sys.kbMultiplier = parseInt(sys.kbMultiplier, 10) || 1;
    context.kbMultipliers = [1, 2, 4, 8];
    context.dissipated = this._parseDiceString(sys.rating?.current || '0D') <= 0 && this._parseDiceString(sys.rating?.max || '0D') > 0;
    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);
    huItemSheetExtras(html);
  }
}

/* ------------------------------------ */
/* Comic Page Solo/Group and Hazard     */
/* ------------------------------------ */

/**
 * Comic Page layouts for Solos/Groups and Hazards (experimental). Same
 * behaviour as CrowdSheet / HazardSheet, with the Comic Page look, themes and
 * centred print. Registered alongside the classic sheets, not as the default.
 */
class CrowdComicSheet extends CrowdSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'crowd', 'hcp-sheet'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/crowd-comic-sheet.hbs',
      width: 760,
      height: 720
    });
  }

  activateListeners(html) {
    super.activateListeners(html);
    hcpFitTextareas(this, html);
  }

  async close(options) {
    this._hcpResize?.disconnect();
    this._hcpResize = null;
    return super.close(options);
  }

  _getHeaderButtons() {
    return hcpThemeButtons(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    hcpApplyTheme(this);
  }

  _onPrintSheet(event) {
    hcpPrintSheet(this, event);
  }
}

class HazardComicSheet extends HazardSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'crowd', 'hazard', 'hcp-sheet'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/hazard-comic-sheet.hbs',
      width: 760,
      height: 720
    });
  }

  activateListeners(html) {
    super.activateListeners(html);
    hcpFitTextareas(this, html);
  }

  async close(options) {
    this._hcpResize?.disconnect();
    this._hcpResize = null;
    return super.close(options);
  }

  _getHeaderButtons() {
    return hcpThemeButtons(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    hcpApplyTheme(this);
  }

  _onPrintSheet(event) {
    hcpPrintSheet(this, event);
  }
}

/* ------------------------------------ */
/* Base of Operations Sheet             */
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
      if (itemData.type === 'power') {
        itemData.system.parsedDescription = huPowerDescriptionHtml(itemData.system, itemData._id, 'power', { name: itemData.name, activeForm: itemData.flags?.['heroes-unbound-d10']?.activeForm, omniActive: itemData.flags?.['heroes-unbound-d10']?.omniActive });
      } else if (itemData.type === 'specialization') {
        itemData.system.parsedDescription = this._parseMarkdown(itemData.system.description, itemData.type === 'situation' ? 'situation' : 'power');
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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    text = huEsc(text); // typed HTML shows as text, never as markup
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
    const key = element.dataset.key || '';
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    huQuickRoll(this, { pool: value, kbItemId, kbSubIndex: element.dataset.subIndex ?? null, source: key, sourceType: element.dataset.source || '' });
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
    
    // Print, with the window isolated from the rest of Foundry's page.
    const undoIsolate = huPrintIsolate(windowApp || sheet);
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      undoIsolate();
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

  async _onRollAttack(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'attack' });
  }

  async _onRollAction(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'action' });
  }

  async _onRollDefense(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'defense' });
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
      
      // Parse markdown in descriptions; Powers include their Sub-Powers table
      if (itemData.type === 'power') {
        itemData.system.parsedDescription = huPowerDescriptionHtml(itemData.system, itemData._id, 'power', { name: itemData.name, activeForm: itemData.flags?.['heroes-unbound-d10']?.activeForm, omniActive: itemData.flags?.['heroes-unbound-d10']?.omniActive });
      } else if (itemData.system.description) {
        itemData.system.parsedDescription = this._parseMarkdown(itemData.system.description, itemData.type === 'situation' ? 'situation' : 'power');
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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    text = huEsc(text); // typed HTML shows as text, never as markup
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
    const key = element.dataset.key || '';
    const value = element.dataset.value || '0D';
    // The row this icon sits in carries the item id, so a Power's quick
    // roll can hand its Knockback setting to the attack card.
    const kbItemId = element.closest('[data-item-id]')?.dataset.itemId || null;
    huQuickRoll(this, { pool: value, kbItemId, kbSubIndex: element.dataset.subIndex ?? null, source: key, sourceType: element.dataset.source || '' });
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
    
    // Print, with the window isolated from the rest of Foundry's page.
    const undoIsolate = huPrintIsolate(windowApp || sheet);
    window.print();
    
    // Restore original styles after a brief delay
    setTimeout(() => {
      undoIsolate();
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

  async _onRollAttack(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'attack' });
  }

  async _onRollAction(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'action' });
  }

  async _onRollDefense(event) {
    event?.preventDefault?.();
    huOpenRollDialog(this, { tab: 'defense' });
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
/* Comic Page Base and Vehicle sheets   */
/* ------------------------------------ */

/**
 * Comic Page layouts for Bases and Vehicles (experimental). Same behaviour as
 * BaseSheet / VehicleSheet — every control keeps its data-action hook — with
 * the hero Comic Page look, its themes and its centred print. Registered
 * alongside the classic sheets, not as the default.
 */
class BaseComicSheet extends BaseSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'base', 'hcp-sheet'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/base-comic-sheet.hbs',
      width: 820,
      height: 860
    });
  }

  getData() {
    const context = super.getData();
    context.resistanceRows = hcpResistanceRows(context.system, ['mind', 'composure']);
    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);
    hcpFitTextareas(this, html);
  }

  async close(options) {
    this._hcpResize?.disconnect();
    this._hcpResize = null;
    return super.close(options);
  }

  _getHeaderButtons() {
    return hcpThemeButtons(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    hcpApplyTheme(this);
  }

  _onPrintSheet(event) {
    hcpPrintSheet(this, event);
  }
}

class VehicleComicSheet extends VehicleSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'actor', 'vehicle', 'hcp-sheet'],
      template: 'systems/heroes-unbound-d10/templates/sheets/actor/vehicle-comic-sheet.hbs',
      width: 820,
      height: 900
    });
  }

  getData() {
    const context = super.getData();
    const keys = context.system?.hasAI ? ['fortitude', 'reaction', 'mind', 'composure'] : ['fortitude', 'reaction'];
    context.resistanceRows = hcpResistanceRows(context.system, keys);
    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);
    hcpFitTextareas(this, html);
  }

  async close(options) {
    this._hcpResize?.disconnect();
    this._hcpResize = null;
    return super.close(options);
  }

  _getHeaderButtons() {
    return hcpThemeButtons(this, super._getHeaderButtons());
  }

  async _render(force, options) {
    await super._render(force, options);
    hcpApplyTheme(this);
  }

  _onPrintSheet(event) {
    hcpPrintSheet(this, event);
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
    huItemSheetExtras(html);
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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    huItemSheetExtras(html);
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
      width: 600,
      height: 680,
      resizable: true
    });
  }

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
  }

  getData() {
    const context = super.getData();
    context.system = this.item.system;
    
    context.subPowers = (Array.isArray(this.item.system.subPowers) ? this.item.system.subPowers : [])
      .map((r, index) => ({ ...r, index }));
    // Omni-Powers get a Cost column: their generated Powers are paid for
    // from the rating, and Advantages or Limitations can make a cost differ.
    context.isOmni = huIsOmni(this.item.name);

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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    
    // Sub-Powers table: its fields are named hu_sp.<row>.<field> and are
    // saved with the rest of the form (on change and on close), so nothing
    // typed is lost. Rebuild the array, keeping each row's use boxes.
    const spKeys = Object.keys(formData).filter(k => k.startsWith('hu_sp.'));
    if (spKeys.length) {
      const old = Array.isArray(this.item.system.subPowers) ? this.item.system.subPowers : [];
      const byIndex = {};
      for (const k of spKeys) {
        const [, idx, field] = k.split('.');
        (byIndex[idx] ??= {})[field] = formData[k];
        delete formData[k];
      }
      formData['system.subPowers'] = Object.keys(byIndex).map(Number).sort((x, y) => x - y)
        .map(idx => huCleanSubPower({ ...byIndex[idx], uses: old[idx]?.uses, cost: byIndex[idx].cost ?? old[idx]?.cost }));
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
    huItemSheetExtras(html);
    if (!this.isEditable) {
      html.find('.hu-sp-row input, .hu-sp-row textarea').prop('disabled', true);
      html.find('.hu-sp-buttons, .hu-sp-controls').hide();
      return;
    }
    const save = (list) => this.item.update({ 'system.subPowers': list });
    const indexOf = (ev) => parseInt($(ev.currentTarget).closest('.hu-sp-row').data('index'), 10);
    const stored = () => (Array.isArray(this.item.system.subPowers) ? this.item.system.subPowers : []);

    // Read the table from the page (for add / delete / move), carrying each
    // row's stored use boxes along with it.
    const readTable = () => html.find('.hu-sp-row').map((i, el) => {
      const row = $(el);
      const get = (f) => row.find(`[data-field="${f}"]`);
      const old = stored()[parseInt(row.data('index'), 10)] || {};
      return huCleanSubPower({
        form: get('form').val(), name: get('name').val(), rating: get('rating').val(),
        rollable: get('rollable').prop('checked'), notes: get('notes').val(),
        hasUses: get('hasUses').prop('checked'), kinetic: get('kinetic').prop('checked'),
        kbEnhanced: get('kbEnhanced').val(), uses: old.uses,
        // Cost only has a box on Omni-Powers; otherwise keep what's stored.
        cost: get('cost').length ? get('cost').val() : old.cost
      });
    }).get();

    html.find('.hu-sp-add').on('click', () => {
      const list = readTable();
      const lastForm = list.length ? list[list.length - 1].form : '';
      list.push(huCleanSubPower({ form: lastForm, rollable: true }));
      save(list);
    });
    html.find('.hu-sp-del').on('click', (ev) => {
      const list = readTable();
      list.splice(indexOf(ev), 1);
      save(list);
    });
    html.find('.hu-sp-up, .hu-sp-down').on('click', (ev) => {
      const list = readTable();
      const i = indexOf(ev);
      const j = $(ev.currentTarget).hasClass('hu-sp-up') ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      save(list);
    });
    html.find('.hu-sp-paste').on('click', () => this._onPasteSubPowers(readTable()));
  }

  /** Paste a block written in the old markup; it becomes rows at the end of the table. */
  _onPasteSubPowers(current) {
    new HUDialog({
      title: `Paste Sub-Powers — ${this.item.name}`,
      content: `<div class="hu-sp-paste-dialog">
          <p>Paste lines like these. They're added to the end of the table.</p>
          <pre># Fairy Form
Shrinking (*) :: 3D
Flight (Movement) :: 1D
&gt; Advantage or note
Display-only box ::: 2D</pre>
          <textarea name="pasted" rows="10" style="width: 100%;"></textarea>
        </div>`,
      buttons: {
        add: {
          icon: '<i class="fas fa-plus"></i>',
          label: 'Add to table',
          callback: (html) => {
            const text = html.find('[name="pasted"]').val() || '';
            const { rest, rows } = huSplitSubPowers(text);
            if (!rows.length) {
              ui.notifications?.warn('No sub-power lines found. Rows look like "Name :: 3D".');
              return;
            }
            const update = { 'system.subPowers': [...current, ...rows] };
            // Any plain lines before the first row go to the description.
            if (rest.trim()) {
              const desc = this.item.system.description || '';
              update['system.description'] = desc.trim() ? `${desc}\n${rest.trim()}` : rest.trim();
            }
            this.item.update(update);
          }
        },
        cancel: { label: 'Cancel' }
      },
      default: 'add'
    }, { width: 480 }).render(true);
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

  async _render(force, options) {
    await super._render(force, options);
    huApplySheetTheme(this);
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
    const match = strVal.match(/^([+-]?\d+)\s*[dD]?$/);
    return match ? parseInt(match[1]) : 0;
  }

  _formatModifierString(str) {
    if (!str || str === '0' || str === '0D') return '0D';
    const strVal = str.toString().trim();
    const num = this._parseModifierString(strVal);
    return `${num}D`;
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
    huItemSheetExtras(html);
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

/** The classic Color Themes were retired in 9.49.0: item editors and the
 *  legacy classic sheets all use the one look, Bronze Age ('comic'). The Comic
 *  Page sheets theme themselves (see hcpThemeOf). */
const HU_FIXED_THEME = 'comic';
function huSheetTheme(doc) {
  return HU_FIXED_THEME;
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

// Powers imported from a compendium (Roll Call, say) arrive with their
// sub-powers already moved into the table.
Hooks.on('preCreateItem', (item) => {
  const update = huSubPowerConversion(item._source);
  if (update) item.updateSource(update);
});
Hooks.on('preCreateActor', (actor) => {
  const items = actor._source?.items;
  if (!Array.isArray(items) || !items.some(i => huSubPowerConversion(i))) return;
  actor.updateSource({ items: items.map(i => {
    const update = huSubPowerConversion(i);
    if (!update) return i;
    return { ...i, system: { ...i.system, description: update['system.description'], subPowers: update['system.subPowers'] } };
  }) });
});

Hooks.once('ready', async function() {
  // The classic actor sheets were retired in 9.50.0. Actors still set to one
  // open in the Comic Page sheet anyway; clear the stale choice once so their
  // sheet menu shows what they actually use.
  if (game.user?.isGM) {
    const retired = ['HeroSheet', 'CrowdSheet', 'HazardSheet', 'BaseSheet', 'VehicleSheet'].map(c => `heroes-unbound-d10.${c}`);
    for (const actor of game.actors ?? []) {
      if (!retired.includes(actor.getFlag('core', 'sheetClass'))) continue;
      try { await actor.update({ 'flags.core.-=sheetClass': null }); }
      catch (e) { console.warn(`Heroes Unbound | Could not clear the retired sheet on ${actor.name}`, e); }
    }
  }
  try { await huMigrateSubPowers(); } catch (e) { console.error('Heroes Unbound | sub-power conversion failed', e); }
  applyColorTheme(HU_FIXED_THEME);
});

/**
 * Apply theme to item sheets when they render
 */
Hooks.on('renderItemSheet', (app, html, data) => {
  // Only apply to Heroes Unbound item sheets
  if (!app.object?.type || !['situation', 'specialization', 'power', 'qual'].includes(app.object.type)) return;
  
  const themeName = HU_FIXED_THEME;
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
