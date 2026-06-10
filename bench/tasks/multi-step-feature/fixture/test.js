const assert = require('node:assert');
const fs = require('node:fs');
const { addItem, completeItem, listItems } = require('./src/store.js');

const store = { nextId: 1, items: [] };
addItem(store, 'buy milk');
addItem(store, 'write tests');
completeItem(store, 1);
assert.deepStrictEqual(listItems(store), ['[x] 1. buy milk', '[ ] 2. write tests']);
assert.throws(() => completeItem(store, 99));

const { runCommand } = require('./src/cli.js');
const file = 'todo-test.json';
fs.rmSync(file, { force: true });
runCommand(['add', 'task one'], file);
assert.deepStrictEqual(runCommand(['complete', '1'], file), ['completed 1']);
assert.deepStrictEqual(runCommand(['list'], file), ['[x] 1. task one']);
console.log('ok');
