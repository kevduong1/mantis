const assert = require('node:assert');
const config = require('./src/config.js');

assert.strictEqual(typeof config.loadConfig, 'function');
assert.strictEqual(config.loadCfg, undefined);
assert.deepStrictEqual(config.loadConfig('does-not-exist.json'), {});

const { appName } = require('./src/app.js');
assert.strictEqual(appName('does-not-exist.json'), 'unnamed');
console.log('ok');
