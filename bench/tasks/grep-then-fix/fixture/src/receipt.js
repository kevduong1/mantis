const { cartTotal } = require('./cart.js');
const { formatPrice } = require('./util/money.js');

function receipt(items) {
  const lines = items.map((item) => `${item.name}: ${formatPrice(item.price)}`);
  lines.push(`total: ${formatPrice(cartTotal(items))}`);
  return lines;
}

module.exports = { receipt };
