#!/usr/bin/env node
/*
 * Ratchet de tsc no client — o sensor da classe "tipo sabia e calou".
 *
 * O crash de 12/09 (codeApiKeyForm órfão do provider 0.8.6) passou pelo
 * build (vite transpila, não typechecka) e pela suíte (o spec mockava a
 * forma antiga). O tsc TERIA acusado — TS2332 no destructure — mas o
 * client carrega um baseline de erros pré-existentes que impede um gate
 * duro. O ratchet é o meio-termo: o baseline fica congelado em arquivo;
 * ASSINATURAS NOVAS fecham a CI, as antigas não. Diminuir o baseline é
 * melhoria (rodar com --update após consertos move a cerca).
 *
 * Assinatura = "caminho:linha:col código" — imune a reordenamento de
 * output e a mudança de mensagem; sensível a erro novo em arquivo novo.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const baselinePath = path.join(__dirname, 'tsc-baseline-client.txt');
const UPDATE = process.argv.includes('--update');

// tsc sai com código 2 quando HÁ erros — que é o estado normal aqui (baseline
// não-zero). execSync lança nesse caso; o stdout da exceção carrega o diagnóstico.
let saida;
try {
  saida = execSync('npx tsc --noEmit', {
    cwd: path.join(repoRoot, 'client'),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).toString();
} catch (err) {
  saida = (err.stdout || '').toString();
  if (!saida.trim()) {
    // stdout vazio com falha = problema de execução (tsc ausente, OOM), não erros de tipo
    console.error(`tsc-ratchet: tsc falhou sem diagnóstico — ${err.message}`);
    process.exit(2);
  }
}

const assinaturas = new Set(
  saida
    .split('\n')
    .map((l) => l.match(/^([^(]+)\((\d+),(\d+)\): error (TS\d+):/))
    .filter(Boolean)
    .map((m) => `${m[1]}:${m[2]}:${m[3]} ${m[4]}`),
);

if (UPDATE) {
  fs.writeFileSync(baselinePath, [...assinaturas].sort().join('\n') + '\n', 'utf8');
  console.log(`tsc-ratchet: baseline atualizado — ${assinaturas.size} assinaturas`);
  process.exit(0);
}

const baseline = new Set(
  fs
    .readFileSync(baselinePath, 'utf8')
    .split('\n')
    .filter(Boolean),
);

const novas = [...assinaturas].filter((a) => !baseline.has(a));
const curadas = [...baseline].filter((a) => !assinaturas.has(a));

for (const n of novas) {
  console.error(`NOVO ERRO DE TIPO: ${n}`);
}
if (curadas.length > 0) {
  console.log(`tsc-ratchet: ${curadas.length} assinatura(s) do baseline curada(s) — rode com --update para mover a cerca`);
}
if (novas.length > 0) {
  console.error(
    `\ntsc-ratchet: ${novas.length} erro(s) novo(s) de tipo — a classe do crash do codeApiKeyForm. Conserte, ou justifique e rode --update.`,
  );
  process.exit(1);
}
console.log(
  `tsc-ratchet: ${assinaturas.size} erros de baseline, 0 novos (classe do crash de 12/09 fechada)`,
);
