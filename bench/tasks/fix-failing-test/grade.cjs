// Held-out grader: runs against the model's working copy (cwd = tmpdir).
const assert = require('node:assert');
const path = require('node:path');

const { mean, median } = require(path.resolve('lib/stats.js'));

assert.strictEqual(median([3, 1, 2]), 2);
assert.strictEqual(median([4, 1, 3, 2]), 2.5);
assert.strictEqual(median([9, 7]), 8);
assert.strictEqual(median([5]), 5);
assert.strictEqual(mean([2, 4]), 3);
console.log('grade ok');
