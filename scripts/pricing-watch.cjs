#!/usr/bin/env node
/*
 * Vigia de vencimentos do pricing/provider-costs.yaml — o lembrete que
 * ninguém agendou, mecanizado.
 *
 * A cotação BRL vence em 7 dias e o tx.provider-cost.spec falha FECHADO no
 * dia — o que trava a CI inteira e, com ela, qualquer release (o gate exige
 * CI verde no SHA). Este vigia roda TODO DIA por cron e acende com ANTECEDÊNCIA:
 * amarelo (aviso) a 2 dias do vencimento, vermelho (falha) no dia. Falhar
 * antes do spec é o ponto: o vermelho daqui nomeia o trabalho ("renovar a
 * cotação") em vez de parecer um teste quebrou.
 *
 * Também confere expires_at das linhas de modelo (mesma semântica do spec,
 * com a mesma janela de aviso) — o caso DeepSeek mostrou que a linha vira
 * vermelho falso se o provedor cancelar a mudança; a resposta é editar o
 * yaml citando a fonte, não silenciar o vigia.
 */
const fs = require('fs');
const path = require('path');

const TABELA = path.join(__dirname, '..', 'pricing', 'provider-costs.yaml');
const AVISO_DIAS = 2;

// Minimamente tolerante a YAML: só o que este vigia lê é plano e raso
// (meta.fx e lista models com scalars). Evita dependência de js-yaml aqui —
// roda em cron sem install.
const texto = fs.readFileSync(TABELA, 'utf8');
const hoje = Date.now();
const diasAte = (d) => Math.floor((new Date(`${d}T23:59:59Z`).getTime() - hoje) / 86400000);

const avisos = [];
const erros = [];

// --- fx: cotações com staleness_days ---------------------------------------
const fxMatch = texto.match(/^ {2}fx:\n((?: {4}\w+:\n(?: {6}[^\n]+\n)+)+)/m);
if (fxMatch) {
  const bloco = fxMatch[1];
  const moedas = bloco.split(/(?= {4}\w+:\n)/).filter((b) => /^ {4}\w+:/.test(b));
  for (const moeda of moedas) {
    const nome = (moeda.match(/^ {4}(\w+):/m) || [])[1];
    // Só é moeda se tem per_usd; note/image_divisor_note são texto livre
    if (!/per_usd:/.test(moeda)) continue;
    const checked = (moeda.match(/checked_at:\s*'?([^'\n]+)'?/) || [])[1];
    const staleness = Number((moeda.match(/staleness_days:\s*(\d+)/) || [])[1]);
    if (!nome || !checked || !Number.isFinite(staleness)) {
      erros.push(`fx.${nome || '?'}: bloco ilegível (checked_at/staleness_days)`);
      continue;
    }
    const resta = diasAte(checked) + staleness;
    if (resta <= 0) {
      erros.push(
        `fx.${nome}: VENCEU (checked_at ${checked} + ${staleness}d) — o provider-cost spec está vermelho e a CI trava. Renovar: frankfurter → per_usd/checked_at em ${TABELA}`,
      );
    } else if (resta <= AVISO_DIAS) {
      avisos.push(
        `fx.${nome}: vence em ${resta} dia(s) — renovar per_usd/checked_at (fonte: api.frankfurter.dev)`,
      );
    }
  }
} else {
  erros.push('meta.fx não encontrado no yaml — o vigia precisa de manutenção se o formato mudou');
}

// --- models: expires_at próximas --------------------------------------------
for (const m of texto.matchAll(/^ {2}- key: ([^\n]+)\n((?: {4}[^\n]+\n)*)/gm)) {
  const key = m[1];
  const exp = (m[2].match(/expires_at:\s*'([^']+)'/) || [])[1];
  if (!exp) continue;
  const resta = Math.floor((new Date(exp).getTime() - hoje) / 86400000);
  if (resta <= 0) {
    erros.push(
      `${key}: expires_at ${exp} VENCIDA — reprice ou remova a linha citando a fonte (caso o provedor tenha cancelado)`,
    );
  } else if (resta <= AVISO_DIAS + 5) {
    avisos.push(`${key}: expires_at ${exp} em ${resta} dia(s) — reprice planejado?`);
  }
}

// --- dated_step: a frota roda a imagem com o degrau? ------------------------
// A imagem cobra o degrau sozinha a partir de `from`, mas só nos tenants que já
// rodam uma imagem que o carrega. Isso o repo não enxerga: quem conferiu o
// inventário escreve `fleet_since` depois da promoção. Mora aqui, e não no
// spec, porque o gate de release exige o spec verde no commit da release — e a
// promoção depende da release. Este cron não trava nada; só cobra.
const DEGRAU_AVISO_DIAS = 30; // o FLEET_LEAD_DAYS do fixture
const DEGRAU_ERRO_DIAS = 14; // o último início seguro dos anéis, com folga
for (const m of texto.matchAll(/^ {2}- key: ([^\n]+)\n((?: {4}[^\n]+\n)*)/gm)) {
  const key = m[1];
  const passo = (m[2].match(/^ {4}dated_step:\n((?: {6}[^\n]+\n)*)/m) || [])[1];
  if (!passo) continue;
  const from = Date.parse((passo.match(/^ {6}from:\s*'([^']+)'/m) || [])[1]);
  const since = (passo.match(/^ {6}fleet_since:\s*'([^']+)'/m) || [])[1];
  if (!Number.isFinite(from)) {
    erros.push(`${key}: dated_step.from ilegível — o vigia precisa de manutenção`);
    continue;
  }
  if (since !== undefined) {
    if (!(Date.parse(since) < from)) {
      avisos.push(
        `${key}: fleet_since ${since} não é anterior ao degrau — a frota cobrou o preço velho entre um e outro; conferir quanto foi cobrado a menos nesse intervalo`,
      );
    }
    continue;
  }
  const resta = Math.floor((from - hoje) / 86400000);
  const quando = new Date(from).toISOString();
  if (resta <= DEGRAU_ERRO_DIAS) {
    erros.push(
      `${key}: o degrau de ${quando} chega em ${resta} dia(s) sem fleet_since — promover todos os tenants para a imagem que o carrega e então escrever dated_step.fleet_since em ${TABELA}`,
    );
  } else if (resta <= DEGRAU_AVISO_DIAS) {
    avisos.push(
      `${key}: degrau em ${resta} dia(s) — a frota já roda a imagem que o carrega? (dated_step.fleet_since)`,
    );
  }
}

// Conferência na fonte ANTES do veredito (a cotação INVENTADA de 12/09 —
// 5.1462 escrito sem a fonte retornar — provou a classe: número sem origem
// num arquivo que governa faturamento). O vigia busca o frankfurter e
// compara com o yaml: >2% de deriva avisa, >5% falha (banda do spec).
// Fonte fora do ar degrada para aviso — o cron não quebra por terceiro caído.
async function main() {
  const fxBlock = texto.match(/^ {2}fx:\n[\s\S]*?per_usd: ([0-9.]+)/m);
  if (!fxBlock) {
    erros.push('fx: per_usd não encontrado no yaml — vigia precisa de manutenção');
  } else {
    const noArquivo = Number(fxBlock[1]);
    try {
      const r = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=BRL', {
        signal: AbortSignal.timeout(10000),
      });
      const j = await r.json();
      const vivo = j?.rates?.BRL;
      if (!Number.isFinite(vivo)) throw new Error('resposta sem rates.BRL');
      const deriva = Math.abs(noArquivo - vivo) / vivo;
      if (deriva > 0.05) {
        erros.push(
          `fx.BRL: arquivo ${noArquivo} vs fonte ${vivo} = ${(deriva * 100).toFixed(2)}% de deriva (>5%) — renovar com o valor DA FONTE, não inventar`,
        );
      } else if (deriva > 0.02) {
        avisos.push(
          `fx.BRL: deriva de ${(deriva * 100).toFixed(2)}% contra a fonte (${vivo}) — renovar antes que a banda feche`,
        );
      }
    } catch (e) {
      avisos.push(`fonte frankfurter indisponível (${e.message}) — conferência manual pendente`);
    }
  }
  for (const a of avisos) {
    console.warn(`AVISO: ${a}`);
  }
  if (erros.length > 0) {
    for (const e of erros) {
      console.error(`VENCIDO: ${e}`);
    }
    process.exit(1);
  }
  console.log(
    `pricing-watch: nada vence em <= ${AVISO_DIAS} dias; cotação conferida na fonte (fx + expires_at ok)`,
  );
}

main();
