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
 *     --base <merge-base|auto> --target librechat-v<TAG-ALVO> \
 *     --pre-merge <SHA do fork antes do merge> --post-merge HEAD \
 *     [--escopo manifest|total] \
 *     [--manifest-out fork-audit/manifest-<tag>.txt] \
 *     [--allowlist fork-audit/allowlist-<tag>.json] \
 *     [--allowlist-out fork-audit/allowlist-<tag>.json]  # esqueleto p/ triar \
 *     [--report fork-audit/report-<tag>.md]
 *
 * Camada A — contratos (fork-audit/contracts.json): regex que o arquivo
 *            pós-merge DEVE conter. Vermelho duro, sem allowlist: contrato é
 *            contrato (DECISIONS #1–#9); invalidação real = reabrir decisão.
 *
 * Camada B — perda de conteúdo do fork (RESSUSCITADA em 17/09, ver abaixo).
 *
 * ---------------------------------------------------------------------------
 * POR QUE O TIER B VOLTOU, E O QUE MUDOU NELE
 *
 * Foi deletado em 14/09 sob o veredito "sensor sem discriminação: a árvore SÃ
 * da 0.4.7 marcava 154 arquivos e a QUEBRADA da 0.4.2 marcava os mesmos 154".
 * O veredito veio de um experimento que não exercitava o sensor: NENHUMA das
 * duas árvores continha a travessia 0.8.7 (v0.4.2 é de 12/09, v0.4.7 de 13/09,
 * o merge af890fb0b é de 14/09). Nenhuma das duas podia exibir "perda na
 * travessia" — o 154 = 154 media o que o 0.8.7 traria, idêntico dos dois lados.
 *
 * O critério antigo tinha, sim, um defeito real: comparava TODAS as linhas do
 * pre-merge, inclusive as que o fork herdou do upstream e nunca tocou. Quando
 * o upstream reescreve o arquivo, as herdadas somem legitimamente e entram na
 * conta. O sinal ficava dominado por herança, não por autoria.
 *
 * As duas correções desta versão:
 *
 *   1. AUTORIA — a linha só conta se não estiver na `--base` (a merge-base).
 *      Linha que já existia na base é herança do upstream, não customização.
 *   2. FORMA — perda de conteúdo e perda de costura são medidas separadas:
 *      · faixa BLOCO: >= TIER_B_BLOCO linhas contíguas perdidas. É como somem
 *        função, guarda e bloco de comentário (llm.ts perdeu 80 assim).
 *      · faixa COSTURA: linha isolada que casa COSTURA_RE — import, require,
 *        export, app.use(), path:, element:. É como o fork pendura feature em
 *        arquivo do upstream, e some 1 a 2 linhas por vez. Sem esta faixa o
 *        sensor não vê `/d/admin` (5 linhas soltas em routes/Dashboard.tsx),
 *        `adminInvites` (2 em routes/index.js) nem `toolCallValues` (2 em
 *        data-schemas/src/methods/index.ts).
 *
 * Medido em 17/09 com o experimento que faltava — travessia boa contra ruim:
 *   0.8.7 (auditada):    34 arquivos    <- piso de ruído, vai para allowlist
 *   0.8.8 (com perdas):  81 arquivos    <- inclui os 10 alvos conhecidos
 * Ver fork-audit/fixtures/ — as duas rodadas são fixture de regressão.
 * ---------------------------------------------------------------------------
 *
 * Exit 0 = travessia pode fechar. Exit 1 = vermelho (relatório diz onde).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');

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
  // Valida os refs ANTES de derivar qualquer coisa deles: com `--base auto`, um
  // --target digitado errado saía como "sem merge-base entre X e Y", que manda o
  // leitor investigar a topologia em vez do typo.
  for (const r of required) {
    if (r === 'base' && out.base === 'auto') {
      continue;
    }
    // spawnSync com stdio ignorado: `git()` deixa o "fatal: Needed a single
    // revision" do próprio git sair antes da mensagem útil, e quem lê o log de
    // CI encontra o ruído primeiro.
    const ok = spawnSync('git', ['rev-parse', '--verify', `${out[r]}^{commit}`], {
      cwd: REPO,
      stdio: 'ignore',
    });
    if (ok.status !== 0) {
      console.error(`fork-audit: ref inválida: --${r} ${out[r]}`);
      process.exit(2);
    }
  }

  // `--base auto` = merge-base(pre-merge, target). É o valor correto por
  // definição, e evita que alguém fixe uma tag anterior no workflow e ela
  // envelheça em silêncio (o job de 14/09 carregava `--base librechat-v0.8.6`
  // fixo enquanto o target já andava sozinho).
  if (out.base === 'auto') {
    try {
      out.base = execFileSync('git', ['merge-base', out['pre-merge'], out.target], {
        cwd: REPO,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      console.error(
        `fork-audit: --base auto falhou — sem merge-base entre ${out['pre-merge']} e ${out.target}`,
      );
      process.exit(2);
    }
  }
  return out;
}

/** Linhas "conteúdo" do arquivo, na ordem: sem whitespace das pontas; vazias e
 *  triviais (só pontuação/chaves de escopo) ficam de fora — indentação não é
 *  perda, e `}` sozinho não significa nada. A faixa BLOCO precisa de adjacência,
 *  que só a ordem preserva; `meaningfulLines` deriva daqui para que o filtro
 *  exista UMA vez — desincronizar os dois faria a detecção de autoria divergir
 *  da de blocos sem teste nenhum acusar. */
function meaningfulSequence(content) {
  const out = [];
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line || /^[{}[\],;]+$/.test(line)) {
      continue;
    }
    out.push(line);
  }
  return out;
}

function meaningfulLines(content) {
  return new Set(meaningfulSequence(content));
}

/** Suíte de teste. Perder uma é perder o sensor que provava a customização —
 *  foi assim que a travessia 0.8.8 passou verde: `llm.spec.ts` e
 *  `callbacks.spec.js` caíram no MESMO commit que o guard do gpt-5.6 e a
 *  cobrança de web search, então nada restou para acusar. Anistiar uma suíte
 *  exige `triado: true` na entrada — um CAMPO, não uma substring do motivo:
 *  o texto-modelo que o gerador escreve citava a própria expressão reservada,
 *  então quem escrevesse a justificativa real e deixasse a frase de exemplo
 *  ficava com a anistia inerte e sem aviso. */
const ARQUIVO_DE_TESTE = /(^|\/)(__tests__|__test-utils__|tests)\/|\.spec\.|\.test\.|test-helpers/;

/** Impressão digital do conjunto de linhas perdidas. `maxLost` limita QUANTAS,
 *  não QUAIS: com budget 48, uma travessia futura pode dropar 48 linhas
 *  completamente diferentes do mesmo arquivo e o audit segue verde. Com o hash,
 *  a anistia vale para a perda que foi examinada e para nenhuma outra — é o que
 *  faz a dívida `NAO TRIADO` expirar sozinha em vez de virar permissão. */
function hashPerdas(perdas) {
  const canon = [...perdas].sort().join('\n');
  return crypto.createHash('sha256').update(canon).digest('hex').slice(0, 16);
}

/** Uma linha por vez, para a anistia aceitar SUBCONJUNTO. Comparar só o hash do
 *  conjunto punia melhora: restaurar 10 das 88 linhas anistiadas de `style.css`
 *  muda o hash e fechava vermelho por uma correção estrita — e, como o CI passa
 *  `--post-merge HEAD`, qualquer PR que tocasse uma dessas linhas herdava o
 *  vermelho. O que precisa acusar é perda NOVA, não perda menor. */
function hashPorLinha(perdas) {
  return [...new Set(perdas)]
    .map((l) => crypto.createHash('sha256').update(l).digest('hex').slice(0, 8))
    .sort();
}

/** Tamanho mínimo de um run contíguo para contar como perda de CONTEÚDO. 3 é
 *  onde o ruído da travessia boa cai sem levar junto os alvos conhecidos
 *  (medição de 17/09, fixtures/). Abaixo disso só conta o que for costura. */
const TIER_B_BLOCO = 3;

/** Ponto de montagem: a linha com que o fork pendura uma feature num arquivo
 *  do upstream. Perde-se uma ou duas por vez, então nunca forma bloco — e é
 *  justamente a forma das regressões de 16/09 (rota /d/admin, adminInvites,
 *  toolCallValues). Deliberadamente estreita: alargar isto devolve o ruído que
 *  matou o Tier B em 14/09. */
const COSTURA_RE =
  /^(import\s|const\s+\{?[\w\s,]+\}?\s*=\s*require\(|export\s|app\.use\(|module\.exports)|^\s*\[?[A-Za-z_$][\w$.]*\]?\s*:\s*\S|^[A-Za-z_$][\w$]*,$|^\s*jest\.(mock|requireActual)\(/;

/** Arquivos que se regeneram ou são derivados: nunca se mergeiam, nunca são
 *  perda. `graphify-out/` entrou na árvore em 14/09 quando o .gitignore foi
 *  normalizado para THEIRS; é artefato, não fonte. */
const TIER_B_SKIP =
  /(^|\/)(package-lock\.json|bun\.lock|junit\.xml)$|(^|\/)(dist|graphify-out)\/|^fork-audit\/fixtures\//;

/**
 * Perda do fork num arquivo. Uma linha do pre-merge conta quando é das TRÊS
 * coisas ao mesmo tempo:
 *   - ausente da base    → é autoria do fork, não herança do upstream;
 *   - ausente do target  → o upstream não a tem, logo sumir não é adoção;
 *   - ausente do pós     → sumiu de fato.
 * O corte por autoria é o que faltava ao Tier B de 14/09.
 */
/** Folha de estilo: ali TODA linha é `prop: valor`, então a banda de costura
 *  viraria "qualquer declaração CSS" e afogaria o sinal. Em CSS a perda que
 *  importa tem corpo, e o bloco já a pega. */
const FOLHA_DE_ESTILO = /\.(css|scss|sass|less)$/;

function perdasDoFork({ pre, base, target, post, arquivo }) {
  const seq = meaningfulSequence(pre);
  const baseL = base ? meaningfulLines(base) : new Set();
  const upL = target ? meaningfulLines(target) : new Set();
  const postL = post ? meaningfulLines(post) : new Set();

  const perdida = seq.map((l) => !baseL.has(l) && !upL.has(l) && !postL.has(l));
  const bloco = [];
  const costura = [];
  let i = 0;
  while (i < seq.length) {
    if (!perdida[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < seq.length && perdida[j]) {
      j += 1;
    }
    const run = seq.slice(i, j);
    if (run.length >= TIER_B_BLOCO) {
      bloco.push(...run);
    } else {
      const ehEstilo = FOLHA_DE_ESTILO.test(arquivo || '');
      costura.push(...run.filter((l) => COSTURA_RE.test(l) && !ehEstilo));
    }
    i = j;
  }
  return { bloco, costura, total: bloco.length + costura.length };
}

/** Caminho de saída: absoluto como veio; relativo, relativo ao repo. */
function outputPath(p) {
  return path.isAbsolute(p) ? p : path.join(REPO, p);
}

function main() {
  const args = parseArgs(process.argv);
  // Declarados antes das guardas: elas já registram notas, e deixá-los abaixo
  // fazia a guarda do alvo-fora-da-árvore estourar TDZ em vez de anotar.
  const tierA = []; // {file, pattern}
  const tierB = []; // {file, bloco, costura, total, permitidas, motivo}
  const notes = [];

  if (args.escopo && args.escopo !== 'total' && args.escopo !== 'manifest') {
    console.error(
      `fork-audit: --escopo aceita 'manifest' (padrão) ou 'total', não '${args.escopo}'.`,
    );
    process.exit(2);
  }

  const contractsPath = path.join(REPO, 'fork-audit', 'contracts.json');
  const contracts = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));

  // Allowlist do Tier B: caminho -> { maxLost, motivo }. Nomear um arquivo que
  // não existe é exit 2, nunca silêncio — foi assim que o verde do 0.8.7 saiu
  // de uma allowlist que nunca esteve no repo (auditoria de 14/09).
  let allowlist = {};
  if (args.allowlist) {
    const alPath = outputPath(args.allowlist);
    if (!fs.existsSync(alPath)) {
      console.error(`fork-audit: --allowlist ${args.allowlist} não existe.`);
      process.exit(2);
    }
    try {
      allowlist = JSON.parse(fs.readFileSync(alPath, 'utf8'));
    } catch (err) {
      // exit 2, não 1: allowlist quebrada é erro de configuração. Sair 1 aqui
      // faria um JSON inválido se ler como "regressão encontrada".
      console.error(`fork-audit: allowlist ilegível (${args.allowlist}): ${err.message}`);
      process.exit(2);
    }
  }

  // O pin de `--target` corrige o defeito do job antigo (tag fixa no YAML) mas
  // reintroduziria o mesmo risco num arquivo: mergeia-se a travessia seguinte,
  // ninguém atualiza travessia.json, e o Tier B segue auditando a ANTERIOR —
  // verde sobre uma árvore que ninguém conferiu.
  //
  // A guarda é topológica, não por nome de tag: as tags espelhadas não servem
  // aqui. `librechat-v0.8.8-rc2` aponta para f9f1b2fb9, enquanto a travessia
  // mergeou 8d463f44f — árvores idênticas, commits distintos, porque o mirror
  // está quebrado desde 12/09 e as tags foram re-namespaceadas. O PLAYBOOK já
  // manda registrar a base POR SHA por isso.
  const ehAncestral = (a, b) =>
    spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: REPO, stdio: 'ignore' })
      .status === 0;

  // 1. o alvo declarado tem de ter entrado mesmo no pós-merge
  // Sair aqui desligaria os contratos junto, e eles valem em TODO push — uma
  // regressão de marca fora de travessia é vermelha por si. O `exit(0)` que a
  // revisão anterior pediu para branches cortadas antes da travessia virava,
  // na prática, um audit inteiro em silêncio: bastava apontar `--target` para
  // a tag espelhada (que não é ancestral) para tudo passar verde.
  const alvoNaArvore = ehAncestral(args.target, args['post-merge']);
  if (!alvoNaArvore) {
    notes.push(
      `--target ${args.target} não está em ${args['post-merge']}: árvore anterior à travessia ` +
        'declarada (ou a tag espelhada foi usada no lugar do SHA). **Tier B pulado**; contratos conferidos.',
    );
  }

  // 2. o pin não pode estar atrasado. O sinal é o merge de travessia mais
  //    recente: por convenção do repo o subject é `merge(upstream): <tag> —
  //    travessia`, e seu segundo pai é o commit do upstream que entrou. Se esse
  //    commit não for o `--target` declarado, houve travessia depois e o
  //    travessia.json ficou para trás.
  //
  //    Topologia não serve aqui: o segundo pai de 9c9c7cad2 é 56b713916, o ramo
  //    de integração DESTA mesma travessia, e é descendente do alvo — indistinguível
  //    de uma travessia posterior por ancestralidade pura.
  //
  //    Falha para o lado de NÃO bloquear: uma travessia mergeada por PR (subject
  //    "Merge pull request #NN") não casa, e aí a guarda se cala em vez de mentir.
  // O --grep é aplicado pelo git ANTES de qualquer teto, então a guarda não
  // adoece quando merges comuns se acumulam acima da última travessia. Um
  // --max-count aqui faria a guarda emudecer em silêncio, que é a falha que
  // este arquivo inteiro existe para não repetir.
  // O `--grep` do git casa a MENSAGEM INTEIRA, então um merge de PR cujo corpo
  // cita `merge(upstream):` entra na lista — foi assim que as travessias 0.8.5 e
  // 0.8.6 deste repo foram mergeadas. Filtrar por subject e seguir com o
  // primeiro sobrevivente inverteria o fail-open prometido: `travessias[0]`
  // passaria a ser a travessia ANTERIOR, e a guarda acusaria "atualize o
  // travessia.json" contra um arquivo já correto.
  //
  // Então: se o merge de travessia mais recente não vier no formato que sei ler,
  // calo a boca. Silêncio é o fail-open; apontar a errada não é.
  const candidatos = !alvoNaArvore
    ? []
    : git(
        'log',
        '--merges',
        '--grep=merge(upstream)',
        '--grep=merge/upstream-',
        '--format=%H|%s',
        args['post-merge'],
      )
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [sha, ...resto] = l.split('|');
          return { sha, subject: resto.join('|') };
        });
  // Duas formas, porque o histórico tem as duas: a convenção
  // `merge(upstream): <tag> — travessia` E o `Merge pull request #NN from
  // …/merge/upstream-<tag>` que o GitHub escreve. Medido em 18/09: das 5
  // travessias do histórico, 2 usam a segunda forma — a guarda ficava calada em
  // 40% dos casos, que é fail-open demais para o portão que impede o pin de
  // envelhecer.
  const FORMA_TRAVESSIA = /^merge\(upstream\)|^Merge pull request #\d+ from \S*merge\/upstream-/;
  const travessias = candidatos.filter((m) => FORMA_TRAVESSIA.test(m.subject));
  const maisRecenteEhLegivel =
    candidatos.length > 0 && travessias.length > 0 && candidatos[0].sha === travessias[0].sha;

  if (candidatos.length && !maisRecenteEhLegivel) {
    notes.push(
      `guarda de pin atrasado calada: o merge de travessia mais recente (${candidatos[0].sha.slice(0, 9)} ` +
        `"${candidatos[0].subject}") não segue a convenção \`merge(upstream): … — travessia\`.`,
    );
  }

  if (maisRecenteEhLegivel) {
    const ultima = travessias[0];
    const p2 = git('rev-parse', `${ultima.sha}^2`).trim();
    const alvo = git('rev-parse', `${args.target}^{commit}`).trim();
    if (p2 !== alvo) {
      console.error(
        `fork-audit: a travessia mais recente em ${args['post-merge']} é "${ultima.subject}" ` +
          `(upstream ${p2.slice(0, 9)}), mas --target declara ${alvo.slice(0, 9)}. ` +
          'Atualize fork-audit/travessia.json: target, preMerge e allowlist.',
      );
      process.exit(2);
    }
  }

  // --- manifest: interseção do que o fork customizou × do que o upstream toca
  const forkSide = git('diff', '--name-only', `${args.base}..${args['pre-merge']}`)
    .split('\n')
    .filter(Boolean);
  const upSide = git('diff', '--name-only', `${args.base}..${args.target}`)
    .split('\n')
    .filter(Boolean);
  // Escopo. `manifest` (padrão) = interseção fork × upstream: onde a travessia
  // de fato colidiu. `total` = tudo que o fork customizou desde a base, que é o
  // que o PLAYBOOK promete — mais caro e mais ruidoso, porque `--post-merge`
  // costuma ser HEAD e então todo refactor feito DEPOIS da travessia entra como
  // "perda". Medido em 17/09 na 0.8.8: dos 312 arquivos fora do manifest, 4
  // acusam perda e 3 são edições da própria branch de trabalho.
  //
  // Use `--escopo total` durante a travessia, quando `--post-merge` é o merge
  // commit e o ruído de manutenção ainda não existe.
  const upSet = new Set(upSide);
  const manifest =
    args.escopo === 'total'
      ? [...new Set(forkSide)]
      : [...new Set(forkSide)].filter((f) => upSet.has(f));
  const foraDoEscopo = args.escopo === 'total' ? 0 : new Set(forkSide).size - manifest.length;

  if (args['manifest-out']) {
    const out = outputPath(args['manifest-out']);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, manifest.join('\n') + '\n');
  }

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

  // --- Tier B: perda de conteúdo do fork nos arquivos da travessia
  let conferidos = 0;
  for (const file of alvoNaArvore ? manifest : []) {
    if (TIER_B_SKIP.test(file)) {
      continue;
    }
    const pre = gitMaybe(args['pre-merge'], file);
    if (pre === null) {
      continue; // o fork não tinha conteúdo próprio aqui
    }
    conferidos += 1;
    const perdas = perdasDoFork({
      arquivo: file,
      pre,
      base: gitMaybe(args.base, file),
      target: gitMaybe(args.target, file),
      post: gitMaybe(args['post-merge'], file),
    });
    if (perdas.total === 0) {
      continue;
    }
    const allow = allowlist[file];
    // Anistia não triada não vale para suíte: a allowlist estaria dispensando
    // exatamente a prova da regressão que o Tier B aponta noutro arquivo.
    // `triado: true` com um motivo que se autodeclara NÃO triado é contradição,
    // não anistia. Aconteceu de verdade: o script que semeou a allowlist marcou
    // toda suíte como triada de forma automática, e uma entrada ficou com o
    // campo dizendo "examinado" e o texto dizendo "NAO TRIADO". O campo sozinho
    // vira carimbo; o par campo+motivo é o que registra exame.
    const motivoSeContradiz = allow && /NAO TRIADO/i.test(allow.motivo || '');
    const anistiaCegaDeSuite =
      allow && ARQUIVO_DE_TESTE.test(file) && (allow.triado !== true || motivoSeContradiz);
    const permitidas =
      allow && Number.isFinite(allow.maxLost) && !anistiaCegaDeSuite ? allow.maxLost : 0;
    const linhasPerdidas = [...perdas.bloco, ...perdas.costura];
    const hash = hashPerdas(linhasPerdidas);
    const linhas = hashPorLinha(linhasPerdidas);
    // Vermelho só para o que a anistia NÃO examinou. Sem `hashLinhas` (entrada
    // antiga), cai no hash do conjunto inteiro.
    const novas =
      allow && allow.hashLinhas ? linhas.filter((h) => !allow.hashLinhas.includes(h)) : [];
    // Achatado de propósito: o CLAUDE.md do repo pede never-nesting, e um
    // ternário de três níveis aqui é onde a regra de anistia fica ilegível.
    let hashDivergiu = false;
    if (allow && allow.hashLinhas) {
      hashDivergiu = novas.length > 0;
    } else if (allow && allow.hash) {
      hashDivergiu = allow.hash !== hash;
    }
    if (perdas.total > permitidas || hashDivergiu) {
      tierB.push({
        file,
        ...perdas,
        permitidas,
        hash,
        linhas,
        novas: novas.length,
        motivo: allow ? allow.motivo : null,
        hashDivergiu: Boolean(hashDivergiu),
        hashEsperado: allow ? allow.hash : undefined,
      });
    } else {
      notes.push(
        `${file}: ${perdas.total} linha(s) perdidas DENTRO da allowlist — ${allow.motivo || 'sem motivo declarado'}`,
      );
    }
  }
  tierB.sort((a, b) => b.total - a.total);

  // Entrada que não acusou nada: ou a perda foi corrigida, ou o arquivo saiu do
  // manifest. Sem apontá-la, a anistia sobrevive ao motivo que a justificava e
  // fica de pé esperando uma perda futura — o `hash` limita o estrago, não a
  // validade. Nota, não vermelho: allowlist velha não é regressão.
  const usadas = new Set([...tierB.map((f) => f.file), ...notes.map((n) => n.split(':')[0])]);
  const noManifest = new Set(manifest);
  for (const f of Object.keys(allowlist)) {
    if (usadas.has(f)) {
      continue;
    }
    // Distinção que importa: fora do escopo NÃO é perda corrigida. O manifest é
    // a interseção com o que o upstream tocou, e isso muda a cada travessia —
    // mandar remover uma anistia só porque o upstream não mexeu no arquivo desta
    // vez a apaga, e a travessia seguinte volta vermelha sem motivo registrado.
    notes.push(
      noManifest.has(f)
        ? `${f}: entrada de allowlist OBSOLETA — o arquivo foi conferido e não perdeu nada; remova-a.`
        : `${f}: entrada de allowlist fora do escopo desta rodada (o upstream não tocou o arquivo). Mantenha.`,
    );
  }

  // --- esqueleto de allowlist: o operador triagem arquivo a arquivo e troca o
  // motivo. Sem isto a allowlist vira trabalho manual e ninguém a mantém — que
  // é meia caminhada para o verde de 14/09, saído de allowlist inexistente.
  if (args['allowlist-out']) {
    const skel = {};
    for (const f of tierB) {
      skel[f.file] = {
        maxLost: f.total,
        hash: f.hash,
        hashLinhas: f.linhas,
        triado: false,
        motivo: ARQUIVO_DE_TESTE.test(f.file)
          ? 'SUITE — restaure o teste, ou escreva aqui por que o upstream já o cobre; depois marque triado: true. Sem isso a entrada é inerte.'
          : 'NAO TRIADO — descreva por que esta perda é adoção legítima, ou corrija o código',
      };
    }
    const out = outputPath(args['allowlist-out']);
    // Nunca sobrescreve: o esqueleto é escrito do ZERO, então apontá-lo para uma
    // allowlist curada a reduz às entradas ainda vermelhas e apaga os motivos.
    // A checagem não pode depender de `--allowlist` ter sido passado — rodar só
    // com `--allowlist-out` sobre o arquivo da travessia dava o mesmo estrago.
    if (fs.existsSync(out)) {
      console.error(
        `fork-audit: --allowlist-out ${args['allowlist-out']} já existe e não será sobrescrito.`,
      );
      console.error('Gere em outro caminho e funda à mão o que decidir manter.');
      process.exit(2);
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(skel, null, 2) + '\n');
    console.error(
      `fork-audit: esqueleto de allowlist com ${tierB.length} entrada(s) em ${args['allowlist-out']}`,
    );
  }

  // --- relatório
  const lines = [];
  lines.push(`# fork-audit — ${new Date().toISOString()}`);
  lines.push('');
  lines.push(`- base: \`${args.base}\` · target: \`${args.target}\``);
  lines.push(`- pre-merge: \`${args['pre-merge']}\` · post-merge: \`${args['post-merge']}\``);
  lines.push(
    `- escopo: \`${args.escopo || 'manifest'}\` — ${manifest.length} arquivo(s) no manifest` +
      (foraDoEscopo
        ? `, **${foraDoEscopo} fora do escopo** (o fork os customizou, o upstream não os tocou;` +
          ' rode com `--escopo total` para incluí-los)'
        : ''),
  );
  lines.push('');
  lines.push(`## Tier A — contratos violados: ${tierA.length}`);
  for (const f of tierA) {
    lines.push(`- \`${f.file}\`: faltando \`${f.pattern}\`${f.motivo ? ` — ${f.motivo}` : ''}`);
  }
  lines.push('');
  lines.push(
    `## Tier B — perda de conteúdo do fork: ${tierB.length} arquivo(s) (${conferidos} com conteúdo do fork conferido)`,
  );
  if (tierB.length === 0) {
    lines.push('');
    lines.push('Nenhuma perda fora da allowlist.');
  }
  for (const f of tierB) {
    lines.push('');
    lines.push(
      `- \`${f.file}\` — **${f.total}** perdida(s), permitidas ${f.permitidas}` +
        ` (bloco ${f.bloco.length}, costura ${f.costura.length})`,
    );
    if (f.hashDivergiu) {
      lines.push(
        `    - ⚠ **${f.novas || 'as'} linha(s) NOVAS, fora do que foi anistiado** (hash ${f.hash}).` +
          ' O budget cobre quantas, não quais; restaurar linhas anistiadas não acusa, perder outras sim.',
      );
    }
    if (f.motivo) {
      // sem isto o revisor vê "permitidas 48" e não o motivo que alguém concedeu,
      // que é a única coisa que a allowlist existe para registrar.
      lines.push(`    - motivo na allowlist: _${f.motivo}_`);
    }
    for (const l of [...f.bloco, ...f.costura].slice(0, 8)) {
      lines.push(`    - \`${l.length > 120 ? l.slice(0, 120) + '…' : l}\``);
    }
    if (f.total > 8) {
      lines.push(`    - _… e mais ${f.total - 8}_`);
    }
  }
  lines.push('');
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
    `fork-audit: ${red ? 'VERMELHO' : 'VERDE'} — Tier A ${tierA.length}, Tier B ${tierB.length}` +
      `, manifest ${manifest.length}, conferidos ${conferidos}`,
  );
  process.exit(red ? 1 : 0);
}

if (require.main === module) {
  main();
}

// Exportado para o selftest classificar pelo MESMO critério. Duplicar a regex
// lá faria a prova [6] envelhecer sozinha no dia em que o sensor mudasse.
module.exports = { ARQUIVO_DE_TESTE, hashPerdas };
