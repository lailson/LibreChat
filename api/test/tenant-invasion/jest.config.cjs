module.exports = {
  ...require('../../jest.config'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/tenant-invasion/*.spec.js'],
  testPathIgnorePatterns: [],
  reporters: ['default', '<rootDir>/test/tenant-invasion/reporter.cjs'],
  maxWorkers: 1,
};
