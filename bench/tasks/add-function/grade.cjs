// Held-out grader: visible cases plus whitespace-collapsing edge cases.
const assert = require('node:assert');
const path = require('node:path');

const { slugify, truncateWords } = require(path.resolve('lib/text.js'));

assert.strictEqual(typeof truncateWords, 'function');
assert.strictEqual(slugify('Hello, World!'), 'hello-world');
assert.strictEqual(truncateWords('one two three four', 2), 'one two…');
assert.strictEqual(truncateWords('one two', 5), 'one two');
assert.strictEqual(truncateWords('', 3), '');
assert.strictEqual(truncateWords('a  b   c', 2), 'a b…');
assert.strictEqual(truncateWords('one two three', 3), 'one two three');
console.log('grade ok');
