const esModules = [
  '@langchain/langgraph',
  '@langchain/langgraph-checkpoint',
  '@langchain/langgraph-sdk',
  '@mistralai/mistralai',
  'domelementtype',
  'domhandler',
  'dom-serializer',
  'domutils',
  'entities',
  'htmlparser2',
  'sanitize-html',
  'uuid',
].join('|');

export default {
  collectCoverageFrom: ['src/**/*.{js,jsx,ts,tsx}', '!<rootDir>/node_modules/'],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/',
    '\\.dev\\.ts$',
    '\\.helper\\.ts$',
    '\\.helper\\.d\\.ts$',
    '/__tests__/helpers/',
    '\\.manual\\.spec\\.[jt]sx?$',
  ],
  coverageReporters: ['text', 'cobertura'],
  testResultsProcessor: 'jest-junit',
  transform: {
    '\\.[jt]sx?$': [
      'babel-jest',
      {
        presets: [
          ['@babel/preset-env', { targets: { node: 'current' } }],
          '@babel/preset-typescript',
        ],
      },
    ],
  },
  transformIgnorePatterns: [`/node_modules/(?!(${esModules})/).*/`],
  moduleNameMapper: {
    '^@librechat/data-schemas$': '<rootDir>/../data-schemas/dist/index.cjs',
    '^@src/(.*)$': '<rootDir>/src/$1',
    '~/(.*)': '<rootDir>/src/$1',
  },
  // coverageThreshold: {
  //   global: {
  //     statements: 58,
  //     branches: 49,
  //     functions: 50,
  //     lines: 57,
  //   },
  // },
  setupFiles: [
    '<rootDir>/jest.setup.cjs',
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
  // (os *-tenant, como references.retention-tenant) passou do teto sob carga
  // em 09-10/11, e o launchTimeout de 20 s de config/jest.setup.mongo.cjs
  // precisa caber nele.
  testTimeout: 30000,
};
