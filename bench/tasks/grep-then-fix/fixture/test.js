const assert = require('node:assert');
const { receipt } = require('./src/receipt.js');

const lines = receipt([
  { name: 'apple', price: 0.1 },
  { name: 'pear', price: 0.2 },
]);
assert.deepStrictEqual(lines, ['apple: $0.10', 'pear: $0.20', 'total: $0.30']);

const single = receipt([{ name: 'melon', price: 10.5 }]);
assert.deepStrictEqual(single, ['melon: $10.50', 'total: $10.50']);
console.log('ok');
