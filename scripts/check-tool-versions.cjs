#!/usr/bin/env node

/**
 * As versões de oxlint/oxfmt têm de bater em todos os lugares que as invocam.
 *
 * O repositório já centraliza o que decide QUAIS jobs rodam (scripts/lib/
 * ci-paths.sh, "a ÚNICA definição"). As versões das ferramentas não têm onde
 * morar: cada consumidor é de uma linguagem diferente — YAML de workflow, shell
 * e JS de hook — e nenhum deles lê o arquivo do outro. Em vez de inventar um
 * quinto formato, este vigia compara os quatro.
 *
 * Existe por causa de 12/09/2026: o hook de commit formatava com uma ferramenta
 * e o gate cobrava outra, e o resultado era um laço fechado — commit conserta,
 * push reprova, conserto desfeito no commit seguinte. Alinhar as ferramentas
 * resolveu o laço daquele dia; versões divergentes o trariam de volta com a
 * mesma forma e outra causa.
 *
 * Sem dependências: roda no job `changes` do labschat-ci (bloco workflow-guard),
 * que é always-on.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const FONTES = [
  '.github/workflows/labschat-ci.yml',
  'scripts/local-ci.sh',
  'scripts/precheck.sh',
  '.husky/lint-staged.config.js',
];

const FERRAMENTAS = ['oxlint', 'oxfmt'];

/**
 * Descarta linhas de comentário — `#` em YAML e shell, `//` e `*` em JS.
 *
 * Sem isto, a prosa que explica a invariante conta como invocação: o comentário
 * do lint-staged cita as duas ferramentas, e um bump que editasse as constantes
 * e esquecesse o texto reprovaria acusando "o hook formata com uma e o gate
 * cobra outra" — listando o MESMO arquivo dos dois lados. Falha fechada, mas a
 * mensagem manda caçar divergência entre arquivos onde só há um comentário
 * desatualizado.
 *
 * @param {string} conteudo
 * @returns {string} o conteúdo sem as linhas de comentário
 */
function semComentarios(conteudo) {
  return juntaContinuacoes(conteudo)
    .split('\n')
    .filter((linha) => !/^\s*(#|\/\/|\*|\/\*)/.test(linha))
    .join('\n');
}

/**
 * Junta continuações de linha do shell (`\` no fim) antes de qualquer análise.
 *
 * Tudo aqui raciocina linha a linha, e quebrar uma invocação longa em duas —
 * `npx --yes \` + `oxfmt@0.52.0 --check …`, formatação perfeitamente normal —
 * tirava a versão do campo de visão: `versoesCitadas` devolvia vazio e o vigia
 * acusava "não invoca oxfmt@<versão>", sugerindo um conserto que não é o real.
 * Como ele roda no job `changes`, que é always-on e sem filtro, isso travaria
 * todo push do repositório — a mesma classe de falso positivo que o regex
 * ancorado fechou, por outro caminho.
 *
 * @param {string} conteudo
 * @returns {string}
 */
function juntaContinuacoes(conteudo) {
  return conteudo.replace(/\\\n\s*/g, ' ');
}

/**
 * @param {string} conteudo
 * @param {string} ferramenta
 * @returns {string[]} versões distintas invocadas, na ordem em que aparecem
 */
function versoesCitadas(conteudo, ferramenta) {
  const re = new RegExp(`${ferramenta}@(\\d+\\.\\d+\\.\\d+)`, 'g');
  const achadas = [];
  // Içado para fora do laço: recomputar o split/filter/join a cada iteração
  // dava N passadas sobre o conteúdo para N versões. Funcionava porque as
  // strings saíam idênticas e o `lastIndex` sobrevivia — o que é exatamente o
  // tipo de coincidência que a próxima edição quebra.
  const limpo = semComentarios(conteudo);
  let m;
  while ((m = re.exec(limpo)) !== null) {
    if (!achadas.includes(m[1])) {
      achadas.push(m[1]);
    }
  }
  return achadas;
}

/**
 * A ferramenta é invocada SEM versão fixada? `npx oxlint` flutua para a última
 * publicada, e aí nenhuma versão "diverge" — o vigia diria "coerentes" enquanto
 * o hook roda uma ferramenta diferente do gate a cada dia. É o laço de 12/09
 * voltando com o vigia verde, que é pior que vigia nenhum.
 *
 * @param {string} conteudo
 * @param {string} ferramenta
 * @returns {boolean}
 */
function invocaSemVersao(conteudo, ferramenta) {
  // A ferramenta tem de ser o token de COMANDO logo depois do `npx`, admitidas
  // só flags no meio (`npx --yes oxfmt@0.52.0`). Duas armadilhas, nesta ordem:
  //
  // 1. a palavra solta aparece em título de seção, nome de passo do workflow e
  //    mensagem de resultado — `titulo 'oxlint (repo inteiro)'`;
  // 2. casar "npx ... <ferramenta>" com preguiça atravessa a linha inteira, e o
  //    estilo de shell daqui põe tudo numa linha só. Medido: a linha
  //    `if npx --yes oxlint@1.67.0; then ... fecha fail 'oxlint/oxfmt'; fi`
  //    acusava `oxfmt` sem versão, por causa da MENSAGEM no fim. Como o vigia
  //    roda no job `changes`, que é always-on e sem filtro, um falso positivo
  //    desses trava o repositório inteiro por causa de um texto de log.
  const FLAG = '(?:--?[\\w-]+(?:=\\S+)?\\s+)*';
  const invocacao = new RegExp(`\\bnpx\\s+${FLAG}${ferramenta}(@(\\d+\\.\\d+\\.\\d+))?\\b`, 'g');
  const linhas = semComentarios(conteudo).split('\n');
  return linhas.some((linha) => {
    invocacao.lastIndex = 0;
    let m;
    while ((m = invocacao.exec(linha)) !== null) {
      if (!m[2]) {
        return true;
      }
    }
    return false;
  });
}

function main() {
  const problemas = [];
  const lidos = FONTES.map((rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      problemas.push(`${rel} não existe — o vigia de versões ficou apontando para o vazio`);
      // `lido: false` para os laços abaixo o ignorarem: substituído por conteúdo
      // vazio, ele reaparecia como "não invoca oxlint@<versão>" e "não invoca
      // oxfmt@<versão>" — três mensagens para uma causa só, duas delas
      // apontando um conserto impossível num arquivo que não está lá.
      return { rel, conteudo: '', lido: false };
    }
    return { rel, conteudo: fs.readFileSync(abs, 'utf8'), lido: true };
  });

  for (const ferramenta of FERRAMENTAS) {
    /** @type {Map<string, string[]>} versão → arquivos que a citam */
    const porVersao = new Map();

    for (const { rel, conteudo, lido } of lidos) {
      if (!lido) {
        continue;
      }
      const doArquivo = versoesCitadas(conteudo, ferramenta);

      // Um arquivo que cita duas versões de si mesmo NÃO é hook-contra-gate: é
      // quase sempre a dica de conserto envelhecida — `falhou 'oxfmt (rode: npx
      // oxfmt@X --write …)'` em precheck.sh e local-ci.sh, que não é comentário
      // e por isso escapa do semComentarios. Continua sendo defeito (a dica
      // manda rodar a versão errada), mas com outra causa e outro conserto, e
      // dizer "o hook formata com uma e o gate cobra outra" mandaria o leitor
      // caçar uma divergência entre arquivos que não existe.
      if (doArquivo.length > 1) {
        problemas.push(
          `${rel} cita ${ferramenta} em ${doArquivo.length} versões — ` +
            `${doArquivo.map((v) => `${ferramenta}@${v}`).join(', ')} — dentro do ` +
            `MESMO arquivo. Não é divergência entre hook e gate: procure uma ` +
            `mensagem de ajuda ou dica de conserto que ficou para trás no bump.`,
        );
      }

      // Só arquivos internamente coerentes entram na comparação entre arquivos.
      // Incluir um arquivo inconsistente o faria aparecer dos DOIS lados da
      // mensagem de divergência — o relatório que manda procurar um desacordo
      // entre hook e gate exibindo o mesmo nome duas vezes.
      if (doArquivo.length === 1) {
        porVersao.set(doArquivo[0], [...(porVersao.get(doArquivo[0]) ?? []), rel]);
      }
    }

    // SEM `continue`: quando nenhuma fonte fixa versão — todas em `npx oxlint`
    // puro — este é exatamente o modo de falha que a função existe para pegar,
    // e sair aqui suprimia a única mensagem acionável ("escreva oxlint@<versão>"
    // em tal arquivo), deixando o log com a queixa genérica e nenhum conserto.
    if (porVersao.size === 0) {
      problemas.push(`nenhum arquivo cita ${ferramenta}@<versão> — o vigia perdeu o alvo`);
    }

    if (porVersao.size > 1) {
      const detalhe = [...porVersao.entries()]
        .map(([v, arquivos]) => `    ${ferramenta}@${v} em ${arquivos.join(', ')}`)
        .join('\n');
      problemas.push(
        `${ferramenta} está fixado em ${porVersao.size} versões diferentes:\n${detalhe}\n` +
          `    O hook formata com uma e o gate cobra outra — é o laço de 12/09/2026.`,
      );
    }

    // Comparar versões entre si não basta: um arquivo que deixe de fixar a
    // versão não cria divergência nenhuma, e o vigia diria "coerentes".
    for (const { rel, conteudo, lido } of lidos) {
      if (!lido) {
        continue;
      }
      if (invocaSemVersao(conteudo, ferramenta)) {
        problemas.push(
          `${rel} invoca ${ferramenta} sem versão fixada: flutua para a última ` +
            `publicada e sai de sincronia com o gate sem que nada divirja aqui. ` +
            `Escreva ${ferramenta}@<versão>.`,
        );
      }
      if (versoesCitadas(conteudo, ferramenta).length === 0) {
        problemas.push(
          `${rel} não invoca ${ferramenta}@<versão> — ou o passo sumiu, ou o ` +
            `vigia está olhando para o arquivo errado. Ambos merecem um olhar.`,
        );
      }
    }
  }

  for (const p of problemas) {
    console.error(`[tool-versions] FALHA: ${p}`);
  }

  if (problemas.length > 0) {
    process.exitCode = 1;
    return;
  }

  console.log(
    `[tool-versions] ok — ${FERRAMENTAS.join(' e ')} coerentes nos ${FONTES.length} pontos`,
  );
}

if (require.main === module) {
  main();
}

module.exports = {
  versoesCitadas,
  invocaSemVersao,
  semComentarios,
  juntaContinuacoes,
  FONTES,
  FERRAMENTAS,
};
