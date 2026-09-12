#!/usr/bin/env node
/*
 * Smoke de require() para config/ — o sensor do caminho sem sensor.
 *
 * Os cinco scripts de billing (refund, check-pricing-errors, verify-model-routing,
 * cost-reports) quebraram no merge 0.8.5 apontando para api/models/tx, que virou
 * fábrica em packages/data-schemas — e sobreviveram uma versão inteira porque
 * config/ não estava em filtro nenhum do CI e os scripts só rodam com Mongo vivo,
 * então nenhum teste os exige. Executá-los aqui não é opção (conectam e saem com
 * código próprio); RESOLVER os requires literais é o mínimo que se pode cobrir
 * sem infra: um require morto não chega a abrir em produção para falhar.
 *
 * Registra o mesmo alias que os próprios scripts ('~' → api/, de api/package.json),
 * então '~/models' aqui resolve exatamente como resolve em config/refund-*.js.
 */
const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..');

// Pacotes do workspace resolvem por nome mesmo SEM build local: o entry point
// deles (ex. librechat-data-provider → dist/index.js) só existe depois de
// construir. A existência do pacote é o que um working copy limpo pode garantir.
const nomesWorkspace = new Set();
for (const dir of fs.readdirSync(path.join(repoRoot, 'packages'))) {
  const pkgJson = path.join(repoRoot, 'packages', dir, 'package.json');
  if (fs.existsSync(pkgJson)) {
    nomesWorkspace.add(JSON.parse(fs.readFileSync(pkgJson, 'utf8')).name);
  }
}

// Zero dependências (nem module-alias): este smoke roda no workflow-guard, que
// só tem checkout + node. O alias '~' dos scripts é reimplementado aqui —
// api/package.json o declara como "~": "." — então '~/models' resolve contra api/.
// Por caminho ABSOLUTO: require.resolve de especificador nu ignora `paths`.
const resolveReq = (spec) => {
  if (spec.startsWith('~')) {
    const dentro = spec.replace(/^~\/?/, '');
    try {
      require.resolve(path.join(repoRoot, 'api', dentro));
      return true;
    } catch {
      return false;
    }
  }
  try {
    require.resolve(spec, { paths: [path.join(repoRoot, 'config')] });
    return true;
  } catch {
    return false;
  }
};

const requireRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const configDir = path.join(repoRoot, 'config');
const falhas = [];
let checados = 0;
let arquivos = 0;

for (const arquivo of fs.readdirSync(configDir).sort()) {
  if (!arquivo.endsWith('.js')) {
    continue;
  }
  arquivos++;
  const conteudo = fs.readFileSync(path.join(configDir, arquivo), 'utf8');
  let m;
  while ((m = requireRe.exec(conteudo)) !== null) {
    checados++;
    if (!resolveReq(m[1]) && !nomesWorkspace.has(m[1])) {
      falhas.push(`${arquivo}: require('${m[1]}') não resolve`);
    }
  }
}

if (falhas.length > 0) {
  console.error(`config/ smoke: ${falhas.length} de ${checados} requires quebrados`);
  for (const f of falhas) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}
console.log(`config/ smoke: ${checados} requires literais resolvem (${arquivos} arquivos)`);
