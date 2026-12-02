'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = vm.createContext({});
for (const name of ['dict', 'dict2', 'dict3']) {
  const source = fs.readFileSync(path.join(root, 'i18n', name + '.js'), 'utf8');
  vm.runInContext(source + ';this.rows=[...(this.rows||[]),...DICT' + (name === 'dict' ? '' : name.slice(4)) + '];', context);
}
const translations = new Map(context.rows.map(([ru, , lv]) => [ru, lv]));
const files = fs.readdirSync(path.join(root, 'data', 'blocks'), { recursive: true })
  .filter(name => name.endsWith('.json') && name.includes('coach'));
const blocks = files.map(name => JSON.parse(fs.readFileSync(path.join(root, 'data', 'blocks', name), 'utf8')));

test('D2: equipment and recovery instructions in coach programs have complete Latvian translations', () => {
  const phrases = new Set();
  for (const block of blocks) {
    for (const item of block.coachEquipment || []) phrases.add(item);
    for (const workout of block.workouts || []) {
      for (const phase of [workout.shelf_wu, workout.shelf_cd]) {
        if (!phase) continue;
        for (const item of [phase.cardio, ...(phase.mob || []), ...(phase.stretch || [])]) {
          if (item?.note) phrases.add(item.note);
        }
      }
    }
  }
  const missing = [...phrases].filter(phrase => /[А-Яа-яЁё]/.test(phrase) &&
    (!translations.has(phrase) || /[А-Яа-яЁё]/.test(translations.get(phrase))));
  assert.deepEqual(missing, []);
});

test('D2: coaching instructions for working weight and support height are translated', () => {
  const phrases = new Set();
  for (const block of blocks) {
    if (block.coachHint) phrases.add(block.coachHint);
    for (const workout of block.workouts || []) {
      for (const item of workout.items || []) {
        if (item.shelfNote && /рабоч|вес|опор/i.test(item.shelfNote)) phrases.add(item.shelfNote);
        for (const lead of item.coachLeadIn || []) if (lead.note) phrases.add(lead.note);
      }
    }
  }
  const missing = [...phrases].filter(phrase => /[А-Яа-яЁё]/.test(phrase) &&
    (!translations.has(phrase) || /[А-Яа-яЁё]/.test(translations.get(phrase))));
  assert.deepEqual(missing, []);
});
