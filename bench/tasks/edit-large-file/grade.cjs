// Held-out grader for the large-file lookup bug.
const assert = require('node:assert');
const path = require('node:path');

const { describe, listCodes } = require(path.resolve('lib/codes.js'));

assert.strictEqual(describe('C001'), 'status code C001 (group 1, slot 1)');
assert.strictEqual(describe('C250'), 'status code C250 (group 25, slot 10)');
assert.strictEqual(describe('C300'), 'status code C300 (group 30, slot 10)');
assert.strictEqual(describe('NOPE'), undefined);
assert.strictEqual(listCodes().length, 300);
console.log('grade ok');
