#!/usr/bin/env node
/*
 * Sensor semanal da IDADE da cotação de câmbio em pricing/provider-costs.yaml.
 *
 * Até a task #495 a idade era conferida no tx.provider-cost.spec, que roda em
 * todo PR: uma cotação de 8 dias reprovava a suíte de data-schemas de qualquer
 * PR do fork, inclusive as que não tocam preço, e o vermelho de baseline
 * ensinava a ignorar o gate. Agora o spec confere só forma e banda; a idade é
 * deste sensor, que roda por cron e no push da main que muda o yaml
 * (labschat-fx-quote-age.yml) e, se a cotação venceu, falha E abre (ou comenta) uma issue com o rótulo ISSUE_LABEL. Com a
 * cotação renovada, fecha a issue aberta.
 *
 * Também vigia a MARGEM da tabela BRL (task #648): a imagem cobra o preço BRL
 * dividido por `image_divisor` e o provedor custa o preço BRL dividido pela
 * cotação, então a margem é `per_usd / image_divisor - 1`. A banda de 10% do
 * spec é simétrica e só acende com a cotação ~10% abaixo do divisor; entre os
 * dois a tabela vende abaixo do custo com o gate verde. Aqui, cotação <=
 * divisor (margem <= 0) é vermelho: derruba o job e abre a issue
 * MARGIN_ISSUE_LABEL. Margem abaixo de `margin_floor_pct` (yaml, padrão
 * MARGEM_PISO_PADRAO_PCT) é amarelo: abre a issue LOW_MARGIN_ISSUE_LABEL e o
 * job fica verde. O alarme não muda divisor, banda nem preço: isso é decisão
 * do dono.
 *
 * `staleQuotes` é a regra; o spec a importa para provar que cotação velha não
 * reprova o PR mas é pega aqui. Sem dependência (o job não instala nada): o
 * bloco meta.fx é lido por uma gramática fechada (ver fxEntries).
 *
 *   node scripts/fx-quote-age.cjs            # só relata (sem GITHUB_TOKEN)
 *   GITHUB_TOKEN=… REPO=owner/repo node scripts/fx-quote-age.cjs
 */
const fs = require('fs');
const path = require('path');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const ISSUE_LABEL = 'fx-quote-stale';
const ISSUE_TITLE = 'Cotação de câmbio vencida em pricing/provider-costs.yaml';
const MARGIN_ISSUE_LABEL = 'fx-margin-negative';
const MARGIN_ISSUE_TITLE = 'Tabela BRL vendendo abaixo do custo: cotação <= divisor da imagem';
const LOW_MARGIN_ISSUE_LABEL = 'fx-margin-low';
const LOW_MARGIN_ISSUE_TITLE = 'Margem da tabela BRL abaixo do piso: reavaliar o divisor';
/**
 * Piso da margem da tabela BRL, em %, quando o yaml não traz
 * `meta.fx.<moeda>.margin_floor_pct`. Decisão do dono de 01/12/2026: manter o
 * divisor 5,5 com margem ~1% e reavaliar se o câmbio cair mais. Com 0,5% ninguém
 * é chamado na margem de hoje (~1,08%), e o dono é chamado quando ela cair
 * cerca de metade, antes de virar prejuízo.
 */
const MARGEM_PISO_PADRAO_PCT = 0.5;
const DIA_MS = 86400000;
/**
 * Dias que o SENSOR tolera além de `staleness_days`. O cron é semanal (7d) e
 * `staleness_days` também é 7: sem folga, a cotação conferida numa segunda
 * chega à segunda seguinte com 7,99d (a idade conta até o fim do dia) e vence
 * toda semana. Com 1 dia, ela vale até a rodada seguinte e vence na depois
 * dessa. Só o alarme ganha folga: `staleness_days` no yaml e a regra de preço
 * do spec não mudam.
 */
const FOLGA_SENSOR_DIAS = 1;

/**
 * Escalar de UMA linha, respeitando aspas: `{ valor, aspas }`, ou `null` se a
 * linha não fecha (aspas abertas, lixo depois delas). O `#` só abre comentário
 * fora de aspas e depois de espaço: `'2026-12-01 # x'` é a string inteira, não
 * a data com comentário — cortar ali transformava texto em data válida.
 */
function escalar(bruto) {
  const v = bruto.trim();
  const resto = (r) => /^(?:\s+#.*)?$/.test(r);
  if (v.startsWith("'")) {
    const m = v.match(/^'((?:[^']|'')*)'(.*)$/);
    return m && resto(m[2]) ? { valor: m[1].replace(/''/g, "'"), aspas: true } : null;
  }
  if (v.startsWith('"')) {
    const m = v.match(/^"((?:[^"\\]|\\.)*)"(.*)$/);
    return m && resto(m[2]) ? { valor: m[1], aspas: true } : null;
  }
  if (v.startsWith('#')) return { valor: '', aspas: false };
  return { valor: v.replace(/\s+#.*$/, ''), aspas: false };
}

/**
 * Número de um campo lido por INTEIRO e sem aspas: decimal simples (`5.5`,
 * `6`). Qualquer outra coisa (`1e999`, `.inf`, `+5.5`, `.5`, `5.5abc`, aspas,
 * sinal) é NaN, e a regra a trata como ilegível. `undefined` se o campo falta.
 */
function decimal(bruto, inteiro = false) {
  if (bruto === undefined) return undefined;
  const e = escalar(bruto);
  const forma = inteiro ? /^\d+$/ : /^\d+(?:\.\d+)?$/;
  return e && !e.aspas && forma.test(e.valor) ? Number(e.valor) : NaN;
}

/** O texto de um escalar (com ou sem aspas); a linha crua se não fecha. */
function textoEscalar(bruto) {
  if (bruto === undefined) return undefined;
  const e = escalar(bruto);
  return e ? e.valor : bruto.trim();
}

/**
 * Campos que a regra lê: escalares de uma linha, sem continuação. Os demais
 * (source, as notas) podem continuar em linhas de 8+ espaços, mas SÓ dentro de
 * uma string entre aspas simples (a forma das notas no arquivo).
 */
const VIGIADOS = ['per_usd', 'checked_at', 'staleness_days', 'image_divisor', 'margin_floor_pct'];
/** Recuo mínimo das continuações das notas no arquivo. */
const RECUO_CONTINUACAO = 8;

const META = /^meta:\s*(?:#.*)?$/;
const FX = /^ {2}fx:\s*(?:#.*)?$/;
const MOEDA = /^ {4}([A-Za-z_]\w*):\s*(?:#.*)?$/;
const CAMPO = /^ {6}([A-Za-z_]\w*):(?:\s+(.*))?$/;
/** Uma chave de mapeamento com o recuo dado, nua ou entre aspas: o nome dela. */
const chaveEm = (linha, recuo) => {
  const m = linha
    .slice(recuo)
    .match(/^(?:'((?:[^']|'')*)'|"((?:[^"\\]|\\.)*)"|([^\s'"#][^:#]*?))\s*:(?:\s|$)/);
  return linha.match(/^ */)[0].length === recuo && m ? (m[1] ?? m[2] ?? m[3]) : undefined;
};
const conteudo = (l) => !/^[ \t]*(?:#.*)?$/.test(l);

/**
 * Fecha uma string entre aspas simples aberta: `{ fechou, resto }` a partir do
 * texto de dentro dela. `''` é aspa escapada; o resto vem depois da que fecha.
 */
function aspasSimples(texto) {
  const m = texto.match(/^(?:[^']|'')*'(.*)$/);
  return m ? { fechou: true, resto: m[1] } : { fechou: false };
}

/**
 * A linha `  fx:` que é filha de `meta:`, com o fim do bloco de `meta`. Recusa
 * meta ausente, duplicado, citado ou em fluxo, e meta.fx ausente, duplicado,
 * citado ou em fluxo: `fx:` de outra seção nunca substitui o de meta (Astra r5).
 */
function blocoFx(linhas) {
  const metas = linhas.flatMap((l, i) => (chaveEm(l, 0) === 'meta' ? [i] : []));
  if (metas.length !== 1 || !META.test(linhas[metas[0]])) {
    throw new Error(`meta.fx: esperado 1 bloco "meta:" na coluna 0, achados ${metas.length}`);
  }
  let fim = linhas.length;
  for (let i = metas[0] + 1; i < linhas.length; i++) {
    if (conteudo(linhas[i]) && !/^[ \t]/.test(linhas[i])) {
      fim = i;
      break;
    }
  }
  const fxs = [];
  for (let i = metas[0] + 1; i < fim; i++) if (chaveEm(linhas[i], 2) === 'fx') fxs.push(i);
  if (fxs.length !== 1 || !FX.test(linhas[fxs[0]])) {
    throw new Error(`meta.fx: esperado 1 bloco "  fx:" dentro de meta, achados ${fxs.length}`);
  }
  return { meta: metas[0], inicio: fxs[0] + 1, fim };
}

/**
 * Chave vigiada em `meta` FORA do bloco fx, em qualquer recuo e citada ou não:
 * o campo saiu da moeda (recuo de 0 ou 2 encerra o bloco) e sumiria sem
 * alarme. Só `meta.staleness_days` existe de verdade nesse nível.
 */
function vigiadoFora(linhas, { meta, inicio, fim }, fimFx) {
  for (let i = meta + 1; i < fim; i++) {
    if (i >= inicio && i < fimFx) continue;
    const recuo = linhas[i].match(/^ */)[0].length;
    const chave = chaveEm(linhas[i], recuo);
    if (VIGIADOS.includes(chave) && !(recuo === 2 && chave === 'staleness_days')) {
      throw new Error(
        `meta.fx, linha ${i + 1}: campo vigiado fora de meta.fx: ${JSON.stringify(linhas[i])}`,
      );
    }
  }
}

/**
 * As chaves de `meta.fx`, linha a linha: `{ moeda: { campo: valorBruto } }`.
 *
 * O job não instala nada, então não há js-yaml aqui. Em vez de procurar formas
 * ruins (cinco rodadas de bypass na #387), o leitor aceita uma GRAMÁTICA FECHADA,
 * a que o arquivo usa, e recusa toda linha fora dela:
 *
 * - `meta:` única na coluna 0 e `  fx:` única entre as filhas dela, ambas nuas
 *   e em bloco;
 * - linha vazia e comentário (fora de string aberta) separam e não encerram
 *   nada; tab na indentação é recusado;
 * - 4 espaços: `XXX:` (moeda, sem duplicada); 6 espaços: `chave: valor` com
 *   chave nua e sem duplicada; o bloco acaba na primeira linha de conteúdo com
 *   EXATAMENTE 2 espaços (a chave seguinte de meta); coluna 0 ou fim do arquivo
 *   antes disso é recusado, e campo vigiado em meta fora do bloco também;
 * - valor de uma linha tem de ser escalar completo (aspas fechadas, nada
 *   depois além de comentário);
 * - 8+ espaços só existem DENTRO de uma string entre aspas simples aberta no
 *   valor vazio de um campo não vigiado ou na própria linha dele. Dentro dela
 *   tudo é texto, como no YAML; fora dela, nada é continuação. Uma chave a 8
 *   espaços, citada ou não, depois da aspa que fecha a nota é lixo e é recusada.
 *
 * Bloco sem moeda e moeda sem per_usd também são recusados. O
 * tx.provider-cost.spec confere este leitor contra o js-yaml no arquivo real e
 * num corpus de mutações: ou o leitor recusa, ou lê o mesmo que o js-yaml.
 */
function fxEntries(yaml) {
  const linhas = yaml.split(/\r?\n/);
  const bloco = blocoFx(linhas);
  const { inicio, fim } = bloco;
  let fimFx = fim;
  const fx = {};
  let moeda;
  let campo;
  /** 'nao' fora de string; 'aguarda' no valor vazio de nota; 'aberta' dentro dela. */
  let nota = 'nao';
  for (let i = inicio; i < fim; i++) {
    const linha = linhas[i];
    const recusa = (motivo) => {
      throw new Error(`meta.fx, linha ${i + 1}: ${motivo}: ${JSON.stringify(linha)}`);
    };
    if (/^ *\t/.test(linha)) recusa('tab na indentação');
    const recuo = linha.match(/^ */)[0].length;
    if (nota === 'aberta') {
      if (!/\S/.test(linha)) continue;
      if (recuo < RECUO_CONTINUACAO) recusa(`string de ${campo} sem fechar`);
      const { fechou, resto } = aspasSimples(linha.slice(recuo));
      if (fechou) {
        if (!/^\s*(?:#.*)?$/.test(resto)) recusa(`lixo depois da string de ${campo}`);
        nota = 'nao';
      }
      continue;
    }
    if (!conteudo(linha)) continue;
    if (recuo <= 2) {
      if (recuo !== 2) recusa('meta.fx tem de acabar numa chave irmã a 2 espaços');
      fimFx = i;
      break;
    }
    if (recuo >= RECUO_CONTINUACAO && nota === 'aguarda') {
      if (linha[recuo] !== "'") recusa(`continuação de ${campo} fora de aspas simples`);
      const { fechou, resto } = aspasSimples(linha.slice(recuo + 1));
      if (fechou && !/^\s*(?:#.*)?$/.test(resto)) recusa(`lixo depois da string de ${campo}`);
      nota = fechou ? 'nao' : 'aberta';
      continue;
    }
    nota = 'nao';
    if (recuo === 4) {
      const m = linha.match(MOEDA) || recusa('moeda fora da forma "    XXX:"');
      if (m[1] in fx) recusa('moeda duplicada');
      moeda = fx[m[1]] = {};
      campo = undefined;
    } else if (recuo === 6) {
      if (!moeda) recusa('campo sem moeda');
      const m = linha.match(CAMPO) || recusa('campo fora da forma "      chave: valor"');
      if (m[1] in moeda) recusa('campo duplicado');
      campo = m[1];
      const bruto = m[2] ?? '';
      moeda[campo] = bruto;
      const vazio = /^(?:#.*)?$/.test(bruto.trim());
      if (vazio) {
        nota = VIGIADOS.includes(campo) ? 'nao' : 'aguarda';
      } else if (!escalar(bruto)) {
        // Só a aspa simples aberta continua; o resto que não fecha é recusado.
        const aberta = !VIGIADOS.includes(campo) && /^'/.test(bruto.trim());
        if (!aberta || aspasSimples(bruto.trim().slice(1)).fechou) {
          recusa(`valor de ${campo} não fecha numa linha`);
        }
        nota = 'aberta';
      }
    } else {
      recusa(
        recuo >= RECUO_CONTINUACAO
          ? `continuação fora de string entre aspas simples (campo ${campo ?? 'nenhum'})`
          : 'indentação inesperada',
      );
    }
  }
  if (nota === 'aberta') throw new Error(`meta.fx: string de ${campo} sem fechar`);
  // Bloco que vai até a coluna 0 (ou o fim do arquivo): um campo da moeda na
  // coluna 0 encerraria meta e sumiria. O arquivo tem chaves de meta depois de fx.
  if (fimFx === fim) throw new Error('meta.fx: o bloco tem de acabar numa chave irmã a 2 espaços');
  vigiadoFora(linhas, bloco, fimFx);
  if (Object.keys(fx).length === 0) throw new Error('meta.fx: bloco sem nenhuma moeda');
  for (const [nome, campos] of Object.entries(fx)) {
    if (!('per_usd' in campos)) throw new Error(`meta.fx.${nome}: moeda sem per_usd`);
  }
  return fx;
}

/** As moedas de `meta.fx`, com os campos que a regra lê. */
function readFx(yaml) {
  const fx = {};
  for (const [nome, campos] of Object.entries(fxEntries(yaml))) {
    fx[nome] = {
      per_usd: decimal(campos.per_usd),
      checked_at: textoEscalar(campos.checked_at),
      staleness_days: decimal(campos.staleness_days ?? '', true),
    };
    if ('image_divisor' in campos) fx[nome].image_divisor = decimal(campos.image_divisor);
    if ('margin_floor_pct' in campos) fx[nome].margin_floor_pct = decimal(campos.margin_floor_pct);
  }
  return fx;
}

/**
 * `AAAA-MM-DD` de calendário real, em ms UTC; NaN para o resto. O Date.parse
 * sozinho aceita formatos frouxos e normaliza 30/02 para março.
 */
function dataIso(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return NaN;
  const em = Date.parse(`${texto}T00:00:00Z`);
  return Number.isFinite(em) && new Date(em).toISOString().startsWith(texto) ? em : NaN;
}

/**
 * Uma mensagem por moeda cuja cotação passou de `staleness_days` mais
 * FOLGA_SENSOR_DIAS. A idade conta até o fim do dia UTC de `now`: o dia do
 * vencimento é o último dia válido, e um conferente em outro fuso não vê
 * vermelho fantasma.
 */
function staleQuotes(fx, now) {
  const d = new Date(now);
  const fimDoDia = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59);
  const vencidas = [];
  for (const [moeda, linha] of Object.entries(fx)) {
    const em = dataIso(linha.checked_at);
    if (!Number.isFinite(em) || !Number.isFinite(linha.staleness_days)) {
      vencidas.push(`${moeda}: checked_at/staleness_days ilegível — o sensor não sabe a idade`);
      continue;
    }
    const idade = (fimDoDia - em) / DIA_MS;
    if (idade > linha.staleness_days + FOLGA_SENSOR_DIAS) {
      vencidas.push(
        `${moeda}: cotação de ${Math.floor(idade)}d (checked_at ${linha.checked_at}, vence em ${linha.staleness_days}d + ${FOLGA_SENSOR_DIAS}d de folga do sensor)`,
      );
    }
  }
  return vencidas;
}

/**
 * Margem em %, arredondada a MARGEM_CASAS casas decimais. Sem o arredondamento,
 * 5,5275 / 5,5 - 1 dá 0,49999999999998934% em ponto flutuante e a margem
 * decimal de 0,5% exatos ficava "abaixo do piso de 0,5%". Seis casas de % são
 * 1e-8 da razão: muito abaixo do passo da cotação (1e-4) e do divisor.
 */
const MARGEM_CASAS = 6;
const margemPct = (cotacao, divisor) =>
  Number(((cotacao / divisor - 1) * 100).toFixed(MARGEM_CASAS));
/**
 * Margem positiva exibida com 2 casas TRUNCADAS: arredondar mostrava 0,4999%
 * como "0.50%, abaixo do piso de 0.5%". Pelo texto, não por Math.floor, que
 * erra em 0,29 * 100 = 28,999….
 */
const truncado = (margem) => margem.toFixed(MARGEM_CASAS).replace(/(\.\d{2})\d*$/, '$1');

/**
 * Margem da tabela de cada moeda com `image_divisor`: `vermelhos` quando a
 * cotação é <= divisor (vende abaixo do custo) ou algum número é ilegível;
 * `amarelos` quando a margem fica abaixo do piso. Não lê data nem relógio.
 */
function marginAlerts(fx) {
  const vermelhos = [];
  const amarelos = [];
  for (const [moeda, linha] of Object.entries(fx)) {
    if (!('image_divisor' in linha)) continue;
    const { per_usd: cotacao, image_divisor: divisor } = linha;
    const piso = 'margin_floor_pct' in linha ? linha.margin_floor_pct : MARGEM_PISO_PADRAO_PCT;
    if (![cotacao, divisor].every((n) => Number.isFinite(n) && n > 0)) {
      vermelhos.push(
        `${moeda}: per_usd/image_divisor deve ser número finito e > 0 (lido: ${cotacao}/${divisor}) — o sensor não sabe a margem`,
      );
      continue;
    }
    // Piso 0 calaria o amarelo e fecharia a issue; Infinity o deixaria eterno.
    if (!(Number.isFinite(piso) && piso > 0)) {
      vermelhos.push(
        `${moeda}: margin_floor_pct deve ser número finito e > 0 (lido: ${piso}) — o sensor não sabe o piso`,
      );
      continue;
    }
    const margem = margemPct(cotacao, divisor);
    if (cotacao <= divisor) {
      vermelhos.push(
        `${moeda}: cotação ${cotacao} <= divisor da imagem ${divisor} — a tabela ${moeda} vende abaixo do custo (margem ${margem.toFixed(2)}%)`,
      );
    } else if (margem < piso) {
      amarelos.push(
        `${moeda}: margem da tabela ${moeda} de ${truncado(margem)}% (cotação ${cotacao}, divisor ${divisor}), abaixo do piso de ${piso}%`,
      );
    }
  }
  return { vermelhos, amarelos };
}

function issueBody(vencidas, runUrl) {
  return [
    'O sensor semanal da cotação de câmbio encontrou:',
    '',
    ...vencidas.map((v) => `- ${v}`),
    '',
    'Renovar: ler a fonte registrada (`meta.fx.<moeda>.source`, frankfurter/BCE) e',
    'escrever `per_usd` e `checked_at` com o valor DA FONTE, num PR do fork.',
    'O divisor BRL da imagem (5,5) é decisão comercial (task #495) e não muda por aqui.',
    runUrl ? `\nRun: ${runUrl}` : '',
  ].join('\n');
}

function marginIssueBody(vermelhos, runUrl) {
  return [
    'O sensor da cotação de câmbio encontrou a tabela BRL abaixo do custo:',
    '',
    ...vermelhos.map((v) => `- ${v}`),
    '',
    'A banda de 10% do spec (fallback_band_pct) é simétrica e não acende aqui.',
    'O divisor 5,5 é o preço que o cliente paga (decisão do dono, task #495; mantido',
    'em 01/12/2026 com margem ~1%): repinar o preço ou rever a margem é decisão do dono,',
    'não deste alarme. Conferir antes se a cotação no yaml é a da fonte.',
    runUrl ? `\nRun: ${runUrl}` : '',
  ].join('\n');
}

function lowMarginIssueBody(amarelos, runUrl) {
  return [
    'O sensor da cotação de câmbio encontrou a margem da tabela BRL abaixo do piso:',
    '',
    ...amarelos.map((a) => `- ${a}`),
    '',
    'Ainda não é prejuízo (isso abre fx-margin-negative e derruba o job). A decisão do',
    'dono de 01/12/2026 foi manter o divisor 5,5 com margem ~1% e reavaliar se o câmbio',
    'cair mais: é essa reavaliação que este aviso chama. O piso é',
    '`meta.fx.BRL.margin_floor_pct` no provider-costs.yaml.',
    runUrl ? `\nRun: ${runUrl}` : '',
  ].join('\n');
}

const SENSOR_IDADE = {
  label: ISSUE_LABEL,
  title: ISSUE_TITLE,
  color: 'd93f0b',
  description: 'Sensor semanal: cotação de câmbio vencida no provider-costs.yaml',
  body: issueBody,
  resolvido: 'Cotação renovada; o sensor não encontrou nada vencido.',
};

const SENSOR_MARGEM_BAIXA = {
  label: LOW_MARGIN_ISSUE_LABEL,
  title: LOW_MARGIN_ISSUE_TITLE,
  color: 'fbca04',
  description: 'Sensor de câmbio: margem da tabela BRL abaixo de margin_floor_pct',
  body: lowMarginIssueBody,
  resolvido:
    'A margem da tabela BRL voltou acima do piso (ou ficou negativa: ver fx-margin-negative).',
};

const SENSOR_MARGEM = {
  label: MARGIN_ISSUE_LABEL,
  title: MARGIN_ISSUE_TITLE,
  color: 'b60205',
  description: 'Sensor de câmbio: cotação <= divisor da tabela BRL (margem <= 0)',
  body: marginIssueBody,
  resolvido: 'A cotação voltou acima do divisor; a tabela BRL não vende mais abaixo do custo.',
};

/** Abre ou comenta a issue de `vencidas`; fecha a aberta quando não há. */
function reportIssue({ vencidas, ...resto }) {
  return syncIssue({ sensor: SENSOR_IDADE, achados: vencidas, ...resto });
}

/** Abre ou comenta a issue de margem negativa; fecha a aberta quando a margem volta. */
function reportMarginIssue({ vermelhos, ...resto }) {
  return syncIssue({ sensor: SENSOR_MARGEM, achados: vermelhos, ...resto });
}

/** Abre ou comenta a issue de margem abaixo do piso; fecha a aberta quando ela sobe. */
function reportLowMarginIssue({ amarelos, ...resto }) {
  return syncIssue({ sensor: SENSOR_MARGEM_BAIXA, achados: amarelos, ...resto });
}

/** Vencida ou margem <= 0 derrubam o job; margem abaixo do piso só abre issue. */
function exitCode({ vencidas, vermelhos }) {
  return vencidas.length > 0 || vermelhos.length > 0 ? 1 : 0;
}

/**
 * Abre ou comenta a issue com o rótulo do sensor quando há achado; fecha a
 * aberta quando não há. Erro da API sobe: o job tem de ficar vermelho se o
 * aviso não chegou.
 */
async function syncIssue({ sensor, achados, repo, token, runUrl, fetchImpl = fetch }) {
  const base = `https://api.github.com/repos/${repo}`;
  const api = async (metodo, rota, corpo) => {
    const r = await fetchImpl(`${base}${rota}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(corpo ? { 'Content-Type': 'application/json' } : {}),
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    if (!r.ok && !(metodo === 'POST' && rota === '/labels' && r.status === 422)) {
      throw new Error(`GitHub ${metodo} ${rota}: HTTP ${r.status}`);
    }
    return r.status === 204 ? null : r.json();
  };

  const abertas = await api('GET', `/issues?state=open&labels=${sensor.label}&per_page=10`);
  const aberta = (abertas || []).find((i) => !i.pull_request);
  if (achados.length === 0) {
    if (!aberta) return 'nada a fazer';
    await api('POST', `/issues/${aberta.number}/comments`, {
      body: `${sensor.resolvido}${runUrl ? `\n\nRun: ${runUrl}` : ''}`,
    });
    await api('PATCH', `/issues/${aberta.number}`, { state: 'closed' });
    return `fechou #${aberta.number}`;
  }
  if (aberta) {
    await api('POST', `/issues/${aberta.number}/comments`, { body: sensor.body(achados, runUrl) });
    return `comentou #${aberta.number}`;
  }
  // 422 = o rótulo já existe; qualquer outro erro sobe.
  await api('POST', '/labels', {
    name: sensor.label,
    color: sensor.color,
    description: sensor.description,
  });
  const nova = await api('POST', '/issues', {
    title: sensor.title,
    body: sensor.body(achados, runUrl),
    labels: [sensor.label],
  });
  return `abriu #${nova.number}`;
}

/**
 * Uma rodada do sensor sobre o texto do yaml: relata, sincroniza as issues
 * (com token) e devolve o código de saída. Yaml que o leitor recusa lança
 * ANTES de qualquer chamada à API: nenhuma issue é fechada por leitura ruim.
 */
async function run({ texto: yaml, now, env, fetchImpl, log = console }) {
  const fx = readFx(yaml);
  const vencidas = staleQuotes(fx, now);
  const { vermelhos, amarelos } = marginAlerts(fx);
  for (const v of vencidas) log.error(`VENCIDA: ${v}`);
  for (const v of vermelhos) log.error(`MARGEM: ${v}`);
  for (const a of amarelos) log.warn(`AVISO: ${a}`);
  const { GITHUB_TOKEN: token, REPO: repo, RUN_URL: runUrl } = env;
  if (token && repo) {
    const comum = { repo, token, runUrl, ...(fetchImpl ? { fetchImpl } : {}) };
    log.log(`issue idade: ${await reportIssue({ vencidas, ...comum })}`);
    log.log(`issue margem: ${await reportMarginIssue({ vermelhos, ...comum })}`);
    log.log(`issue margem baixa: ${await reportLowMarginIssue({ amarelos, ...comum })}`);
  }
  const codigo = exitCode({ vencidas, vermelhos });
  if (codigo === 0) log.log('fx-quote-age: nenhuma cotação vencida e nenhuma margem negativa');
  return codigo;
}

async function main() {
  const codigo = await run({
    texto: fs.readFileSync(TABELA, 'utf8'),
    now: Date.now(),
    env: process.env,
  });
  process.exit(codigo);
}

module.exports = {
  ISSUE_LABEL,
  MARGIN_ISSUE_LABEL,
  LOW_MARGIN_ISSUE_LABEL,
  FOLGA_SENSOR_DIAS,
  MARGEM_PISO_PADRAO_PCT,
  readFx,
  staleQuotes,
  marginAlerts,
  reportIssue,
  reportMarginIssue,
  reportLowMarginIssue,
  exitCode,
  run,
};

if (require.main === module) {
  main().catch((e) => {
    console.error(`fx-quote-age: ${e.message}`);
    process.exit(2);
  });
}
