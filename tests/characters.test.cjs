const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name), 'utf8'));
const mystic = read('character.json');
const nik = read('nik.json');
const script = fs.readFileSync(path.join(root, 'app.js'), 'utf8').split('main().catch(')[0];

function sheet(id, storage = new Map(), selectedSlot = null) {
  const context = {
    window: { location: { search: id ? `?character=${id}` : '' } },
    URLSearchParams, structuredClone,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    document: { querySelector: () => selectedSlot ? { value: selectedSlot } : null }
  };
  vm.createContext(context);
  vm.runInContext(script + `
    persistAndRender = () => saveState();
    closeActionsModal = () => {};
    globalThis.api = {
      key: STORAGE_KEY, id: CHARACTER_ID,
      load: loadState, derive: deriveCharacter,
      use(data) { characterData = structuredClone(data); runtimeState = loadState(data); },
      state() { return runtimeState; },
      cast: applyAction, rest() { applyLongRest(deriveCharacter(characterData, runtimeState)); },
      restore: createSpellSlot, save: saveState
    };
  `, context);
  return context.api;
}

test('existing mystic keeps its URL default, storage key and calculations', () => {
  const app = sheet();
  assert.equal(app.id, 'student-prizmari');
  assert.equal(app.key, 'student-prizmari-combat-state-v1');
  const d = app.derive(mystic, mystic.stateDefaults);
  assert.equal(d.hpMax, 138);
  assert.equal(d.spell.saveDC, 21);
  assert.equal(d.initiative, 7);
  assert.equal(d.progression.psiLimit, 7);
  assert.equal(sheet('../../bad').id, 'student-prizmari');
});

test('wizard math includes expertise, Resilient, gear and Mage Armor exactly once', () => {
  const d = sheet('nik').derive(nik, nik.stateDefaults);
  assert.equal(d.hpMax, 130);
  assert.equal(d.spell.saveDC, 20);
  assert.equal(d.spell.attackBonus, 12);
  assert.equal(d.saves.con, 10);
  assert.equal(d.skills.arc, 15);
  assert.equal(d.armorClass, 16);
  assert.equal(d.attunement.current, 3);
  assert.equal(d.spellSlots.levels.length, 8);
  const withoutGear = structuredClone(nik);
  withoutGear.items.forEach(item => { item.equipped = false; });
  const base = sheet('nik').derive(withoutGear, { ...nik.stateDefaults, activeEffectIds: [] });
  assert.equal(base.spell.saveDC, 18);
  assert.equal(base.saves.con, 9);
  assert.equal(base.armorClass, 12);
});

test('wizard and mystic combat state cannot overwrite one another', () => {
  const storage = new Map([['student-prizmari-combat-state-v1', JSON.stringify({ hpCurrent: 83 })]]);
  const wizard = sheet('nik', storage); wizard.use(nik);
  assert.equal(wizard.state().hpCurrent, 130);
  wizard.state().hpCurrent = 90; wizard.save();
  assert.equal(sheet('', storage).load(mystic).hpCurrent, 83);
  assert.equal(sheet('nik', storage).load(nik).hpCurrent, 90);
});

test('Nik refreshes obsolete gold and permission notes while preserving player edits and combat state', () => {
  assert.equal(nik.currency.gp, 5000 + 4 * 250 + 5 + 8);
  const notes = 'Моя заметка. Допуск Tasha’s согласовать с DM. Деньги: 5000 + 1d10 × 250 GP, плюс 13 GP; бросок и закупки компонентов пока не определены. Оставить проход свободным.';
  const storage = new Map([['nik-combat-state-v1', JSON.stringify({ notes, hpCurrent: 71, spellSlotsCurrent: { 8: 0 } })]]);
  const state = sheet('nik', storage).load(nik);
  assert.equal(state.notes, 'Моя заметка. Деньги: 6013 зм до закупки компонентов. Оставить проход свободным.');
  assert.equal(state.hpCurrent, 71);
  assert.equal(state.spellSlotsCurrent[8], 0);
  storage.set('nik-combat-state-v1', JSON.stringify({ notes: 'Своя заметка без шаблона.' }));
  assert.equal(sheet('nik', storage).load(nik).notes, 'Своя заметка без шаблона.');
  storage.set('student-prizmari-combat-state-v1', JSON.stringify({ notes }));
  assert.equal(sheet('', storage).load(mystic).notes, notes);
});

test('only prepared spells enter actions; all 44 book spells and 7 cantrips survive', () => {
  const d = sheet('nik').derive(nik, nik.stateDefaults);
  assert.equal(nik.spells.length, 52);
  assert.equal(nik.spells.filter(s => s.level === 0).length, 7);
  assert.equal(d.actionLibrary.filter(a => a.kind === 'spell').length, 29);
  assert.ok(d.actionLibrary.some(a => a.id === 'hold-monster'));
  assert.ok(!nik.spells.some(s => s.id === 'hold-person'));
  assert.ok(!d.actionLibrary.some(a => a.id === 'wish-luck-blade'));
  assert.ok(!d.actionLibrary.some(a => a.id === 'mind-blank'));
});

test('Shield from Sage uses its own charge; slotted Shield spends a spell slot', () => {
  const app = sheet('nik'); app.use(nik);
  app.cast('shield-free');
  assert.equal(app.state().resourcesCurrent['shield-free'], 0);
  assert.equal(app.state().spellSlotsCurrent[1], 4);
  assert.equal(app.derive(nik, app.state()).armorClass, 21);
  app.cast('shield');
  assert.equal(app.state().spellSlotsCurrent[1], 3);
});

test('upcasting spends the selected higher slot; casting control replaces concentration', () => {
  const app = sheet('nik', new Map(), '5'); app.use(nik);
  app.cast('scorching-ray');
  assert.equal(app.state().spellSlotsCurrent[5], 1);
  assert.equal(app.state().spellSlotsCurrent[2], 3);
  const control = sheet('nik'); control.use(nik);
  control.cast('haste');
  assert.equal(control.derive(nik, control.state()).armorClass, 16); // No assumption that the target is Nik.
  assert.equal(control.state().concentration.name, 'Haste');
  control.cast('hold-monster');
  assert.equal(control.state().concentration.name, 'Hold Monster');
});

test('long rest restores wizard slots and hit dice but never recreates potions or boot charges', () => {
  const app = sheet('nik'); app.use(nik);
  app.state().spellSlotsCurrent[8] = 0;
  app.state().hitDiceCurrent = 0;
  app.state().resourcesCurrent['mana-potions'] = 1;
  app.state().resourcesCurrent['winged-boots-charges'] = 2;
  app.state().resourcesCurrent['shield-free'] = 0;
  app.state().resourcesCurrent['overchannel-uses'] = 3;
  app.rest();
  assert.equal(app.state().spellSlotsCurrent[8], 1);
  assert.equal(app.state().hitDiceCurrent, 16);
  assert.equal(app.state().resourcesCurrent['shield-free'], 1);
  assert.equal(app.state().resourcesCurrent['overchannel-uses'], 0);
  assert.equal(app.state().resourcesCurrent['mana-potions'], 1);
  assert.equal(app.state().resourcesCurrent['winged-boots-charges'], 2);
  app.restore(8); assert.equal(app.state().spellSlotsCurrent[8], 1);
  const old = sheet(); old.use(mystic); old.rest();
  assert.equal(old.state().spellSlotsCurrent[1], 0);
  assert.equal(old.state().psiPointsCurrent, 64);
});
