module.exports = {
  collectCoverageFrom: ['src/**/*.{js,jsx,ts,tsx}', '!<rootDir>/node_modules/'],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  coverageReporters: ['text', 'cobertura'],
  testResultsProcessor: 'jest-junit',
  moduleNameMapper: {
    '^@src/(.*)$': '<rootDir>/src/$1',
  },
  // coverageThreshold: {
  //   global: {
  //     statements: 58,
  //     branches: 49,
  //     functions: 50,
  //     lines: 57,
  //   },
  // },
  // 4 fixos (não %): os 3 runners self-hosted compartilham UMA caixa de 30GB
  // com desktop ativo; '50%' virava 8 workers por runner = 24 vivos + mongods,
  // despejando page cache e thrashando I/O (incidente 15/09 à noite).
  maxWorkers: 4,
  // Recicla worker ocioso >1G — o cgroup do runner (MemoryMax 6G) matava
  // workers a SIGKILL quando 4 acumulavam heap de suites grandes com o
  // desktop ativo (incidentes 16/09 01h). Igual ao api/jest.config.js.
  workerIdleMemoryLimit: '1GB',
  restoreMocks: true,
};
