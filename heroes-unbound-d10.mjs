/**
 * Heroes Unbound D10 - Foundry VTT System
 * A D10-based superhero RPG system
 */

/* ------------------------------------ */
/* Shared helpers                        */
/* ------------------------------------ */

/**
 * Derive CURRENT for each Resistance from MAX minus accumulated Damage and
 * Fatigue consequences (each consequence = 1D). Floored at 0D. Mutates and
 * returns the resistances object so it can be used directly in a sheet context.
 */
function deriveResistanceCurrent(resistances) {
  if (!resistances) return resistances;
  for (const key in resistances) {
    const res = resistances[key];
    if (!res || res.max === undefined) continue;
    const maxMatch = res.max.toString().match(/(\d+)/);
    const maxDice = maxMatch ? parseInt(maxMatch[1]) : 0;
    const dmg = Number(res.damage) || 0;
    const fat = Number(res.fatigue) || 0;
    const cur = Math.max(0, maxDice - dmg - fat);
    res.current = `${cur}D`;
  }
  return resistances;
}

/* ------------------------------------ */
/* Initialize System                     */
/* ------------------------------------ */

Hooks.once('init', async function() {
  console.log('Heroes Unbound D10 | Initializing system');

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
      'white-yellow-blue': 'Four-Color',
      'neo-golden': 'Vintage',
      'neo-silver': 'Cosmic',
      'saturday': 'Saturday Morning',
      'noir': 'Noir',
      'dark-modern': 'Dark'
    },
    default: 'white-yellow-blue',
    onChange: value => {
      applyColorTheme(value);
    }
  });

  // Configure system
  CONFIG.HUD10 = {
    systemId: 'heroes-unbound-d10',
    systemTitle: 'Heroes Unbound D10'
  };

  // Configure Actor type labels for Foundry v13
  CONFIG.Actor.typeLabels = {
    hero: 'TYPES.Actor.hero',
    crowd: 'TYPES.Actor.crowd',
    baseops: 'TYPES.Actor.baseops',
    vehicle: 'TYPES.Actor.vehicle'
  };

  // Register sheet applications
  Actors.unregisterSheet('core', ActorSheet);
  Actors.registerSheet('heroes-unbound-d10', HeroSheet, {
    types: ['hero'],
    makeDefault: true,
    label: 'TYPES.Actor.hero'
  });
  Actors.registerSheet('heroes-unbound-d10', CrowdSheet, {
    types: ['crowd'],
    makeDefault: true,
    label: 'TYPES.Actor.crowd'
  });
  Actors.registerSheet('heroes-unbound-d10', BaseSheet, {
    types: ['baseops'],
    makeDefault: true,
    label: 'TYPES.Actor.baseops'
  });
  Actors.registerSheet('heroes-unbound-d10', VehicleSheet, {
    types: ['vehicle'],
    makeDefault: true,
    label: 'TYPES.Actor.vehicle'
  });

  Items.unregisterSheet('core', ItemSheet);
  Items.registerSheet('heroes-unbound-d10', SituationSheet, {
    types: ['situation'],
    makeDefault: true,
    label: 'HUD10.Item.Situation'
  });
  Items.registerSheet('heroes-unbound-d10', SpecializationSheet, {
    types: ['specialization'],
    makeDefault: true,
    label: 'HUD10.Item.Specialization'
  });
  Items.registerSheet('heroes-unbound-d10', PowerSheet, {
    types: ['power'],
    makeDefault: true,
    label: 'HUD10.Item.Power'
  });
  Items.registerSheet('heroes-unbound-d10', QualitySheet, {
    types: ['qual'],
    makeDefault: true,
    label: 'HUD10.Item.Quality'
  });
  Items.registerSheet('heroes-unbound-d10', RatedQualitySheet, {
    types: ['ratedqual'],
    makeDefault: true,
    label: 'HUD10.Item.RatedQuality'
  });

  // Preload Handlebars templates
  await preloadHandlebarsTemplates();

  // ============================
  // Panel Initiative System
  // ============================
  // Shuffle all combatants randomly at the start of each round.
  // No dice are rolled — turn order is purely random.

  async function shufflePanels(combat) {
    const combatantIds = combat.combatants.map(c => c.id);
    // Fisher-Yates shuffle
    for (let i = combatantIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [combatantIds[i], combatantIds[j]] = [combatantIds[j], combatantIds[i]];
    }
    // Assign descending initiative values so Foundry sorts correctly
    const updates = combatantIds.map((id, index) => ({
      _id: id,
      initiative: combatantIds.length - index
    }));
    await combat.updateEmbeddedDocuments('Combatant', updates);
    
    ChatMessage.create({
      content: `<div class="hu-chat hu-chat-initiative"><h3>Panel Draw</h3><p>Panels shuffled — new turn order!</p></div>`,
      speaker: { alias: 'Heroes Unbound!' }
    });
  }

  // Override rollInitiative — any initiative roll triggers a full shuffle
  Combat.prototype.rollInitiative = async function(ids, options = {}) {
    await shufflePanels(this);
    return this;
  };

  // Override rollAll to shuffle panels
  const originalRollAll = Combat.prototype.rollAll;
  Combat.prototype.rollAll = async function(options = {}) {
    await shufflePanels(this);
    return this;
  };

  // Auto-shuffle when a new round starts (round 2+, since round 1 is handled by rollAll)
  Hooks.on('updateCombat', async (combat, change, options, userId) => {
    if (change.round !== undefined && change.round > 1 && game.user.isGM) {
      await shufflePanels(combat);
    }
  });

  // Register Handlebars helpers
  registerHandlebarsHelpers();
});

/* ------------------------------------ */
/* Handlebars Templates                  */
/* ------------------------------------ */

async function preloadHandlebarsTemplates() {
  const templatePaths = [
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/header.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/tabs.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/title.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/situations.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/aptitudes.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/resistances.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/distinctions.hbs',
    'systems/heroes-unbound-d10/templates/sheets/actor/hero/powers.hbs'
  ];

  return loadTemplates(templatePaths);
}

function registerHandlebarsHelpers() {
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

class HeroSheet extends ActorSheet {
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

    // Derive CURRENT for each Resistance from MAX - Damage - Fatigue
    deriveResistanceCurrent(context.system.resistances);
    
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

    // Prepare tab data
    context.tabs = [
      { id: 'title', label: 'Title', icon: 'fas fa-book', cssClass: '' },
      { id: 'situations', label: 'Situations', icon: 'fas fa-exclamation-triangle', cssClass: '' },
      { id: 'aptitudes', label: 'Aptitudes', icon: 'fas fa-dumbbell', cssClass: '' },
      { id: 'resistances', label: 'Resistances', icon: 'fas fa-shield-alt', cssClass: '' },
      { id: 'specializations', label: 'Specializations', icon: 'fas fa-graduation-cap', cssClass: '' },
      { id: 'powers', label: 'Powers', icon: 'fas fa-bolt', cssClass: '' }
    ];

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
    
    // Heroes require exactly 20D of situations; villains can exceed 20D
    const requiredSituations = 20;
    const situationsShortfall = Math.max(0, requiredSituations - situations);
    
    // Heroes: base pool is always 20D
    // Villains: base pool = their total situations (which can exceed 20D)
    const basePool = isVillain ? Math.max(requiredSituations, situations) : requiredSituations;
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

    // Hero creation base is a fixed 20D; target climbs with advancement.
    const creationBase = 20;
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
    // Roll 1D10 with fractional rules: 1=0, 2-9=1, 10=1 (capped at 1)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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
                  `title="Quick Roll ${this._attr(rollName)}"><i class="fas fa-dice-d20"></i></a>` +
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
    const fp = new FilePicker({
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
    new Dialog({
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
    new Dialog({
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
      }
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
    const sortUpdates = SortingHelpers.performIntegerSort(item, {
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
    
    new Dialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value)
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

  async _onRollAttack(event, startingPool = null) {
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
                <li>Critical Strike</li>
                <li>Full Attack (+1D, defense penalties)</li>
                <li>Grapple</li>
                <li>Precision Strike</li>
                <li>Tactical Strike</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double);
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

  async _executeAttackRoll(pool, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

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
              <p style="margin: 0 0 8px 0;"><strong>Common Actions:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Push the Limits: Roll 1D, 2D, or 3D (TN 1)</li>
                <li>Resist Knockback: Roll Relevant Attribute (TN 1)</li>
                <li>Rally: Roll 3D (TN 1) — once per encounter, only if harmed</li>
                <li>Assist Others: Roll Relevant Attribute (TN 3)</li>
                <li>Healing / Regeneration / Recharge: (TN 2)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
            
            await this._executeActionRoll(pool, tn, modifier, double);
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

  async _executeActionRoll(pool, tn, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    if (tn > 0) {
      const margin = result - tn;
      const success = result >= tn;
      
      let successLevel = '';
      let successLevelNum = 0;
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
                <li>Full Defense (+1D to all defenses)</li>
                <li>Except Physical/Mental Defense, cannot use same Attribute twice per round</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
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
      if (consequences >= 5) {
        flavor += `<p><strong class="hu-failure">✗ ULTIMATE HIT — all Resistances reduced to 0D; target incapacitated</strong></p>`;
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
      const uses = foundry.utils.duplicate(item.system.uses);
      uses[index] = element.checked;
      await item.update({'system.uses': uses});
    }
  }
}

/* ------------------------------------ */
/* Crowd Sheet                          */
/* ------------------------------------ */

class CrowdSheet extends ActorSheet {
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

    // Derive crowd rating CURRENT from MAX - Damage (Crowds have no Fatigue)
    if (context.system.rating && context.system.rating.max !== undefined) {
      // Ensure damage is always a number so the input shows 0, not blank
      context.system.rating.damage = Number(context.system.rating.damage) || 0;
      const rawMax = (context.system.rating.max ?? '').toString().trim();
      const m = rawMax.match(/(\d+)/);
      if (!rawMax || !m) {
        // Max not set yet — leave Current blank rather than asserting 0D
        context.system.rating.current = '';
      } else {
        const maxDice = parseInt(m[1]);
        const dmg = context.system.rating.damage;
        context.system.rating.current = `${Math.max(0, maxDice - dmg)}D`;
      }
    }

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

    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);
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
    
    new Dialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value)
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

  async _onRollAttack(event, startingPool = null) {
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
                <li>Critical Strike</li>
                <li>Full Attack (+1D, defense penalties)</li>
                <li>Grapple</li>
                <li>Precision Strike</li>
                <li>Tactical Strike</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double);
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

  async _executeAttackRoll(pool, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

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
              <p style="margin: 0 0 8px 0;"><strong>Common Actions:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Push the Limits: Roll 1D, 2D, or 3D (TN 1)</li>
                <li>Resist Knockback: Roll Relevant Attribute (TN 1)</li>
                <li>Rally: Roll 3D (TN 1) — once per encounter, only if harmed</li>
                <li>Assist Others: Roll Relevant Attribute (TN 3)</li>
                <li>Healing / Regeneration / Recharge: (TN 2)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
            
            await this._executeActionRoll(pool, tn, modifier, double);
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

  async _executeActionRoll(pool, tn, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    if (tn > 0) {
      const margin = result - tn;
      const success = result >= tn;
      
      let successLevel = '';
      let successLevelNum = 0;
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
                <li>Full Defense (+1D to all defenses)</li>
                <li>Except Physical/Mental Defense, cannot use same Attribute twice per round</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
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
      if (consequences >= 5) {
        flavor += `<p><strong class="hu-failure">✗ ULTIMATE HIT — all Resistances reduced to 0D; target incapacitated</strong></p>`;
      } else {
        flavor += `<p><strong class="hu-failure">✗ HIT — ${consequences} Consequence${consequences > 1 ? 's' : ''}</strong></p>`;
      }
    }

    rollForMessage.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      flavor: flavor + '</div>'
    });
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
      return total + 1;
    }, 0);
  }

  _formatDice(roll) {
    return roll.terms[0].results.map(r => r.result).join(', ');
  }


  _onEditImage(event) {
    const fp = new FilePicker({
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
      name: type === 'qual' ? 'New Quality' : 'New Rated Quality',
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
      const uses = [...(item.system.uses || [])];
      uses[index] = checkbox.checked;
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
    const sortUpdates = SortingHelpers.performIntegerSort(item, {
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
    const data = TextEditor.getDragEventData(event);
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
          const sortUpdates = SortingHelpers.performIntegerSort(ownedItem, {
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
    
    return super._updateObject(event, formData);
  }
}




/* ------------------------------------ */
/* Base Sheet                            */
/* ------------------------------------ */

class BaseSheet extends ActorSheet {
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

    // Initialize size uses array based on dice rating
    const baseSizeRating = this._parseDiceString(context.system.size?.dice || "0D");
    if (!context.system.size) context.system.size = {};
    context.system.size.uses = new Array(baseSizeRating).fill(false);
    if (actorData.system.size?.uses) {
      // Restore saved checkbox states
      for (let i = 0; i < Math.min(baseSizeRating, actorData.system.size.uses.length); i++) {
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
        materialStrength: { value: "1D" },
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
      materialStrength: { value: "1D" },
      security: { value: "1D" }
    };
    if (!context.system.resistances) context.system.resistances = {
      mind: { max: "0D", current: "0D" },
      composure: { max: "0D", current: "0D" }
    };

    // Calculate defenses
    // Size starts at 0D base; Material Strength and Security start at 1D base
    const sizeDice = this._parseDiceString(context.system.size?.dice || "0D");
    const matStrDice = this._parseDiceString(context.system.defenses?.materialStrength?.value || "1D");
    const securityDice = this._parseDiceString(context.system.defenses?.security?.value || "1D");
    
    pool.defenses += sizeDice;
    pool.defenses += Math.max(0, matStrDice - 1);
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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
    const sortUpdates = SortingHelpers.performIntegerSort(item, {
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
    
    new Dialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value)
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

  async _onRollAttack(event, startingPool = null) {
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
                <li>Critical Strike</li>
                <li>Full Attack (+1D, defense penalties)</li>
                <li>Grapple</li>
                <li>Precision Strike</li>
                <li>Tactical Strike</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double);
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

  async _executeAttackRoll(pool, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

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
              <p style="margin: 0 0 8px 0;"><strong>Common Actions:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Push the Limits: Roll 1D, 2D, or 3D (TN 1)</li>
                <li>Resist Knockback: Roll Relevant Attribute (TN 1)</li>
                <li>Rally: Roll 3D (TN 1) — once per encounter, only if harmed</li>
                <li>Assist Others: Roll Relevant Attribute (TN 3)</li>
                <li>Healing / Regeneration / Recharge: (TN 2)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
            
            await this._executeActionRoll(pool, tn, modifier, double);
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

  async _executeActionRoll(pool, tn, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    if (tn > 0) {
      const margin = result - tn;
      const success = result >= tn;
      
      let successLevel = '';
      let successLevelNum = 0;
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
                <li>Full Defense (+1D to all defenses)</li>
                <li>Except Physical/Mental Defense, cannot use same Attribute twice per round</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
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
      if (consequences >= 5) {
        flavor += `<p><strong class="hu-failure">✗ ULTIMATE HIT — all Resistances reduced to 0D; target incapacitated</strong></p>`;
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
    const fp = new FilePicker({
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
    const data = TextEditor.getDragEventData(event);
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
          const sortUpdates = SortingHelpers.performIntegerSort(ownedItem, {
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
      'system.defenses.materialStrength.value',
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

class VehicleSheet extends ActorSheet {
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

    // Prepare tab data
    context.tabs = [
      { id: 'stats', label: 'Stats', icon: 'fas fa-tachometer-alt', cssClass: '' },
      { id: 'features', label: 'Features', icon: 'fas fa-cogs', cssClass: '' }
    ];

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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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
    const sortUpdates = SortingHelpers.performIntegerSort(item, {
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
    
    new Dialog({
      title: `Quick Roll — ${sourceName}`,
      content: content,
      buttons: {
        attack: {
          icon: '<i class="fas fa-fist-raised"></i>',
          label: 'Attack',
          callback: () => this._onRollAttack(null, value)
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

  async _onRollAttack(event, startingPool = null) {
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
                <li>Critical Strike</li>
                <li>Full Attack (+1D, defense penalties)</li>
                <li>Grapple</li>
                <li>Precision Strike</li>
                <li>Tactical Strike</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
      title: 'Attack Roll',
      content: content,
      buttons: {
        roll: {
          label: 'Roll',
          callback: async (html) => {
            const pool = html.find('[name="pool"]').val();
            const modifier = html.find('[name="modifier"]').val() || '0';
            const double = html.find('[name="double"]').prop('checked');
            
            await this._executeAttackRoll(pool, modifier, double);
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

  async _executeAttackRoll(pool, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-attack"><h3>Attack Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}]</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    flavor += `<p><strong class="hu-callout">Attack Count: ${result}</strong></p>`;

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
              <p style="margin: 0 0 8px 0;"><strong>Common Actions:</strong></p>
              <ul style="margin: 0; padding-left: 18px;">
                <li>Push the Limits: Roll 1D, 2D, or 3D (TN 1)</li>
                <li>Resist Knockback: Roll Relevant Attribute (TN 1)</li>
                <li>Rally: Roll 3D (TN 1) — once per encounter, only if harmed</li>
                <li>Assist Others: Roll Relevant Attribute (TN 3)</li>
                <li>Healing / Regeneration / Recharge: (TN 2)</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
            
            await this._executeActionRoll(pool, tn, modifier, double);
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

  async _executeActionRoll(pool, tn, modifier, double) {
    const baseDice = this._parseDiceString(pool);
    const modValue = this._parseModifierString(modifier);
    const effectiveDice = baseDice + modValue;
    const isFractional = effectiveDice < 1;
    
    let result, flavor = `<div class="hu-chat hu-chat-action"><h3>Action Roll</h3>`;
    let rollForMessage;
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs TN ${tn}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs TN ${tn}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
        const result2 = this._countSuccesses(roll2);
        if (result2 > result) rollForMessage = roll2;
        flavor += `<p>Roll 2: [${this._formatDice(roll2)}] → ${result2} successes</p>`;
        result = Math.max(result, result2);
        flavor += `<p><em>Double Roll — taking best</em></p>`;
      }
    }
    
    
    if (tn > 0) {
      const margin = result - tn;
      const success = result >= tn;
      
      let successLevel = '';
      let successLevelNum = 0;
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
                <li>Full Defense (+1D to all defenses)</li>
                <li>Except Physical/Mental Defense, cannot use same Attribute twice per round</li>
              </ul>
            </div>
          </div>
        </div>
      </form>
    `;

    new Dialog({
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
    
    if (isFractional) {
      const frac1 = await this._rollFractionalDie();
      rollForMessage = frac1.roll;
      result = frac1.result;
      
      flavor += `<p>Pool: ${baseDice}D, Modifier: ${modValue}D = ${effectiveDice}D vs Attack Count ${attackCount}</p>`;
      flavor += `<p><em>Fractional Die (10s count as 1 success)</em></p>`;
      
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
      const roll = await new Roll(`${effectiveDice}d10`).evaluate();
      rollForMessage = roll;
      result = this._countSuccesses(roll);
      
      flavor += `<p>Rolled ${effectiveDice}D: [${this._formatDice(roll)}] vs Attack Count ${attackCount}</p>`;
      
      if (double) {
        const roll2 = await new Roll(`${effectiveDice}d10`).evaluate();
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
      if (consequences >= 5) {
        flavor += `<p><strong class="hu-failure">✗ ULTIMATE HIT — all Resistances reduced to 0D; target incapacitated</strong></p>`;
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
    const fp = new FilePicker({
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
    new Dialog({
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
    new Dialog({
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
    const data = TextEditor.getDragEventData(event);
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
          const sortUpdates = SortingHelpers.performIntegerSort(ownedItem, {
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

class SituationSheet extends ItemSheet {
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
    
    // Apply the current theme to this sheet
    const themeName = game.settings.get('heroes-unbound-d10', 'colorTheme');
    const validThemes = ['white-yellow-blue', 'neo-golden', 'neo-silver', 'saturday', 'noir', 'dark-modern'];
    
    // Remove all theme classes
    validThemes.forEach(theme => {
      this.element.removeClass(`theme-${theme}`);
    });
    
    // Add the current theme class
    if (validThemes.includes(themeName)) {
      this.element.addClass(`theme-${themeName}`);
    }
  }
}

class SpecializationSheet extends ItemSheet {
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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
    
    // Apply the current theme to this sheet
    const themeName = game.settings.get('heroes-unbound-d10', 'colorTheme');
    const validThemes = ['white-yellow-blue', 'neo-golden', 'neo-silver', 'saturday', 'noir', 'dark-modern'];
    
    // Remove all theme classes
    validThemes.forEach(theme => {
      this.element.removeClass(`theme-${theme}`);
    });
    
    // Add the current theme class
    if (validThemes.includes(themeName)) {
      this.element.addClass(`theme-${themeName}`);
    }
  }
}

class PowerSheet extends ItemSheet {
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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

class QualitySheet extends ItemSheet {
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
    
    // Ensure uses array matches rating if hasUses is true
    if (context.system.hasUses) {
      const rating = this._parseDiceString(context.system.rating);
      if (!context.system.uses || context.system.uses.length !== rating) {
        context.system.uses = new Array(rating).fill(false);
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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
/* Rated Quality Sheet                   */
/* ------------------------------------ */

class RatedQualitySheet extends ItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['heroes-unbound-d10', 'sheet', 'item', 'ratedqual'],
      template: 'systems/heroes-unbound-d10/templates/sheets/item/ratedqual-sheet.hbs',
      width: 520,
      height: 450,
      title: "Edit Rated Quality"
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
    // Fractional: 1=0, 2-9=1, 10=1 (capped)
    const roll = await new Roll('1d10').evaluate();
    const die = roll.total;
    const successes = die === 1 ? 0 : 1;
    return { roll, raw: die, result: successes };
  }

  _countSuccesses(roll) {
    return roll.terms[0].results.reduce((total, r) => {
      const die = r.result;
      if (die === 1) return total;
      if (die === 10) return total + 2;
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

  async _render(force, options) {
    await super._render(force, options);
    
    // Apply the current theme to this sheet
    const themeName = game.settings.get('heroes-unbound-d10', 'colorTheme');
    const validThemes = ['white-yellow-blue', 'neo-golden', 'neo-silver', 'saturday', 'noir', 'dark-modern'];
    
    // Remove all theme classes
    validThemes.forEach(theme => {
      this.element.removeClass(`theme-${theme}`);
    });
    
    // Add the current theme class
    if (validThemes.includes(themeName)) {
      this.element.addClass(`theme-${themeName}`);
    }
  }
}

/* ------------------------------------ */
/* Color Theme System                    */
/* ------------------------------------ */

/**
 * Apply color theme to the document
 * @param {string} themeName - The name of the theme to apply
 */
function applyColorTheme(themeName) {
  const validThemes = ['white-yellow-blue', 'neo-golden', 'neo-silver', 'saturday', 'noir', 'dark-modern'];
  
  if (!validThemes.includes(themeName)) {
    console.warn(`Heroes Unbound D10 | Unknown theme: ${themeName}`);
    return;
  }

  // Remove all theme classes
  validThemes.forEach(theme => {
    document.body.classList.remove(`theme-${theme}`);
  });
  
  // Add the selected theme class
  document.body.classList.add(`theme-${themeName}`);
  
  console.log(`Heroes Unbound D10 | Applied theme: ${themeName}`);
}

/**
 * Apply theme when Foundry is ready
 */
Hooks.once('ready', async function() {
  const themeName = game.settings.get('heroes-unbound-d10', 'colorTheme');
  applyColorTheme(themeName);
});

/**
 * Apply theme to item sheets when they render
 */
Hooks.on('renderItemSheet', (app, html, data) => {
  // Only apply to Heroes Unbound item sheets
  if (!app.object?.type || !['situation', 'specialization', 'power', 'qual', 'ratedqual'].includes(app.object.type)) return;
  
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
  
  console.log(`Heroes Unbound D10 | Applied ${themeName} theme to ${app.object.type} sheet`);
});
