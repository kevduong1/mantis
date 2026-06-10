const assert = require('node:assert');
const { slugify, truncateWords } = require('./lib/text.js');

assert.strictEqual(slugify('Hello, World!'), 'hello-world');
assert.strictEqual(truncateWords('one two three four', 2), 'one two…');
assert.strictEqual(truncateWords('one two', 5), 'one two');
assert.strictEqual(truncateWords('', 3), '');
console.log('ok');
