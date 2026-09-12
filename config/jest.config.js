/** Jest project for the root config/ entrypoint + ops scripts (plain CJS, node). */
module.exports = {
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>'],
  testMatch: ['<rootDir>/__tests__/**/*.spec.js'],
  clearMocks: true,
  transform: {},
  // Os scripts de ops resolvem `~/` contra `api/` (ver os requires em
  // migrate-prompt-permissions.js). Sem este mapa, o spec correspondente morre
  // em "Cannot find module '~/db/models'" — e morreu por tempo indeterminado,
  // porque nenhum script do repo rodava este projeto jest.
  moduleNameMapper: {
    '^~/(.*)$': '<rootDir>/../api/$1',
  },
};
