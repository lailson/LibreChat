/**
 * O preço que a frota cobra contra o custo que o provedor cobra.
 *
 * Este teste existe porque `tx.js` era conferido contra `tx.js` e contra um
 * fixture que também é nosso: os dois dizem "o preço é X", nenhum diz "o
 * provedor cobra X". Sete tarifas saíram do custo sem ninguém notar, e a
 * correção que veio depois trocou um preço CERTO por um número que não
 * corresponde a modelo nenhum.
 *
 * `pricing/provider-costs.yaml` é a peça que faltava: cada linha carrega a URL
 * da página do provedor e a data em que foi lida. Sem isso, um teste de preço
 * prova consistência interna e chama de custo.
 *
 * A ÂNCORA DO ESCOPO É O FIXTURE, NÃO O YAML. Iterar o YAML deixaria o próprio
 * arquivo decidir o que é vigiado — modelo servido sem linha nunca seria
 * comparado, e seria o pecado original outra vez, de "tx.js contra tx.js" para
 * "tx.js contra o que o YAML quiser". `FLEET_MODELS` é a lista do que os
 * tenants servem, derivada do inventário; toda entrada dela exige custo.
 */
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { getMultiplier, getCacheMultiplier } = require('./tx');
const { FLEET_MODELS } = require('./fleetPricing.fixture');

const TABELA = path.join(__dirname, '..', '..', 'pricing', 'provider-costs.yaml');
const custo = yaml.load(fs.readFileSync(TABELA, 'utf8'));
const porChave = new Map(custo.models.map((m) => [m.key, m]));

const HOJE = new Date();
const dias = (d) => (new Date(d) - 0) / 86400000; // NaN se a data for inválida
const idade = (d) => (HOJE - new Date(d)) / 86400000;

/**
 * Banda só onde há CAUSA declarada: custo nativo em outra moeda, cuja conversão
 * anda sozinha. Para o resto é exato — OpenRouter e DeepSeek cobram em dólar, e
 * ali o número está certo ou errado. A primeira versão chaveava a banda pelo
 * regime de cartão, aplicando-a onde não havia ruído nenhum a absorver.
 */
const banda = (m) =>
  m.currency && m.currency !== 'USD' ? custo.meta.fallback_band_pct / 100 : 0.0001;

const converte = (m, campoUsd, campoNativo) => {
  if (m[campoUsd] != null) return m[campoUsd];
  const fx = custo.meta.fx[m.currency];
  return m[campoNativo] / fx.per_usd;
};

describe('o preço da frota contra o custo do provedor', () => {
  it('exige custo declarado para TODO modelo que a frota serve', () => {
    const semCusto = FLEET_MODELS.filter((f) => !porChave.has(f.model)).map((f) => f.model);
    expect(semCusto).toEqual([]);
  });

  it('compara de verdade — um conjunto vazio não é aprovação', () => {
    // Sem piso, um YAML truncado por merge ruim passa em todo `toEqual([])`.
    expect(FLEET_MODELS.length).toBeGreaterThanOrEqual(34);
    expect(custo.models.length).toBeGreaterThanOrEqual(34);
  });

  it('não aceita data inválida, ausente ou no futuro', () => {
    const ruins = [];
    for (const m of custo.models) {
      if (!Number.isFinite(dias(m.checked_at))) ruins.push(`${m.key}: checked_at inválido`);
      else if (idade(m.checked_at) < 0) ruins.push(`${m.key}: checked_at no futuro`);
      else if (idade(m.checked_at) > custo.meta.staleness_days) {
        ruins.push(`${m.key}: ${Math.floor(idade(m.checked_at))}d`);
      }
      if (!m.source) ruins.push(`${m.key}: sem fonte`);
    }
    expect(ruins).toEqual([]);
  });

  it('exige câmbio fresco para toda moeda que precifica algo', () => {
    const ruins = [];
    const moedas = new Set(
      custo.models.filter((m) => m.currency && m.currency !== 'USD').map((m) => m.currency),
    );
    for (const moeda of moedas) {
      const fx = custo.meta.fx[moeda];
      if (!fx) {
        ruins.push(`${moeda}: modelo em ${moeda} e nenhuma linha de câmbio`);
        continue;
      }
      if (!Number.isFinite(dias(fx.checked_at))) ruins.push(`${moeda}: checked_at inválido`);
      else if (idade(fx.checked_at) < 0) ruins.push(`${moeda}: checked_at no futuro`);
      else if (idade(fx.checked_at) > fx.staleness_days) {
        ruins.push(`${moeda}: cotação de ${Math.floor(idade(fx.checked_at))}d`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it('cobra o custo do provedor, nas DUAS direções, pelo caminho que a produção usa', () => {
    const fora = [];
    let comparados = 0;
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      if (!m) continue; // já falhou no primeiro teste
      const esperado = {
        prompt: converte(m, 'prompt', 'prompt_brl'),
        completion: converte(m, 'completion', 'completion_brl'),
      };
      for (const campo of ['prompt', 'completion']) {
        if (!Number.isFinite(esperado[campo])) {
          fora.push(`${m.key}.${campo}: custo ausente ou ilegível na tabela`);
          continue;
        }
        // getMultiplier, não tokenValues[chave]: prova que o modelo RESOLVE para
        // a chave certa. Guardar o número certo numa chave que ninguém alcança
        // foi a falha do PR #26 e do kimi-k2.7-code.
        const cobrado = getMultiplier({ model: f.model, endpoint: f.endpoint, tokenType: campo });
        if (!Number.isFinite(cobrado)) {
          fora.push(`${m.key}.${campo}: getMultiplier devolveu ${cobrado}`);
          continue;
        }
        comparados += 1;
        const desvio = Math.abs(cobrado / esperado[campo] - 1);
        if (desvio > banda(m)) {
          const sinal = cobrado > esperado[campo] ? 'SOBRE' : 'SUB';
          fora.push(
            `${m.key}.${campo}: cobra ${cobrado} contra custo ${esperado[campo].toFixed(6)} — ` +
              `${sinal}cobra ${(desvio * 100).toFixed(1)}%`,
          );
        }
      }
    }
    expect(fora).toEqual([]);
    expect(comparados).toBeGreaterThanOrEqual(FLEET_MODELS.length * 2 - 4);
  });

  it('cobra o custo do provedor também no CACHE, que é onde o tráfego agêntico mora', () => {
    // Contexto longo faz quase todo token de entrada virar cache read. Um erro
    // aqui custa mais que um erro no prompt, e nada olhava para cá.
    const fora = [];
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      if (!m || m.cached_input == null) continue;
      const lido = getCacheMultiplier({ cacheType: 'read', model: f.model, endpoint: f.endpoint });
      if (lido == null) continue; // NO_CACHE_RATE cobre a ausência deliberada
      const desvio = Math.abs(lido / m.cached_input - 1);
      if (desvio > banda(m)) {
        const sinal = lido > m.cached_input ? 'SOBRE' : 'SUB';
        fora.push(
          `${m.key}.cache_read: cobra ${lido} contra custo ${m.cached_input} — ` +
            `${sinal}cobra ${(desvio * 100).toFixed(1)}%`,
        );
      }
    }
    expect(fora).toEqual([]);
  });

  it('não cobra por modelo cujo preço o provedor JÁ mudou', () => {
    const vencidos = custo.models
      .filter((m) => m.expires_at && new Date(m.expires_at) <= HOJE)
      .map((m) => `${m.key} venceu em ${m.expires_at}: ${m.expiry_reason}`);
    for (const m of custo.models.filter((x) => x.expires_at && new Date(x.expires_at) > HOJE)) {
      if (new Date(m.expires_at) <= new Date(HOJE.getTime() + 21 * 86400000)) {
        console.warn(`[preço] ${m.key} vence em ${m.expires_at}: ${m.expiry_reason}`);
      }
    }
    expect(vencidos).toEqual([]);
  });
});
