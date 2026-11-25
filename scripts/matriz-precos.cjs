#!/usr/bin/env node
// Development-only snapshot; the runner verifies the source hash before using it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(
  path.join(__dirname, '../packages/data-schemas/src/methods/tx.ts'),
  'utf8',
);
const tabela = {};
vm.runInNewContext(
  ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
  { exports: tabela },
);
const { tokenValues, premiumTokenValues, datedTokenValues, toolCallValues } = tabela;
fs.writeFileSync(
  path.join(__dirname, 'sentinelas/fixtures/precos.json'),
  JSON.stringify(
    {
      sha256: crypto.createHash('sha256').update(source).digest('hex'),
      tokenValues,
      premiumTokenValues,
      datedTokenValues,
      toolCallValues,
    },
    null,
    2,
  ) + '\n',
);
