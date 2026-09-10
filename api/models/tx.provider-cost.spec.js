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
const { FLEET_MODELS, NO_CACHE_RATE, PREMIUM_TIERS } = require('./fleetPricing.fixture');
const semCache = new Set(NO_CACHE_RATE.map((m) => m.model));

const TABELA = path.join(__dirname, '..', '..', 'pricing', 'provider-costs.yaml');
const custo = yaml.load(fs.readFileSync(TABELA, 'utf8'));
const porChave = new Map(custo.models.map((m) => [m.key, m]));

const HOJE = new Date();
// Tudo em UTC: `new Date('2026-09-10')` é meia-noite UTC e `new Date()` carrega o
// fuso da máquina, então um conferente em UTC+9 preenchendo a data pela manhã
// produzia "checked_at no futuro" — vermelho fantasma, que ensina a ignorar.
const HOJE_UTC = Date.UTC(HOJE.getUTCFullYear(), HOJE.getUTCMonth(), HOJE.getUTCDate(), 23, 59, 59);
const dias = (d) => (new Date(d) - 0) / 86400000; // NaN se a data for inválida
const idade = (d) => (HOJE_UTC - new Date(d)) / 86400000;

/**
 * Banda só onde há CAUSA declarada: custo nativo em outra moeda, cuja conversão
 * anda sozinha. Para o resto é exato — OpenRouter e DeepSeek cobram em dólar, e
 * ali o número está certo ou errado. A primeira versão chaveava a banda pelo
 * regime de cartão, aplicando-a onde não havia ruído nenhum a absorver.
 */
const banda = (m) => {
  if (!m.currency || m.currency === 'USD') return 0.0001;
  // Fixa, com TETO — e não derivada da deriva, que foi a ideia anterior e é
  // circular: o desvio que este teste mede É a deriva cambial, então uma banda
  // calculada a partir dela cobre a si mesma e o portão nunca fica vermelho.
  // Medido nas duas formas antes de trocar: com o real a 2,50 o desvio era 50%
  // e a banda 52%; verde.
  //
  // O que resta é uma decisão de política — quanto erro de divisor velho a casa
  // aceita antes de repinar — e o que impede que ela vire esconderijo é o TETO
  // abaixo, asserido: subir o knob exige editar o teto, e o teto está ao lado da
  // frase que diz o que isso significa.
  return custo.meta.fallback_band_pct / 100;
};

const converte = (m, campoUsd, campoNativo) => {
  if (!m.currency || m.currency === 'USD') return m[campoUsd];
  // Moeda estrangeira EXIGE o campo nativo e PROÍBE o campo em dólar. Preferir
  // um dos dois deixava uma conversão velha esquecida no campo USD ganhar do
  // preço nativo, e o portão passava a comparar contra um número que não é nem
  // o do provedor nem a conversão de hoje.
  if (m[campoUsd] != null) return NaN;
  const fx = custo.meta.fx?.[m.currency];
  return m[campoNativo] / fx?.per_usd;
};

describe('o preço da frota contra o custo do provedor', () => {
  it('exige os escalares que governam a própria comparação', () => {
    // Sem isto, `desvio > undefined` é false e `x / NaN` nunca excede banda
    // nenhuma: apagar um campo de meta desliga a comparação sem derrubar nada.
    // O teto do knob, asserido: a banda existe para tolerar divisor velho, não
    // para calar o teste. Passar de 5% deixa de ser tolerância e vira licença.
    expect(`banda ${custo.meta.fallback_band_pct}% <= teto 5%`).toBe(
      'banda ' + custo.meta.fallback_band_pct + '% <= teto 5%',
    );
    expect(custo.meta.fallback_band_pct).toBeLessThanOrEqual(5);
    for (const campo of ['staleness_days', 'fallback_band_pct', 'share_staleness_days']) {
      expect(`meta.${campo} finito`).toBe(
        `meta.${campo} ${Number.isFinite(custo.meta[campo]) ? 'finito' : 'AUSENTE'}`,
      );
    }
    for (const [moeda, fx] of Object.entries(custo.meta.fx || {})) {
      for (const campo of ['per_usd', 'staleness_days', 'image_divisor']) {
        expect(`fx.${moeda}.${campo} finito`).toBe(
          `fx.${moeda}.${campo} ${Number.isFinite(fx[campo]) ? 'finito' : 'AUSENTE'}`,
        );
      }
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

  it('mantém as duas listas de acordo sobre o que é servido', () => {
    // Só havia a direção frota → tabela. Linha marcada `served: true` que sumiu
    // do fixture deixava de ser comparada sem nada acusar, e o degrau dela
    // deixava de ser conferido junto.
    const naFrota = new Set(FLEET_MODELS.map((f) => f.model));
    const mentindo = custo.models
      .filter((m) => m.served !== false && !naFrota.has(m.key))
      .map((m) => `${m.key}: served, e fora de FLEET_MODELS`);
    expect(mentindo).toEqual([]);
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
      // O MESMO modelo tem dois vendedores com preços diferentes — o v4-pro
      // custa 0,70422 direto e 0,95526 pela OpenRouter. Casar só pelo nome
      // compararia contra a linha do vendedor errado, calado.
      if (m.endpoint !== f.endpoint) {
        fora.push(`${f.model}: fixture diz endpoint ${f.endpoint}, tabela diz ${m.endpoint}`);
        continue;
      }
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
        // 0/0 é NaN e NaN não excede banda nenhuma: o mesmo buraco de vacuidade
        // que os guardas de meta fecharam, aqui no coração da comparação.
        if (!Number.isFinite(desvio)) {
          fora.push(
            `${m.key}.${campo}: desvio não computável (cobra ${cobrado}, custo ${esperado[campo]})`,
          );
          continue;
        }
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
    // Sem folga mágica: `getMultiplier` devolve `defaultRate` para modelo que
    // não resolve, e defaultRate é finito — então o piso antigo, com um `-4`
    // que ninguém sabia explicar, não podia falhar enquanto o primeiro teste
    // passasse. Exato, ou não é piso.
    expect(comparados).toBe(FLEET_MODELS.length * 2);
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
      // Pelo mesmo caminho do preço base: uma linha em moeda estrangeira que
      // ganhe cache seria comparada como se o número em real fosse dólar.
      const esperado =
        m.currency && m.currency !== 'USD'
          ? converte(m, 'cache_read', 'cache_read_brl')
          : m.cache_read;
      const lido = getCacheMultiplier({ cacheType: 'read', model: f.model, endpoint: f.endpoint });
      if (esperado == null) {
        // Sem custo declarado não há o que comparar — mas o silêncio precisa
        // ser deliberado, não acidental: se a imagem cobra cache, a tabela deve
        // dizer quanto ele custa.
        if (lido != null) fora.push(`${m.key}: cobra cache ${lido} e a tabela não declara custo`);
        continue;
      }
      if (lido == null) {
        // A simetria estava invertida: cobrar sem custo declarado falhava, e
        // declarar custo sem cobrar passava calado. Ausência só é deliberada se
        // o fixture a declarar em NO_CACHE_RATE — inferi-la do retorno do
        // próprio código sob teste é deixar o código decidir se está certo.
        if (!semCache.has(f.model)) {
          fora.push(`${m.key}: tabela declara cache ${esperado} e a imagem não cobra cache nenhum`);
        }
        continue;
      }
      // A forma em moeda estrangeira do buraco que o teste base fecha nas
      // linhas de isFinite: sem o campo nativo, `converte` devolve NaN, que
      // passa pelos guardas de null acima, incrementa `comparados` e nunca
      // excede banda nenhuma — a linha comparava em silêncio. Chegado aqui o
      // retorno não é null, então custo ilegível é defeito, não ausência.
      // Um `.nan` de YAML no cache_read de linha em dólar cai no mesmo guarda.
      if (!Number.isFinite(esperado)) {
        fora.push(
          `${m.key}: custo de cache_read ilegível (moeda ${m.currency}) e a imagem cobra ${lido}`,
        );
        continue;
      }
      comparados += 1;
      const desvio = Math.abs(lido / esperado - 1);
      if (desvio > banda(m)) {
        const sinal = lido > esperado ? 'SOBRE' : 'SUB';
        fora.push(
          `${m.key}.cache_read: cobra ${lido} contra custo ${esperado} — ` +
            `${sinal}cobra ${(desvio * 100).toFixed(1)}%`,
        );
      }
      // E a ESCRITA, que ninguém olhava: no Claude ela custa 1,25x a entrada,
      // e num agente a primeira passada de contexto longo é toda escrita de
      // cache. Metade da conta do tráfego agêntico não era comparada. Convertida
      // pela mesma linha de câmbio do read — uma linha em moeda estrangeira
      // comparada em dólar cru seria o erro que a meta.fx existe para evitar.
      const esperadoW =
        m.currency && m.currency !== 'USD'
          ? converte(m, 'cache_write', 'cache_write_brl')
          : m.cache_write;
      const escrito = getCacheMultiplier({
        cacheType: 'write',
        model: f.model,
        endpoint: f.endpoint,
      });
      if (Number.isFinite(esperadoW)) {
        if (escrito == null) {
          if (!semCache.has(f.model))
            fora.push(`${m.key}: tabela declara cache_write e a imagem não cobra`);
        } else {
          const dw = Math.abs(escrito / esperadoW - 1);
          if (!Number.isFinite(dw) || dw > banda(m)) {
            fora.push(`${m.key}.cache_write: cobra ${escrito} contra custo ${esperadoW}`);
          }
        }
      } else if (escrito != null && esperadoW != null) {
        // NaN de conversão com a imagem cobrando: custo ilegível, não ausente —
        // o mesmo guarda do read, do lado de cá.
        fora.push(
          `${m.key}: custo de cache_write ilegível (moeda ${m.currency}) e a imagem cobra ${escrito}`,
        );
      }
    }
    expect(fora).toEqual([]);
    expect(comparados).toBe(FLEET_MODELS.length - NO_CACHE_RATE.length);
  });

  it('cobra o DEGRAU do provedor, não só a faixa base', () => {
    // O degrau é uma terceira camada sobre tokenConfig e tokenValues, e ler só
    // a faixa base sub-reporta o que um pedido de contexto longo custa. O
    // degrau do Grok foi implementado nesta mesma PR e ficou sem asserção:
    // apagar `premiumTokenValues` recriaria o defeito com a suíte verde.
    const fora = [];
    for (const m of custo.models.filter((x) => x.premium_tier && x.served !== false)) {
      const f = FLEET_MODELS.find((x) => x.model === m.key);
      if (!f) continue;
      const t = m.premium_tier;
      for (const campo of ['prompt', 'completion']) {
        const acima = getMultiplier({
          model: f.model,
          endpoint: f.endpoint,
          tokenType: campo,
          inputTokenCount: t.threshold + 1,
        });
        if (!Number.isFinite(acima) || Math.abs(acima / t[campo] - 1) > 0.0001) {
          fora.push(
            `${m.key}.${campo} acima de ${t.threshold}: cobra ${acima} contra custo ${t[campo]}`,
          );
        }
        const abaixo = getMultiplier({
          model: f.model,
          endpoint: f.endpoint,
          tokenType: campo,
          inputTokenCount: 1,
        });
        if (!Number.isFinite(abaixo) || Math.abs(abaixo / m[campo] - 1) > 0.0001) {
          fora.push(`${m.key}.${campo} abaixo do degrau: cobra ${abaixo} contra custo ${m[campo]}`);
        }
      }
    }
    // E a direção contrária, que faltava: degrau no código sem linha na tabela
    // passava calado. Provado por mutação na revisão — um `gpt-5` inventado em
    // `premiumTokenValues` não derrubava teste nenhum.
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      const base = getMultiplier({
        model: f.model,
        endpoint: f.endpoint,
        tokenType: 'prompt',
        inputTokenCount: 1,
      });
      const alto = getMultiplier({
        model: f.model,
        endpoint: f.endpoint,
        tokenType: 'prompt',
        inputTokenCount: 1000000,
      });
      if (base !== alto && !(m && m.premium_tier)) {
        fora.push(
          `${f.model}: a imagem tem degrau (${base} → ${alto}) e a tabela não declara premium_tier`,
        );
      }
    }
    expect(fora).toEqual([]);
  });

  it('mantém fixture e tabela dizendo o mesmo sobre o degrau', () => {
    // `premium_tier` no YAML e `PREMIUM_TIERS` no fixture são duas cópias à
    // mão da mesma verdade do provedor — limiar, tarifas acima e o que o cache
    // achatado subcobra. Cada uma já é conferida contra a imagem nos seus
    // testes; uma contra a outra não era, então editar uma só passava calado.
    const fora = [];
    const porModelo = new Map(PREMIUM_TIERS.map((t) => [t.model, t]));
    for (const t of PREMIUM_TIERS) {
      const m = porChave.get(t.model);
      if (!m || !m.premium_tier) {
        fora.push(`${t.model}: degrau no fixture sem premium_tier na tabela`);
        continue;
      }
      for (const campo of ['threshold', 'prompt', 'completion']) {
        if (m.premium_tier[campo] !== t[campo]) {
          fora.push(`${t.model}.${campo}: tabela ${m.premium_tier[campo]}, fixture ${t[campo]}`);
        }
      }
      if (
        t.cacheDoesNotTier &&
        m.premium_tier.cache_read !== t.cacheDoesNotTier.providerChargesAbove
      ) {
        fora.push(
          `${t.model}: acima do degrau a tabela declara cache_read ${m.premium_tier.cache_read} ` +
            `e o fixture ${t.cacheDoesNotTier.providerChargesAbove}`,
        );
      }
      if (
        t.cacheDoesNotTier?.providerChargesWriteAbove != null &&
        m.premium_tier.cache_write !== t.cacheDoesNotTier.providerChargesWriteAbove
      ) {
        fora.push(
          `${t.model}: acima do degrau a tabela declara cache_write ${m.premium_tier.cache_write} ` +
            `e o fixture ${t.cacheDoesNotTier.providerChargesWriteAbove}`,
        );
      }
    }
    // E a direção contrária, pelo mesmo motivo de sempre: degrau declarado na
    // tabela sem pino no fixture ficaria sem a asserção de cache achatado.
    for (const m of custo.models.filter((x) => x.premium_tier && x.served !== false)) {
      if (!porModelo.has(m.key)) {
        fora.push(`${m.key}: premium_tier na tabela sem pino no fixture`);
      }
    }
    expect(fora).toEqual([]);
  });

  it('confere a ponderação, em vez de acreditar na média', () => {
    // off_peak, peak e a fração medida estão no arquivo justamente para que a
    // média não se auto-ateste. Guardar os insumos e não conferi-los seria a
    // mesma "consistência interna chamada de custo" que este teste condena,
    // uma camada acima.
    const fora = [];
    for (const m of custo.models.filter((x) => x.off_peak || x.peak || x.off_peak_share)) {
      // Exigidos, não opcionais: apagar um insumo desligava a metade da
      // auditoria que ele alimenta, e o valor derivado seguia valendo.
      for (const campo of ['off_peak', 'peak', 'off_peak_share', 'share_measured_at']) {
        if (m[campo] == null) fora.push(`${m.key}: ponderação sem ${campo}`);
      }
      if (m.cache_read != null && !m.cache_read_inputs) {
        fora.push(`${m.key}: cache_read ponderado sem cache_read_inputs`);
      }
      if (m.off_peak == null || m.peak == null || m.off_peak_share == null) continue;
      if (m.share_measured_at && idade(m.share_measured_at) > custo.meta.share_staleness_days) {
        // A mistura envelhece sem o provedor mexer em nada: se o tráfego passar
        // de 93,3% para 80% fora de pico, a média declarada vira mentira com a
        // página de preço intacta.
        fora.push(`${m.key}: mistura medida há ${Math.floor(idade(m.share_measured_at))}d`);
      }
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
      for (const campo of ['prompt', 'completion', 'cache_read', 'cache_write']) {
        if (alvo[campo] == null) continue;
        if (m[campo] !== alvo[campo]) {
          fora.push(`${m.key}.${campo} = ${m[campo]}, mas ${alvo.key}.${campo} = ${alvo[campo]}`);
        }
      }
      const inst = (x) => (x ? Date.parse(x) : null);
      if (inst(m.expires_at) !== inst(alvo.expires_at)) {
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
    // Aviso com FOLGA, como o `leadDays` de DATED_RATES neste mesmo repositório
    // argumenta: vermelho no dia em que o preço muda relata um prejuízo já
    // correndo, porque ainda falta construir, taguear, publicar e convergir.
    for (const m of custo.models.filter((x) => x.expires_at && new Date(x.expires_at) > HOJE)) {
      if (
        new Date(m.expires_at) <= new Date(HOJE.getTime() + custo.meta.expiry_warn_days * 86400000)
      ) {
        console.warn(`[preço] ${m.key} vence em ${m.expires_at}: ${m.expiry_reason}`);
      }
    }
    expect(vencidos).toEqual([]);
  });
});
