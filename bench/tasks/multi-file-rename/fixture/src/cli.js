const { loadCfg } = require('./config.js');
const { appName } = require('./app.js');

function main(args) {
  const file = args[0] || 'app.json';
  const cfg = loadCfg(file);
  console.log(`${appName(file)} v${cfg.version || '0.0.0'}`);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { main };
