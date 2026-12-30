// Rules checks for the Heroes Unbound! system, run outside Foundry:
//   node --test tests/rules.test.mjs
// Not part of the installed system. Page numbers are the 12-22-26 manuscript.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(process.env.HU_SYSTEM || new URL('../heroes-unbound-d10.mjs', import.meta.url), 'utf8');

function load(dieSize = 6) {
  const noop = () => {};
  const get = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
  class Base {}
  const c = vm.createContext({
    console: { log: noop, warn: noop, error: noop },
    foundry: {
      utils: { getProperty: get },
      appv1: { sheets: { ActorSheet: Base, ItemSheet: Base }, api: { FormApplication: Base, Dialog: Base } }
    },
    Hooks: { on: noop, once: noop },
    game: { settings: { get: () => dieSize } }
  });
  vm.runInContext(code + `
    ;globalThis.t = { HeroSheet, CrowdSheet, BaseSheet, VehicleSheet, SpecializationSheet, PowerSheet, QualitySheet,
      huLevelFromMargin, HU_LEVEL_NAMES, huKnockbackBlock, huDefenseCard, huRollOption, huAutoActionOption,
      huIsRollableSituation, huRollSources, huFindSource, huPowerDescriptionHtml, huDieSize, huSourceSelect };`, c);
  return c.t;
}
const t = load();
const hero = t.HeroSheet.prototype;
const roll = (...faces) => ({ terms: [{ results: faces.map(result => ({ result })) }] });

test('success counting: 1 is none, highest face is two, the rest are one', () => {
  assert.equal(hero._countSuccesses(roll(1, 2, 5, 6)), 4);
  assert.equal(load(10).HeroSheet.prototype._countSuccesses(roll(1, 6, 9, 10)), 4);
});

test('Success Levels: Basic at the TN through Ultimate at 4+ above', () => {
  assert.deepEqual([-1, 0, 1, 2, 3, 4, 9].map(m => t.HU_LEVEL_NAMES[t.huLevelFromMargin(m)]),
    ['', 'Basic', 'Major', 'Superior', 'Legendary', 'Ultimate', 'Ultimate']);
});

test('Dice ± reads plus, minus and plain numbers on every sheet', () => {
  for (const S of ['HeroSheet', 'CrowdSheet', 'BaseSheet', 'VehicleSheet', 'SpecializationSheet', 'PowerSheet', 'QualitySheet']) {
    const read = (v) => t[S].prototype._parseModifierString(v);
    assert.deepEqual(['+2', '+2D', '2', '2D', '2 D', '-1', '-1D', '0D', '', 'abc'].map(read), [2, 2, 2, 2, 2, -1, -1, 0, 0, 0], S);
  }
});

test('Knockback: kinetic, needs a highest face, 2m a hex, Enhanced doubles per die', () => {
  const power = (knockback, knockbackEnhanced = 0) => ({ type: 'power', system: { knockback, knockbackEnhanced } });
  assert.match(t.huKnockbackBlock(power(true), 4, roll(6, 2)), /4 hexes<\/strong> \(8m\)/);
  assert.match(t.huKnockbackBlock(power(true, 2), 4, roll(6, 2)), /16 hexes/);
  assert.equal(t.huKnockbackBlock(power(true), 4, roll(5, 2)), '');
  assert.equal(t.huKnockbackBlock(power(false), 4, roll(6, 2)), '');
});

const defend = (attackCount, total, extra = {}) => t.huDefenseCard(
  { actor: { type: 'hero' } }, t.huRollOption('defense', 'standard'), { attackCount, ...extra }, total, false);

test('defense: ties hit, one consequence per level, 5+ is a knockout', async () => {
  assert.match(await defend(3, 4), /DEFENDED/);
  assert.match(await defend(4, 4), /HIT — 1 Consequence</);
  assert.match(await defend(8, 4), /HIT — 5 Consequences/);
  assert.match(await defend(9, 4), /BEAT THE DEFENSE BY 5\+/);
});

test('Precision Strike inflicts one fewer', async () => {
  const p = { incomingId: 'precision' };
  assert.match(await defend(4, 4, p), /no consequences/);
  assert.match(await defend(8, 4, p), /4 Consequences/);
  assert.match(await defend(9, 4, p), /5 Consequences/);
});

test('Benefits net between the two sides and cap at +2', async () => {
  const b = (value) => [{ label: 'Test', value }];
  assert.match(await defend(4, 4, { attackerBenefits: b(3) }), /Net: Attacker \+2 \(capped at \+2\)[\s\S]*3 Consequences/);
  assert.match(await defend(4, 4, { attackerBenefits: b(1), benefits: b(2) }), /Net: Defender \+1[\s\S]*DEFENDED/);
  assert.match(await defend(4, 4, { attackerBenefits: b(1), benefits: b(1) }), /cancel out/);
});

test('a Power opens on the option its Mechanical Element names', () => {
  const cases = {
    'Mending Touch (Healing)': 'healing', 'Celestial Healing': 'healing', 'Healing Touch (Ranged)': 'healing',
    'Vampiric Touch (Attack & Healing)': 'healing', 'Healing Light (Attack)': null, "Lady Luck's Kiss (Blast)": null,
    'Charmed Life (Luck)': 'luck', 'Animal Regeneration': 'regeneration', 'Unluck 1D': 'unluck',
    'When His Honor Is Questioned (Enrage)': 'enrage', 'When Power Fails at 2D (Side Effects)': 'sideEffect',
    'Dependence (Life Support)': 'dependence'
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(t.huAutoActionOption(name), want, name);
});

test('the clicked Power is the one rolled, even when names and ratings match', () => {
  const power = (id, sort, extra = {}) => ({ type: 'power', name: 'Blast', id, sort, system: { rating: '4D', ...extra } });
  const rows = [{ name: 'Claw', rating: '3D' }, { name: 'Claw', rating: '3D', kinetic: true }];
  const src = t.huRollSources({ type: 'hero', system: {}, items: [power('A', 1), power('B', 2, { subPowers: rows })] });
  assert.equal(src[t.huFindSource(src, 'Blast', '4D', 'A')].itemId, 'A');
  assert.equal(src[t.huFindSource(src, 'Blast', '4D', 'B')].itemId, 'B');
  assert.equal(src[t.huFindSource(src, 'Claw', '3D', 'B', '1')].subIndex, 1);
  assert.equal(src[t.huFindSource(src, 'Blast', '4D')].itemId, 'A');
  assert.equal(t.huFindSource(src, 'Nothing', '4D', 'A'), null);
});

test('typed HTML never becomes markup; bold, italics and line breaks still do', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const draw = [
    (s) => t.HeroSheet.prototype._parseMarkdown(s), (s) => t.BaseSheet.prototype._parseMarkdown(s),
    (s) => t.VehicleSheet.prototype._parseMarkdown(s), (s) => t.CrowdSheet.prototype._parseDescription(s),
    (s) => t.huPowerDescriptionHtml({ description: s }),
    (s) => t.huPowerDescriptionHtml({ description: s, subPowers: [{ name: s, rating: s, notes: s }] })
  ];
  for (const d of draw) {
    assert.ok(!d(bad).includes('<img'));
    assert.match(d('**b** and *i*'), /<strong>b<\/strong> and <em>i<\/em>/);
  }
  for (const d of draw.slice(0, 5)) assert.match(d('one\ntwo'), /one<br>two/);
  assert.ok(!t.huSourceSelect([{ group: 'g', label: bad, pool: bad }], 'attack', 0).includes('<img'));
});
