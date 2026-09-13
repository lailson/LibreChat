#!/usr/bin/env node
/**
 * fork-audit — auditoria de árvore inteira pós-merge (Fase 2 do plano 0.8.8).
 *
 * O merge 0.8.6 substituiu código do fork por código do upstream em arquivos
 * SEM conflito textual, três vezes (crash do chat input, chaves i18n, sidebar).
 * O git não acusa; as suítes só pegam o que têm caminho. Este script é a
 * camada de árvore inteira: cada arquivo que o fork customizou E que o
 * upstream toca na travessia é conferido.
 *
 * Uso (régua no docs/labschat/fork-audit-especificacao.md, labschat-ansible):
 *   node scripts/fork-audit.cjs \
 *     --base <merge-base> --target librechat-v<TAG-ALVO> \
 *     --pre-merge <SHA do fork antes do merge> --post-merge HEAD \
 *     [--manifest-out fork-audit/manifest-<tag>.txt] \
 *     [--allowlist fork-audit/allowlist-<tag>.json] \
 *     [--report fork-audit/report-<tag>.md]
 *
 * Camadas:
 *   Tier A — contratos (fork-audit/contracts.json): regex que o arquivo
 *            pós-merge DEVE conter. Vermelho duro, sem allowlist: contrato é
 *            contrato (DECISIONS #1–#9); invalidação real = reabrir decisão.
 *   Tier B — perda de linhas do fork: linha presente no pre-merge, ausente no
 *            upstream-alvo e ausente no pós-merge = perdida na travessia.
 *            Aceitável apenas via allowlist (path → {maxLost, motivo}).
 *
 * Exit 0 = travessia pode fechar. Exit 1 = vermelho (relatório diz onde).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..');

function git(...args) {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function gitMaybe(ref, file) {
  try {
    // stdio pipe: o "fatal: path não existe" do git é esperado aqui (arquivo
    // ausente num dos lados) e não pode sujar a saída do relatório.
    return execFileSync('git', ['show', `${ref}:${file}`], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    out[key] = argv[i + 1];
  }
  const required = ['base', 'target', 'pre-merge', 'post-merge'];
  for (const r of required) {
    if (!out[r]) {
      console.error(`fork-audit: falta --${r} (obrigatórios: ${required.join(' ')})`);
      process.exit(2);
    }
  }
  // valida que os refs existem antes de trabalhar (erro legível em vez de stack)
  for (const r of required) {
    try {
      git('rev-parse', '--verify', `${out[r]}^{commit}`);
    } catch {
      console.error(`fork-audit: ref inválida: --${r} ${out[r]}`);
      process.exit(2);
    }
  }
  return out;
}

/** Linha "conteúdo" para comparação: sem whitespace das pontas; vazias e
 *  triviais (só pontuação/chaves de escopo) ficam de fora — indentação não é
 *  perda, e `}` sozinho não significa nada. */
function meaningfulLines(content) {
  const set = new Set();
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line || /^[{}[\],;]+$/.test(line)) {
      continue;
    }
    set.add(line);
  }
  return set;
}

/** Caminho de saída: absoluto como veio; relativo, relativo ao repo. */
function outputPath(p) {
  return path.isAbsolute(p) ? p : path.join(REPO, p);
}

function main() {
  const args = parseArgs(process.argv);
  const contractsPath = path.join(REPO, 'fork-audit', 'contracts.json');
  const contracts = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));

  const allowlist =
    args.allowlist && fs.existsSync(args.allowlist)
      ? JSON.parse(fs.readFileSync(args.allowlist, 'utf8'))
      : {};

  // --- manifest: interseção do que o fork customizou × do que o upstream toca
  const forkSide = git('diff', '--name-only', `${args.base}..${args['pre-merge']}`)
    .split('\n')
    .filter(Boolean);
  const upSide = git('diff', '--name-only', `${args.base}..${args.target}`)
    .split('\n')
    .filter(Boolean);
  const manifest = [...new Set(forkSide)].filter((f) => upSide.includes(f));

  if (args['manifest-out']) {
    const out = outputPath(args['manifest-out']);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, manifest.join('\n') + '\n');
  }

  const tierA = []; // {file, pattern}
  const tierB = []; // {file, lost: [lines], excess: n}
  const notes = [];

  // --- Tier A: contratos valem sempre, manifest ou não
  for (const [file, patterns] of Object.entries(contracts)) {
    if (file === 'comment') {
      continue;
    }
    const post = gitMaybe(args['post-merge'], file);
    if (post === null) {
      tierA.push({ file, pattern: '(arquivo inteiro)', motivo: 'arquivo ausente no pós-merge' });
      continue;
    }
    for (const pattern of patterns) {
      let re;
      try {
        re = new RegExp(pattern);
      } catch {
        notes.push(`regex inválida em contracts.json (${file}): ${pattern} — ignorada`);
        continue;
      }
      if (!re.test(post)) {
        tierA.push({ file, pattern });
      }
    }
  }

  // --- Tier B: perda de linhas do fork nos arquivos da travessia
  let checked = 0;
  for (const file of manifest) {
    if (/^(package-lock\.json|bun\.lock|.*\/dist\/|.*junit\.xml)/.test(file)) {
      continue; // lockfiles e build outputs se regeneram, nunca se mergeiam
    }
    const pre = gitMaybe(args['pre-merge'], file);
    if (pre === null) {
      continue; // fork não tinha conteúdo próprio aqui (criou/deletou)
    }
    const target = gitMaybe(args.target, file);
    const post = gitMaybe(args['post-merge'], file);
    const preLines = meaningfulLines(pre);
    if (preLines.size === 0) {
      continue;
    }
    const upLines = target ? meaningfulLines(target) : new Set();
    const postLines = post ? meaningfulLines(post) : new Set();

    const lost = [...preLines].filter((l) => !upLines.has(l) && !postLines.has(l));
    if (lost.length === 0) {
      checked += 1;
      continue;
    }

    const allow = allowlist[file];
    const permitted = allow && Number.isFinite(allow.maxLost) ? allow.maxLost : 0;
    if (lost.length > permitted) {
      tierB.push({
        file,
        lost: lost.slice(0, 5),
        total: lost.length,
        permitidas: permitted,
        motivo: allow ? allow.motivo : null,
      });
    } else if (lost.length > 0) {
      notes.push(
        `${file}: ${lost.length} linha(s) perdidas DENTRO da allowlist (${allow.motivo || 'sem motivo'})`,
      );
    }
    checked += 1;
  }

  // --- relatório
  const lines = [];
  lines.push(`# fork-audit — ${new Date().toISOString()}`);
  lines.push('');
  lines.push(`- base: \`${args.base}\` · target: \`${args.target}\``);
  lines.push(`- pre-merge: \`${args['pre-merge']}\` · post-merge: \`${args['post-merge']}\``);
  lines.push(
    `- manifest: ${manifest.length} arquivo(s) em colisão (${checked} auditados no Tier B)`,
  );
  lines.push('');
  lines.push(`## Tier A — contratos violados: ${tierA.length}`);
  for (const f of tierA) {
    lines.push(`- \`${f.file}\`: faltando \`${f.pattern}\`${f.motivo ? ` — ${f.motivo}` : ''}`);
  }
  lines.push('');
  lines.push(`## Tier B — perdas de linhas do fork fora da allowlist: ${tierB.length}`);
  for (const f of tierB) {
    lines.push(`- \`${f.file}\`: ${f.total} linha(s) perdida(s) (permitidas: ${f.permitidas})`);
    for (const l of f.lost) {
      lines.push(`  - \`${l.slice(0, 120)}\``);
    }
  }
  if (notes.length) {
    lines.push('');
    lines.push('## Notas');
    for (const n of notes) {
      lines.push(`- ${n}`);
    }
  }
  lines.push('');
  lines.push(
    tierA.length === 0 && tierB.length === 0
      ? '**VERDE — a travessia pode fechar.**'
      : '**VERMELHO — resolver acima antes de fechar a travessia.**',
  );

  const report = lines.join('\n') + '\n';
  if (args.report) {
    const out = outputPath(args.report);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, report);
  }
  console.log(report);

  const red = tierA.length > 0 || tierB.length > 0;
  console.error(
    `fork-audit: ${red ? 'VERMELHO' : 'VERDE'} — Tier A: ${tierA.length}, Tier B: ${tierB.length}, manifest: ${manifest.length}`,
  );
  process.exit(red ? 1 : 0);
}

main();
