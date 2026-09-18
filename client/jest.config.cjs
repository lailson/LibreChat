/** v0.8.8-rc2 */

/**
 * NÃO fixe o locale para rodar esta suíte — nem por `LC_ALL` no script, nem
 * por patch de `Intl`. Foi a primeira saída tentada em 18/09 e é uma
 * armadilha: os runners self-hosted são a máquina de trabalho, com
 * `LANG=pt_BR.UTF-8`, então cravar en-US no `test:ci` faria o CI passar
 * enquanto quem roda `npx jest` (o fluxo que o CLAUDE.md documenta) veria
 * vermelho. Trocaria um teste acoplado ao locale por uma assimetria entre o
 * portão de quem commita e o de quem revisa.
 *
 * O produto formata com o locale do runtime de PROPÓSITO —
 * `Intl.NumberFormat(undefined, …)` e `toLocaleString(undefined, …)` existem
 * para que um brasileiro leia "1 mil" e "09:00". Quem não pode depender do
 * ambiente é o TESTE: ou deriva o esperado do mesmo formatador do produto, ou
 * afirma a propriedade (interpolou, continua visível) em vez do texto exato.
 *
 * Dois specs faziam isso errado e reprovavam aqui — `Breakdown` esperando
 * "1K / 2K", `ProviderKeyRow` esperando "09:00:00" —, e o relatório do CI
 * vermelho de 17/09 já listava "um teste de locale" entre os sintomas
 * atribuídos ao OOM. Ambos agora passam em pt-BR, en-US e fr-FR.
 *
 * Detalhe que custa uma rodada: em pt-BR o `notation: 'compact'` separa com
 * ESPAÇO NÃO SEPARÁVEL (U+00A0). `getByText` exato falha contra um literal com
 * espaço comum, e as duas strings são indistinguíveis impressas.
 */
module.exports = {
  roots: ['<rootDir>/src'],
  testEnvironment: 'jsdom',
  testEnvironmentOptions: {
    url: 'http://localhost:3080',
  },
  collectCoverage: true,
  collectCoverageFrom: [
    'src/**/*.{js,jsx,ts,tsx}',
    '!<rootDir>/node_modules/',
    '!src/**/*.css.d.ts',
    '!src/**/*.d.ts',
  ],
  coveragePathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/test/setupTests.js'],
  //  Todo: Add coverageThreshold once we have enough coverage
  //  Note: eventually we want to have these values set to 80%
  // coverageThreshold: {
  //   global: {
  //     functions: 9,
  //     lines: 40,
  //     statements: 40,
  //     branches: 12,
  //   },
  // },
  moduleNameMapper: {
    '\\.(css)$': 'identity-obj-proxy',
    /** Mirror the vite resolve.alias so tests parse math with the same tokenizer as production. */
    '^micromark-extension-math$': 'micromark-extension-llm-math',
    '\\.(jpg|jpeg|png|gif|eot|otf|webp|svg|ttf|woff|woff2|mp4|webm|wav|mp3|m4a|aac|oga)$':
      'jest-file-loader',
    '^test/(.*)$': '<rootDir>/test/$1',
    '^~/(.*)$': '<rootDir>/src/$1',
    '^librechat-data-provider/react-query$':
      '<rootDir>/../node_modules/librechat-data-provider/src/react-query',
  },
  // 4 fixos (não %): caixa compartilhada pelos 3 runners — ver api/jest.config.js
  maxWorkers: 4,
  /** Coverage maps accumulate for the life of a worker, so a long run can push
   * a worker past a gigabyte and get it killed by the OS, which fails whatever
   * suite it was holding. Recycling bloated workers also avoids swap thrash. */
  workerIdleMemoryLimit: '800MB',
  restoreMocks: true,
  testResultsProcessor: 'jest-junit',
  coverageReporters: ['text', 'cobertura', 'lcov'],
  resolver: '<rootDir>/jest.resolver.cjs',
  transform: {
    '\\.[jt]sx?$': 'babel-jest',
    '\\.(jpg|jpeg|png|gif|eot|otf|webp|svg|ttf|woff|woff2|mp4|webm|wav|mp3|m4a|aac|oga)$':
      'jest-file-loader',
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(@ariakit/react-components|@ariakit/react-utils|@ariakit/react-store|@ariakit/components|@ariakit/store|@ariakit/utils|@zattoo/use-double-click|@dicebear|@react-dnd|react-dnd.*|dnd-core|filenamify|filename-reserved-regex|heic-to|lowlight|highlight\\.js|fault|react-markdown|unified|bail|trough|devlop|is-.*|parse-entities|stringify-entities|character-.*|trim-lines|style-to-object|inline-style-parser|html-url-attributes|escape-string-regexp|longest-streak|zwitch|ccount|markdown-table|comma-separated-tokens|space-separated-tokens|web-namespaces|property-information|remark-.*|rehype-.*|recma-.*|hast.*|mdast-.*|unist-.*|vfile.*|micromark.*|estree-util-.*|decode-named-character-reference)/)/',
  ],
  setupFiles: ['<rootDir>/test/polyfills.js'],
  setupFilesAfterEnv: ['@testing-library/jest-dom/extend-expect', '<rootDir>/test/setupTests.js'],
  clearMocks: true,
};
