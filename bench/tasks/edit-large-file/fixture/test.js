const assert = require('node:assert');
const { describe, listCodes } = require('./lib/codes.js');

assert.strictEqual(listCodes().length, 300);
assert.strictEqual(describe('C001'), 'status code C001 (group 1, slot 1)');
assert.strictEqual(describe('C123'), 'status code C123 (group 13, slot 3)');
assert.strictEqual(describe('NOPE'), undefined);
console.log('ok');
