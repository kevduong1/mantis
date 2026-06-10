// Held-out grader: store API + CLI dispatch, including the error path.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { addItem, completeItem, listItems } = require(path.resolve('src/store.js'));
const store = { nextId: 1, items: [] };
addItem(store, 'one');
addItem(store, 'two');
completeItem(store, 2);
assert.deepStrictEqual(listItems(store), ['[ ] 1. one', '[x] 2. two']);
assert.throws(() => completeItem(store, 42));

const { runCommand } = require(path.resolve('src/cli.js'));
const file = path.resolve('grade-todo.json');
fs.rmSync(file, { force: true });
runCommand(['add', 'walk dog'], file);
runCommand(['add', 'water plants'], file);
runCommand(['complete', '1'], file);
assert.deepStrictEqual(runCommand(['list'], file), ['[x] 1. walk dog', '[ ] 2. water plants']);
console.log('grade ok');
