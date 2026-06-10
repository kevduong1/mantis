// Held-out grader: two-decimal formatting through the public receipt path.
const assert = require('node:assert');
const path = require('node:path');

const { formatPrice } = require(path.resolve('src/util/money.js'));
assert.strictEqual(formatPrice(10.5), '$10.50');
assert.strictEqual(formatPrice(0.1 + 0.2), '$0.30');
assert.strictEqual(formatPrice(3), '$3.00');

const { receipt } = require(path.resolve('src/receipt.js'));
const lines = receipt([
  { name: 'apple', price: 0.1 },
  { name: 'pear', price: 0.2 },
]);
assert.strictEqual(lines[lines.length - 1], 'total: $0.30');
console.log('grade ok');
