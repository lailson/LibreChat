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
 * reprova o PR mas é pega aqui. O job não instala nada: o yaml é lido pelo
 * js-yaml vendorizado em scripts/vendor/js-yaml (ver readFx). Esquema, domínio
 * dos números e issues: docs/fx-quote-age.md.
 *
 *   node scripts/fx-quote-age.cjs            # só relata (sem GITHUB_TOKEN)
 *   GITHUB_TOKEN=… REPO=owner/repo node scripts/fx-quote-age.cjs
 */
const fs = require('fs');
const path = require('path');
const yaml = require('./vendor/js-yaml/js-yaml.js');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const ISSUE_LABEL = 'fx-quote-stale';
const ISSUE_TITLE = 'Cotação de câmbio vencida em pricing/provider-costs.yaml';
const MARGIN_ISSUE_LABEL = 'fx-margin-negative';
const MARGIN_ISSUE_TITLE = 'Tabela BRL vendendo abaixo do custo: cotação <= divisor da imagem';
const LOW_MARGIN_ISSUE_LABEL = 'fx-margin-low';
const LOW_MARGIN_ISSUE_TITLE = 'Margem da tabela BRL abaixo do piso: reavaliar o divisor';
const UNREADABLE_ISSUE_LABEL = 'fx-sensor-unreadable';
const UNREADABLE_ISSUE_TITLE = 'Sensor de câmbio não conseguiu ler o arquivo de preços';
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
 * `AAAA-MM-DD` de calendário real, em ms UTC; NaN para o resto. O Date.parse
 * sozinho aceita formatos frouxos e normaliza 30/02 para março.
 */
function dataIso(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return NaN;
  const em = Date.parse(`${texto}T00:00:00Z`);
  return Number.isFinite(em) && new Date(em).toISOString().startsWith(texto) ? em : NaN;
}

/**
 * Número do yaml com o TEXTO que o escreveu. O schema do sensor troca os tipos
 * int e float do js-yaml por estes, que dão o mesmo valor e guardam o literal:
 * o domínio dos campos da margem é conferido no texto, porque o double já
 * perdeu a informação (5.52749999999999999 e 5.5275 são o mesmo double; Fable,
 * r8 da #387). `toString` mantém a chave numérica de mapa igual à do js-yaml.
 */
class Literal {
  constructor(valor, texto) {
    this.valor = valor;
    this.texto = texto;
  }
  toString() {
    return String(this.valor);
  }
  get [Symbol.toStringTag]() {
    return 'LiteralYaml';
  }
}
const comTexto = (tag) => {
  const tipo = yaml.DEFAULT_SCHEMA.implicit.find((t) => t.tag === tag);
  return new yaml.Type(tag, {
    kind: 'scalar',
    resolve: tipo.resolve,
    construct: (texto) => new Literal(tipo.construct(texto), texto),
  });
};
const SCHEMA = yaml.DEFAULT_SCHEMA.extend({
  implicit: [comTexto('tag:yaml.org,2002:int'), comTexto('tag:yaml.org,2002:float')],
});
const valorDe = (v) => (v instanceof Literal ? v.valor : v);
const lido = (v) => JSON.stringify(v instanceof Literal ? v.texto : v);

/**
 * Domínio dos números da margem: decimal simples no TEXTO do yaml (sem sinal,
 * expoente, base, `_` ou zero à esquerda), com até CASAS_FX casas e numa faixa
 * plausível. Fora dele a conta exata da margem não vale: o double de
 * 1000000000000000256 escreve-se 1000000000000000300, e um piso de 2.8e-14
 * fechava fx-margin-low abaixo do piso (Astra, r8 da #387). Dentro dele o
 * número tem no máximo 14 dígitos significativos (6 inteiros + 8 casas), o
 * double o guarda sem perda e String(n) devolve o mesmo decimal.
 * Faixas: per_usd vale para qualquer moeda contra o dólar (JPY ~150, IDR
 * ~16000); image_divisor é o divisor da tabela BRL (5,5 hoje); o piso é %.
 */
const CASAS_FX = 8;
const DECIMAL_FX = new RegExp(`^(?:0|[1-9]\\d*)(?:\\.\\d{1,${CASAS_FX}})?$`);
/** Faixas do domínio; `aberto` exclui o extremo. A prova das fronteiras as lê. */
const DOMINIO_FX = {
  per_usd: { min: 0.01, max: 100000 },
  image_divisor: { min: 0.5, max: 50 },
  margin_floor_pct: { min: 0, max: 100, aberto: true },
};
/** Motivo da recusa de um número da margem, ou undefined se está no domínio. */
const decimal =
  ({ min, max, aberto }) =>
  (v) => {
    if (!(v instanceof Literal) || !DECIMAL_FX.test(v.texto))
      return `tem de ser decimal simples de até ${CASAS_FX} casas`;
    const dentro = aberto ? v.valor > min && v.valor < max : v.valor >= min && v.valor <= max;
    if (!dentro) return `fora da faixa ${aberto ? `> ${min} e < ${max}` : `de ${min} a ${max}`}`;
    return undefined;
  };

/**
 * Campos que a regra lê em `meta.fx.<moeda>`, com a forma exigida. Os demais
 * campos da moeda só podem ser texto de apoio (`source`, `note`, `*_note`):
 * chave desconhecida é recusada, para que um campo vigiado escrito errado
 * (`image_divsor`) não vire "campo ausente" e cale o alarme.
 */
const CAMPOS_FX = {
  per_usd: { obrigatorio: true, recusa: decimal(DOMINIO_FX.per_usd) },
  checked_at: {
    obrigatorio: true,
    recusa: (v) =>
      Number.isFinite(dataIso(v)) ? undefined : "tem de ser texto 'AAAA-MM-DD' entre aspas",
  },
  staleness_days: {
    obrigatorio: true,
    recusa: (v) =>
      Number.isInteger(valorDe(v)) && valorDe(v) > 0 ? undefined : 'tem de ser inteiro > 0',
  },
  image_divisor: { obrigatorio: false, recusa: decimal(DOMINIO_FX.image_divisor) },
  margin_floor_pct: { obrigatorio: false, recusa: decimal(DOMINIO_FX.margin_floor_pct) },
};
/**
 * Moedas cuja margem o sensor vigia: têm de existir em meta.fx e trazer
 * `image_divisor` e `margin_floor_pct`. Sem eles a margem não é conferida, e o
 * run() fechava fx-margin-negative como "voltou acima do divisor" (GLM, #387).
 */
const MOEDAS_COM_MARGEM = ['BRL'];
const CAMPOS_DA_MARGEM = ['image_divisor', 'margin_floor_pct'];
const TEXTO_FX = /^(?:source|note|[a-z][a-z_]*_note)$/;
const MOEDA_FX = /^[A-Z]{3}$/;
const objeto = (v) => Object.prototype.toString.call(v) === '[object Object]';

/**
 * As moedas de `meta.fx`, com os campos que a regra lê.
 *
 * O yaml é lido pelo js-yaml de verdade (scripts/vendor/js-yaml, cópia exata
 * do 4.3.2 do npm, porque o job não instala nada), com o schema padrão (só os
 * números guardam também o texto, ver Literal). Seis
 * rodadas da #387 mostraram que um leitor à mão sempre deixava passar uma forma
 * de YAML válido lida com outro câmbio (CR solto, escalar de bloco, string
 * multilinha, âncora, tag, chave explícita, escape na chave). Aqui o valor é o
 * do parser, e o esquema de meta.fx é conferido à parte: tipos, faixas, chaves
 * obrigatórias e nenhuma chave desconhecida. Falha de parse ou de esquema LANÇA:
 * o sensor recusa (exit 2) em vez de ler "campo ausente" e calar o alarme.
 */
function readFx(texto) {
  let doc;
  try {
    // Primeiro o js-yaml padrão decide se o arquivo é legível; só então o schema
    // que guarda o texto dos números. O Literal é objeto, e um merge `<<: 5` que
    // o js-yaml recusa passava por ele (Fable, r9 da #387).
    yaml.load(texto, { schema: yaml.DEFAULT_SCHEMA });
    doc = yaml.load(texto, { schema: SCHEMA });
  } catch (erro) {
    throw new Error(`meta.fx: o yaml não é lido pelo js-yaml: ${erro.message.split('\n')[0]}`);
  }
  if (!objeto(doc)) throw new Error('meta.fx: o documento não é um mapa');
  if (!objeto(doc.meta)) throw new Error('meta.fx: o documento não tem o mapa meta');
  const bruto = doc.meta.fx;
  if (!objeto(bruto)) throw new Error('meta.fx: meta não tem o mapa fx');
  const moedas = Object.keys(bruto);
  if (moedas.length === 0) throw new Error('meta.fx: bloco sem nenhuma moeda');
  for (const moeda of MOEDAS_COM_MARGEM) {
    if (!moedas.includes(moeda))
      throw new Error(`meta.fx: sem a moeda ${moeda}, cuja margem é vigiada`);
  }
  const fx = {};
  for (const moeda of moedas) {
    const campos = bruto[moeda];
    const recusa = (motivo) => {
      throw new Error(`meta.fx.${moeda}: ${motivo}`);
    };
    if (!MOEDA_FX.test(moeda)) recusa('moeda fora da forma "XXX" (três maiúsculas)');
    if (!objeto(campos)) recusa('a moeda não é um mapa');
    for (const [chave, valor] of Object.entries(campos)) {
      if (Object.hasOwn(CAMPOS_FX, chave)) continue;
      if (!TEXTO_FX.test(chave)) recusa(`chave desconhecida ${JSON.stringify(chave)}`);
      if (typeof valor !== 'string') recusa(`${chave} tem de ser texto`);
    }
    fx[moeda] = {};
    for (const [campo, regra] of Object.entries(CAMPOS_FX)) {
      if (!(campo in campos)) {
        const daMargem = MOEDAS_COM_MARGEM.includes(moeda) && CAMPOS_DA_MARGEM.includes(campo);
        if (regra.obrigatorio || daMargem) recusa(`sem ${campo}`);
        continue;
      }
      const motivo = regra.recusa(campos[campo]);
      if (motivo) recusa(`${campo} ${motivo} (lido: ${lido(campos[campo])})`);
      fx[moeda][campo] = valorDe(campos[campo]);
    }
  }
  return fx;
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
    // Data depois de hoje (UTC) não é cotação em dia: é erro de digitação, e
    // tratá-la como fresca fecharia a issue de idade por anos (Astra, r5).
    if (em > fimDoDia) {
      vencidas.push(
        `${moeda}: checked_at ${linha.checked_at} no futuro — o sensor não sabe a idade`,
      );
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
 * O número como fração decimal EXATA `{ num, den }` (BigInt), a partir da forma
 * decimal mais curta que o JS dá para ele, que é a que o yaml escreveu (até 15
 * dígitos). 5.52749999 vira 552749999 / 10^8.
 */
function racional(n) {
  const [mantissa, expoente = '0'] = String(n).split('e');
  const [inteira, fracao = ''] = mantissa.split('.');
  const e = Number(expoente) - fracao.length;
  const num = BigInt(inteira + fracao);
  return e >= 0 ? { num: num * 10n ** BigInt(e), den: 1n } : { num, den: 10n ** BigInt(-e) };
}

/**
 * Margem comparada SEM arredondar: com frações decimais exatas, não com ponto
 * flutuante. Arredondar a margem para decidir dava falso verde (Astra, r7 da
 * #387): 5.52749999 / 5.5 - 1 = 0,4999998%, arredondada a 0,5%, "não abaixo do
 * piso", e a issue fx-margin-low fechava. E o ponto flutuante sozinho dava o
 * falso amarelo oposto: 5.5275 / 5.5 - 1 = 0,49999999999998934%, quando o
 * decimal é 0,5% exatos. `negativa`: cotação <= divisor; `abaixo`: margem < piso.
 * `centesimos` (truncados) é só para a mensagem.
 */
function margemExata(cotacao, divisor, piso) {
  const c = racional(cotacao);
  const d = racional(divisor);
  const p = racional(piso);
  // c/d - 1 = (cn*dd - dn*cd) / (dn*cd); tudo positivo nos denominadores.
  const dif = c.num * d.den - d.num * c.den;
  const base = d.num * c.den;
  return {
    negativa: dif <= 0n,
    // 100 * dif / base < pn / pd  <=>  100 * pd * dif < pn * base
    abaixo: 100n * p.den * dif < p.num * base,
    centesimos: dif > 0n ? (10000n * dif) / base : undefined,
  };
}
/** Centésimos de ponto percentual, truncados, como texto: 49n vira '0.49'. */
const pct = (centesimos) => `${centesimos / 100n}.${String(centesimos % 100n).padStart(2, '0')}`;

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
    const margem = margemExata(cotacao, divisor, piso);
    if (margem.negativa) {
      const exibida = ((cotacao / divisor - 1) * 100).toFixed(2);
      vermelhos.push(
        `${moeda}: cotação ${cotacao} <= divisor da imagem ${divisor} — a tabela ${moeda} vende abaixo do custo (margem ${exibida}%)`,
      );
    } else if (margem.abaixo) {
      amarelos.push(
        `${moeda}: margem da tabela ${moeda} de ${pct(margem.centesimos)}% (cotação ${cotacao}, divisor ${divisor}), abaixo do piso de ${piso}%`,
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

function unreadableIssueBody(falhas, runUrl) {
  return [
    'O sensor da cotação de câmbio RECUSOU pricing/provider-costs.yaml:',
    '',
    ...falhas.map((f) => `- ${f}`),
    '',
    'Nesta rodada a idade da cotação e a margem da tabela BRL NÃO foram conferidas: um',
    'alarme de margem negativa pode estar mudo. As issues de idade e de margem não foram',
    'mexidas (nenhuma foi fechada). Corrigir o yaml num PR do fork; o sensor lê com o',
    'js-yaml e exige meta.fx.<moeda> com per_usd, checked_at entre aspas, staleness_days',
    'inteiro e nenhuma chave desconhecida.',
    runUrl ? `\nRun: ${runUrl}` : '',
  ].join('\n');
}

const SENSOR_ILEGIVEL = {
  label: UNREADABLE_ISSUE_LABEL,
  title: UNREADABLE_ISSUE_TITLE,
  color: '5319e7',
  description: 'Sensor de câmbio: provider-costs.yaml recusado (parse ou esquema de meta.fx)',
  body: unreadableIssueBody,
  resolvido: 'O sensor voltou a ler o arquivo de preços; idade e margem foram conferidas.',
};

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

/** Abre ou comenta a issue de sensor ilegível; fecha a aberta quando ele volta a ler. */
function reportUnreadable({ falhas, ...resto }) {
  return syncIssue({ sensor: SENSOR_ILEGIVEL, achados: falhas, ...resto });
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
 * ANTES de qualquer chamada às issues de idade e de margem: nenhuma delas é
 * fechada por leitura ruim. Com token, a recusa abre (ou comenta) a issue
 * UNREADABLE_ISSUE_LABEL, para o vermelho do job não ser o único sinal; a
 * leitura boa fecha a que estiver aberta.
 */
async function run({ texto: yaml, now, env, fetchImpl, log = console }) {
  const { GITHUB_TOKEN: token, REPO: repo, RUN_URL: runUrl } = env;
  const comum = token && repo ? { repo, token, runUrl, ...(fetchImpl ? { fetchImpl } : {}) } : null;
  let fx;
  try {
    fx = readFx(yaml);
  } catch (erro) {
    log.error(`ILEGÍVEL: ${erro.message}`);
    if (comum) {
      log.log(
        `issue sensor ilegível: ${await reportUnreadable({ falhas: [erro.message], ...comum })}`,
      );
    }
    throw erro;
  }
  const vencidas = staleQuotes(fx, now);
  const { vermelhos, amarelos } = marginAlerts(fx);
  for (const v of vencidas) log.error(`VENCIDA: ${v}`);
  for (const v of vermelhos) log.error(`MARGEM: ${v}`);
  for (const a of amarelos) log.warn(`AVISO: ${a}`);
  if (comum) {
    log.log(`issue sensor ilegível: ${await reportUnreadable({ falhas: [], ...comum })}`);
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
  UNREADABLE_ISSUE_LABEL,
  FOLGA_SENSOR_DIAS,
  MARGEM_PISO_PADRAO_PCT,
  CASAS_FX,
  DOMINIO_FX,
  readFx,
  staleQuotes,
  marginAlerts,
  reportIssue,
  reportMarginIssue,
  reportLowMarginIssue,
  reportUnreadable,
  exitCode,
  run,
};

if (require.main === module) {
  main().catch((e) => {
    console.error(`fx-quote-age: ${e.message}`);
    process.exit(2);
  });
}
