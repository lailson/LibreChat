const esModules = [
  'openid-client',
  'oauth4webapi',
  'jose',
  '@langchain/langgraph',
  '@langchain/langgraph-checkpoint',
  '@langchain/langgraph-sdk',
  '@mistralai/mistralai',
  'uuid',
  'sanitize-html',
  'htmlparser2',
  'domhandler',
  'domelementtype',
  'domutils',
  'dom-serializer',
  'entities',
].join('|');

module.exports = {
  testEnvironment: 'node',
  // Run by their own config in the `Tests (tenant invasion)` job, next to a real Meili.
  testPathIgnorePatterns: ['/node_modules/', '/test/tenant-invasion/'],
  clearMocks: true,
  roots: ['<rootDir>'],
  coverageDirectory: 'coverage',
  // 4 fixos (não %): os 3 runners self-hosted compartilham UMA caixa de 30GB
  // com desktop ativo; '50%' virava 8 workers por runner = 24 vivos + mongods,
  // despejando page cache e thrashando I/O (incidente 15/09 à noite). Vale
  // INTENCIONALMENTE para dev local e para o pre-push: o hook roda no mesmo
  // host dos runners e os dois já colidiram (ver /tmp por run nos specs).
  maxWorkers: 4,
  // Recicla worker ocioso acima de 1G: o cgroup do runner (MemoryMax 6G,
  // limite runtime de 15/09) não comporta 4 workers acumulando heap de suites
  // grandes (a de agents chegou a 1,5G sozinha).
  workerIdleMemoryLimit: '1GB',
  testTimeout: 30000, // 30 seconds timeout for all tests
  setupFiles: [
    './test/jestSetup.js',
    './test/__mocks__/logger.js',
    '<rootDir>/../config/jest.setup.mongo.cjs',
  ],
  moduleNameMapper: {
    '~/(.*)': '<rootDir>/$1',
    '~/data/auth.json': '<rootDir>/__mocks__/auth.mock.json',
    '^openid-client/passport$': '<rootDir>/test/__mocks__/openid-client-passport.js',
    '^openid-client$': '<rootDir>/test/__mocks__/openid-client.js',
  },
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
};
