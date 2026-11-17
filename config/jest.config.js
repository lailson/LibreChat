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
  setupFiles: ['<rootDir>/jest.setup.mongo.cjs'],
  // Sem estes dois, o projeto herdava os padrões do jest: workers = núcleos - 1
  // (15 nesta caixa, cada um subindo um mongod) e 5 s por hook. Em 09-10/11 o
  // `beforeAll` com `MongoMemoryServer.create()` dos specs *-tenant e de
  // migrate-code-file-duplicates passou dos 5 s sob carga dezenas de vezes
  // (run 42916272713: 22 hooks), sempre verdes isolados. Os mesmos 30 s e o
  // mesmo teto de 2 workers que a suíte de api usa no CI.
  maxWorkers: 2,
  testTimeout: 30000,
};
