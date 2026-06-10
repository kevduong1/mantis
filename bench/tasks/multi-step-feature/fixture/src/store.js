const fs = require('node:fs');

function load(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { nextId: 1, items: [] };
  }
}

function save(file, store) {
  fs.writeFileSync(file, JSON.stringify(store, null, 2));
}

function addItem(store, text) {
  const item = { id: store.nextId, text, done: false };
  store.nextId += 1;
  store.items.push(item);
  return item;
}

function listItems(store) {
  return store.items.map((item) => `${item.done ? '[x]' : '[ ]'} ${item.id}. ${item.text}`);
}

module.exports = { load, save, addItem, listItems };
