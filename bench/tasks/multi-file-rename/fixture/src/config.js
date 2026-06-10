const fs = require('node:fs');

function loadCfg(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

module.exports = { loadCfg };
