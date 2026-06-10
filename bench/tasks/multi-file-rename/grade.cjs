// Held-out grader: new name works everywhere, old name is fully gone.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const config = require(path.resolve('src/config.js'));
assert.strictEqual(typeof config.loadConfig, 'function', 'loadConfig must be exported');
assert.strictEqual(config.loadCfg, undefined, 'loadCfg must be gone');
assert.deepStrictEqual(config.loadConfig('does-not-exist.json'), {});

const { appName } = require(path.resolve('src/app.js'));
assert.strictEqual(appName('does-not-exist.json'), 'unnamed');

require(path.resolve('src/cli.js')); // must still load cleanly

for (const file of fs.readdirSync(path.resolve('src'))) {
  const text = fs.readFileSync(path.resolve('src', file), 'utf8');
  assert.ok(!text.includes('loadCfg'), `${file} still mentions loadCfg`);
}
console.log('grade ok');
