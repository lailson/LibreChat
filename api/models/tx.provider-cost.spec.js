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
  // `?.` porque moeda sem linha de câmbio deve virar NaN e ser REPORTADA pelo
  // teste, não derrubar a suíte com um TypeError que esconde a mensagem útil.
  const fx = custo.meta.fx?.[m.currency];
  return m[campoNativo] / fx?.per_usd;
};

describe('o preço da frota contra o custo do provedor', () => {
  it('exige os escalares que governam a própria comparação', () => {
    // Sem isto, `desvio > undefined` é false e `x / NaN` nunca excede banda
    // nenhuma: apagar um campo de meta desliga a comparação sem derrubar nada.
    for (const campo of ['staleness_days', 'fallback_band_pct']) {
      expect(Number.isFinite(custo.meta[campo])).toBe(true);
    }
    for (const [moeda, fx] of Object.entries(custo.meta.fx || {})) {
      expect(`${moeda}.per_usd finito`).toBe(
        `${moeda}.per_usd ${Number.isFinite(fx.per_usd) ? 'finito' : 'INVÁLIDO'}`,
      );
      expect(Number.isFinite(fx.staleness_days)).toBe(true);
    }
  });

  it('não aceita chave repetida — a segunda sobrescreveria a primeira em silêncio', () => {
    const vistas = new Set();
    const repetidas = [];
    for (const m of custo.models) {
      if (vistas.has(m.key)) repetidas.push(m.key);
      vistas.add(m.key);
    }
    expect(repetidas).toEqual([]);
    expect(porChave.size).toBe(custo.models.length);
  });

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
    // Contexto longo faz quase todo token de entrada virar cache read: num
    // agente, o cache É a conta. A primeira versão deste teste comparava 16 de
    // 34 e passaria tendo comparado ZERO — nenhuma linha do OpenRouter tinha
    // custo de cache declarado, então justamente glm-5.3, glm-5.2, auto e os
    // DeepSeek pulavam calados. O piso abaixo é o que impede isso de voltar.
    const fora = [];
    let comparados = 0;
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      if (!m) continue;
      const esperado = m.cache_read;
      const lido = getCacheMultiplier({ cacheType: 'read', model: f.model, endpoint: f.endpoint });
      if (esperado == null) {
        // Sem custo declarado não há o que comparar — mas o silêncio precisa
        // ser deliberado, não acidental: se a imagem cobra cache, a tabela deve
        // dizer quanto ele custa.
        if (lido != null) fora.push(`${m.key}: cobra cache ${lido} e a tabela não declara custo`);
        continue;
      }
      if (lido == null) continue; // NO_CACHE_RATE cobre a ausência deliberada
      comparados += 1;
      const desvio = Math.abs(lido / esperado - 1);
      if (desvio > banda(m)) {
        const sinal = lido > esperado ? 'SOBRE' : 'SUB';
        fora.push(
          `${m.key}.cache_read: cobra ${lido} contra custo ${esperado} — ` +
            `${sinal}cobra ${(desvio * 100).toFixed(1)}%`,
        );
      }
    }
    expect(fora).toEqual([]);
    expect(comparados).toBeGreaterThanOrEqual(25);
  });

  it('confere a ponderação, em vez de acreditar na média', () => {
    // off_peak, peak e a fração medida estão no arquivo justamente para que a
    // média não se auto-ateste. Guardar os insumos e não conferi-los seria a
    // mesma "consistência interna chamada de custo" que este teste condena,
    // uma camada acima.
    const fora = [];
    for (const m of custo.models.filter((x) => x.off_peak && x.peak)) {
      const w = m.off_peak_share;
      if (!Number.isFinite(w) || w <= 0 || w > 1) {
        fora.push(`${m.key}: off_peak_share inválida (${w})`);
        continue;
      }
      for (const campo of ['prompt', 'completion']) {
        const esperado = m.off_peak[campo] * w + m.peak[campo] * (1 - w);
        if (Math.abs(m[campo] / esperado - 1) > 0.0001) {
          fora.push(`${m.key}.${campo}: ${m[campo]} não é ${esperado.toFixed(6)} ponderado`);
        }
      }
      if (m.cache_read != null && m.cache_read_inputs) {
        const esperado = m.cache_read_inputs.off_peak * w + m.cache_read_inputs.peak * (1 - w);
        if (Math.abs(m.cache_read / esperado - 1) > 0.0001) {
          fora.push(`${m.key}.cache_read: ${m.cache_read} não é ${esperado.toFixed(6)} ponderado`);
        }
      }
    }
    expect(fora).toEqual([]);
  });

  it('mantém o proxy colado no modelo que ele proxia', () => {
    // `openrouter/auto` não tem preço próprio — o catálogo devolve -1 — então a
    // tarifa dele É a do modelo para onde o roteador mais vai. Isso já era dito
    // num comentário e foi quebrado uma vez, movendo um e esquecendo o outro.
    // Aqui vira asserção, vencimento incluído: se o alvo vence, o proxy vence.
    const fora = [];
    for (const m of custo.models.filter((x) => x.is_proxy_for)) {
      const alvo = porChave.get(m.is_proxy_for);
      if (!alvo) {
        fora.push(`${m.key}: proxia ${m.is_proxy_for}, que não está na tabela`);
        continue;
      }
      for (const campo of ['prompt', 'completion', 'cache_read']) {
        if (alvo[campo] == null) continue;
        if (m[campo] !== alvo[campo]) {
          fora.push(`${m.key}.${campo} = ${m[campo]}, mas ${alvo.key}.${campo} = ${alvo[campo]}`);
        }
      }
      if ((m.expires_at || null) !== (alvo.expires_at || null)) {
        fora.push(
          `${m.key}: vencimento ${m.expires_at || 'nenhum'} contra ${alvo.expires_at || 'nenhum'} do alvo`,
        );
      }
    }
    expect(fora).toEqual([]);
  });

  it('não cobra por modelo cujo preço o provedor JÁ mudou', () => {
    // `expires_at` também passa por Number.isFinite: data ilegível aqui
    // DESARMA o alarme em silêncio, que é o oposto do que o campo existe para
    // fazer — `new Date('14/09/2026') <= HOJE` é false porque é NaN.
    const ilegiveis = custo.models
      .filter((m) => m.expires_at && !Number.isFinite(new Date(m.expires_at).getTime()))
      .map((m) => `${m.key}: expires_at ilegível (${m.expires_at})`);
    expect(ilegiveis).toEqual([]);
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
