export default {
  collectCoverageFrom: ['src/**/*.{js,jsx,ts,tsx}', '!<rootDir>/node_modules/'],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '/misc/'],
  transformIgnorePatterns: [
    '/node_modules/(?!mdast-util-|micromark|decode-named-character-reference|devlop|longest-streak|unist-util-|zwitch|character-(?:entities|reference)|parse-entities|stringify-entities|is-(?:alphanumerical|alphabetical|decimal|hexadecimal)|ccount|markdown-table|escape-string-regexp)',
  ],
  coverageReporters: ['text', 'cobertura'],
  testResultsProcessor: 'jest-junit',
  moduleNameMapper: {
    '^@src/(.*)$': '<rootDir>/src/$1',
    '^~/(.*)$': '<rootDir>/src/$1',
    // jest-junit aninha uuid@14 (ESM-only) e o resolve dele quebra o CJS do
    // jest; os specs querem o uuid@11 da raiz do workspace.
    // (Perdido na travessia 0.8.8 em 2fec80a49; restaurado em 17/09.)
    '^uuid$': '<rootDir>/../../node_modules/uuid',
  },
  // coverageThreshold: {
  //   global: {
  //     statements: 58,
  //     branches: 49,
  //     functions: 50,
  //     lines: 57,
  //   },
  // },
  // Download the in-memory MongoDB binary once, before workers fork: on a cold
  // cache the parallel downloads race their final rename and fail whole suites.
  globalSetup: '<rootDir>/jest.globalSetup.mjs',
  setupFiles: [
    '<rootDir>/../../config/jest.setup.logging.cjs',
    '<rootDir>/../../config/jest.setup.mongo.cjs',
  ],
  // 4 fixos (não %): os 3 runners self-hosted compartilham UMA caixa de 30GB
  // com desktop ativo; '50%' virava 8 workers por runner = 24 vivos + mongods,
  // despejando page cache e thrashando I/O (incidente 15/09 à noite).
  maxWorkers: 4,
  // Recicla worker ocioso >1G — o cgroup do runner (MemoryMax 6G) matava
  // workers a SIGKILL quando 4 acumulavam heap de suites grandes com o
  // desktop ativo (incidentes 16/09 01h). Igual ao api/jest.config.js.
  workerIdleMemoryLimit: '1GB',
  restoreMocks: true,
  // 30 s, como api e config: o `beforeAll` com `MongoMemoryServer.create()`
  // (share.test e os *-tenant) passou do teto sob carga em 09-10/11, e o
  // launchTimeout de 20 s de config/jest.setup.mongo.cjs precisa caber nele.
  testTimeout: 30000,
};
