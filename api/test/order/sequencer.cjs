const path = require('path');
const sequences = require('./sequences.cjs');

/* @jest/test-sequencer is nested under jest, not hoisted: resolve it from there, so it is jest's own copy. */
const jestDir = path.dirname(require.resolve('jest/package.json'));
const Sequencer = require(require.resolve('@jest/test-sequencer', { paths: [jestDir] })).default;

const apiRoot = path.resolve(__dirname, '../..');
const order = sequences.flatMap(({ warm, targets }) => [warm, ...targets]);

/** Runs the suites in the order `sequences.cjs` lists, and fails if one is missing. */
class OrderSequencer extends Sequencer {
  sort(tests) {
    const rank = (test) => order.indexOf(path.relative(apiRoot, test.path));
    const found = new Set(tests.map((test) => path.relative(apiRoot, test.path)));
    const missing = order.filter((suite) => !found.has(suite));
    if (missing.length > 0) {
      throw new Error(`test/order: suites not found: ${missing.join(', ')}`);
    }
    return [...tests].sort((a, b) => rank(a) - rank(b));
  }
}

module.exports = OrderSequencer;
