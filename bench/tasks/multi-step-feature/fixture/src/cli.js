const { load, save, addItem, listItems } = require('./store.js');

function runCommand(args, file = 'todo.json') {
  const [cmd, ...rest] = args;
  const store = load(file);
  if (cmd === 'add') {
    const item = addItem(store, rest.join(' '));
    save(file, store);
    return [`added ${item.id}`];
  }
  if (cmd === 'list') {
    return listItems(store);
  }
  throw new Error(`unknown command: ${cmd}`);
}

if (require.main === module) {
  for (const line of runCommand(process.argv.slice(2))) console.log(line);
}
module.exports = { runCommand };
