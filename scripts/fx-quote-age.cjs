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
 * `staleQuotes` é a regra; o spec a importa para provar que cotação velha não
 * reprova o PR mas é pega aqui. Sem dependência (o job não instala nada): o
 * yaml é lido por regex, como no pricing-watch.
 *
 *   node scripts/fx-quote-age.cjs            # só relata (sem GITHUB_TOKEN)
 *   GITHUB_TOKEN=… REPO=owner/repo node scripts/fx-quote-age.cjs
 */
const fs = require('fs');
const path = require('path');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const ISSUE_LABEL = 'fx-quote-stale';
const ISSUE_TITLE = 'Cotação de câmbio vencida em pricing/provider-costs.yaml';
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

/** As linhas de `meta.fx` que têm `per_usd`, com os campos que a regra lê. */
function readFx(texto) {
  const bloco = texto.match(/^ {2}fx:\n((?: {4}\w+:\n(?: {6}[^\n]*\n)+)+)/m);
  if (!bloco) throw new Error('meta.fx não encontrado no yaml');
  const fx = {};
  for (const moeda of bloco[1].split(/(?= {4}\w+:\n)/)) {
    const nome = (moeda.match(/^ {4}(\w+):/) || [])[1];
    if (!nome || !/^ {6}per_usd:/m.test(moeda)) continue;
    fx[nome] = {
      per_usd: Number((moeda.match(/^ {6}per_usd:\s*([0-9.]+)/m) || [])[1]),
      checked_at: (moeda.match(/^ {6}checked_at:\s*'?([^'\n]+)'?/m) || [])[1],
      staleness_days: Number((moeda.match(/^ {6}staleness_days:\s*(\d+)/m) || [])[1]),
    };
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
    const em = Date.parse(linha.checked_at);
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

/**
 * Abre ou comenta a issue com ISSUE_LABEL quando há cotação vencida; fecha a
 * aberta quando não há. Erro da API sobe: o job tem de ficar vermelho se o
 * aviso não chegou.
 */
async function reportIssue({ vencidas, repo, token, runUrl, fetchImpl = fetch }) {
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

  const abertas = await api('GET', `/issues?state=open&labels=${ISSUE_LABEL}&per_page=10`);
  const aberta = (abertas || []).find((i) => !i.pull_request);
  if (vencidas.length === 0) {
    if (!aberta) return 'nada a fazer';
    await api('POST', `/issues/${aberta.number}/comments`, {
      body: `Cotação renovada; o sensor não encontrou nada vencido.${runUrl ? `\n\nRun: ${runUrl}` : ''}`,
    });
    await api('PATCH', `/issues/${aberta.number}`, { state: 'closed' });
    return `fechou #${aberta.number}`;
  }
  if (aberta) {
    await api('POST', `/issues/${aberta.number}/comments`, { body: issueBody(vencidas, runUrl) });
    return `comentou #${aberta.number}`;
  }
  // 422 = o rótulo já existe; qualquer outro erro sobe.
  await api('POST', '/labels', {
    name: ISSUE_LABEL,
    color: 'd93f0b',
    description: 'Sensor semanal: cotação de câmbio vencida no provider-costs.yaml',
  });
  const nova = await api('POST', '/issues', {
    title: ISSUE_TITLE,
    body: issueBody(vencidas, runUrl),
    labels: [ISSUE_LABEL],
  });
  return `abriu #${nova.number}`;
}

async function main() {
  const vencidas = staleQuotes(readFx(fs.readFileSync(TABELA, 'utf8')), Date.now());
  for (const v of vencidas) console.error(`VENCIDA: ${v}`);
  const { GITHUB_TOKEN: token, REPO: repo, RUN_URL: runUrl } = process.env;
  if (token && repo) {
    console.log(`issue: ${await reportIssue({ vencidas, repo, token, runUrl })}`);
  }
  if (vencidas.length > 0) process.exit(1);
  console.log('fx-quote-age: nenhuma cotação vencida');
}

module.exports = { ISSUE_LABEL, FOLGA_SENSOR_DIAS, readFx, staleQuotes, reportIssue };

if (require.main === module) {
  main().catch((e) => {
    console.error(`fx-quote-age: ${e.message}`);
    process.exit(2);
  });
}
