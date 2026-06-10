const { loadCfg } = require('./config.js');

function appName(file) {
  const cfg = loadCfg(file);
  return cfg.name || 'unnamed';
}

module.exports = { appName };
