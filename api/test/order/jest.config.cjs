const sequences = require('./sequences.cjs');

/**
 * Same worker, fixed order: every suite in `sequences.cjs` shares one resolver,
 * as suites that land on the same CI worker do. Run with `npm run test:order`.
 */
module.exports = {
  ...require('../../jest.config'),
  rootDir: '../..',
  testMatch: sequences
    .flatMap(({ warm, targets }) => [warm, ...targets])
    .map((suite) => `<rootDir>/${suite}`),
  testSequencer: '<rootDir>/test/order/sequencer.cjs',
  maxWorkers: 1,
};
