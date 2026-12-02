/**
 * O preço que a frota cobra contra o custo que o provedor cobra.
 *
 * Porta da api/models/tx.provider-cost.spec.js do fork (labschat#54) para esta
 * base, onde a tabela vive em tx.ts: mesma âncora (pricing/provider-costs.yaml,
 * cada linha com fonte e data), mesmos guardas de vacuidade, mesma direção
 * DUPLA de comparação. Os métodos vêm de createTxMethods com os helpers de
 * teste — o mesmo arranjo de fleetPricing.spec.ts, que prova a resolução de
 * chave; este arquivo prova o NÚMERO resolvido contra o custo declarado.
 */
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { createTxMethods, toolCallValues } from './tx';
import { matchModelName, findMatchingPattern } from './test-helpers';
import {
  FLEET_MODELS,
  NO_CACHE_RATE,
  PREMIUM_TIERS,
  DATED_RATES,
} from './__fixtures__/fleetPricing.fixture';

// O sensor semanal (labschat-fx-quote-age.yml) é dono da IDADE da cotação; esta
// spec, que roda em todo PR, confere só forma e banda. O `require` traz a MESMA
// função que o cron roda, para o teste abaixo provar a divisão das duas.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { staleQuotes, readFx } = require('../../../../scripts/fx-quote-age.cjs') as {
  staleQuotes: (fx: Record<string, FxLinha>, now: number) => string[];
  readFx: (texto: string) => Record<string, FxLinha>;
};

// One instant for the file: the yaml side (`vigente`) and the image side read the
// same clock, so a run that straddles a dated step cannot compare across it.
const SUITE_AT = Date.now();
const { getMultiplier, getCacheMultiplier } = createTxMethods({} as typeof import('mongoose'), {
  matchModelName,
  findMatchingPattern,
  now: () => SUITE_AT,
});

const semCache = new Set(NO_CACHE_RATE.map((m) => m.model));

// Quatro níveis: methods → src → data-schemas → packages → raiz do repo.
const TABELA = path.join(__dirname, '..', '..', '..', '..', 'pricing', 'provider-costs.yaml');
// Uma linha do YAML, com os campos que esta spec lê. O índice livre cobre o
// resto sem virar `any`: o arquivo é da casa, mas cresce sem pedir licença.
type CustoModelo = {
  key: string;
  endpoint?: string;
  currency?: string;
  served?: boolean;
  checked_at?: string;
  source?: string;
  expires_at?: string;
  prompt?: number | null;
  completion?: number | null;
  prompt_brl?: number;
  completion_brl?: number;
  cache_read?: number | null;
  cache_write?: number;
  off_peak?: { prompt: number; completion: number };
  peak?: { prompt: number; completion: number };
  off_peak_share?: number;
  share_measured_at?: string;
  is_proxy_for?: string;
  premium_tier?: {
    threshold: number;
    prompt: number;
    completion: number;
    cache_read?: number;
    cache_write?: number;
  };
  dated_step?: {
    from: string;
    prompt: number;
    completion: number;
    cache_read: number;
    cache_write: number;
    /** Dia em que o último anel passou a rodar uma imagem com o degrau. */
    fleet_since?: string;
  };
  [campo: string]: unknown;
};
type FxLinha = {
  per_usd: number;
  checked_at: string;
  staleness_days: number;
  image_divisor?: number;
  margin_floor_pct?: number;
};
/**
 * Teto da banda de fallback, em %. Era 5; passou a 10 por decisão do dono em
 * 23/11/2026 (task #495, opção B): o divisor BRL da imagem fica em 5,5 porque
 * é o PREÇO que o cliente paga no Sabiá e nas ferramentas da Maritaca, não um
 * erro de câmbio a corrigir — repinar para a cotação (5,9) baixaria o preço
 * ~6,8% e a margem de ~8% para ~0,6%. O teto continua fixo e asserido: o yaml
 * não pode subir a própria tolerância sem mudar esta linha.
 */
const BANDA_TETO_PCT = 10;
/** O divisor que a imagem usa no BRL — ver BANDA_TETO_PCT para a decisão. */
const DIVISOR_BRL_DECIDIDO = 5.5;
const custo = yaml.load(fs.readFileSync(TABELA, 'utf8')) as {
  meta: {
    staleness_days: number;
    fallback_band_pct: number;
    share_staleness_days: number;
    expiry_warn_days: number;
    fx: Record<string, FxLinha>;
  };
  models: CustoModelo[];
  tool_calls?: {
    key: string;
    credits: number;
    currency?: string;
    native_brl?: number;
    checked_at?: string;
    [campo: string]: unknown;
  }[];
};
/** A linha como o provedor cobra agora: a base, ou o `dated_step` já em vigor. */
const vigente = (m: CustoModelo): CustoModelo => {
  const d = m.dated_step;
  // `!(x <= now)`, not `x > now`: an unparseable `from` is NaN and must stay
  // out of force, as it does in tx.ts. The pin test names it.
  if (!d || !(Date.parse(d.from) <= SUITE_AT)) return m;
  const { prompt, completion, cache_read, cache_write } = d;
  return { ...m, prompt, completion, cache_read, cache_write };
};
const porChave = new Map(custo.models.map((m) => [m.key, vigente(m)]));

const HOJE = new Date();
// Tudo em UTC: `new Date('2026-09-10')` é meia-noite UTC e `new Date()` carrega o
// fuso da máquina, então um conferente em UTC+9 preenchendo a data pela manhã
// produzia "checked_at no futuro" — vermelho fantasma, que ensina a ignorar.
const HOJE_UTC = Date.UTC(HOJE.getUTCFullYear(), HOJE.getUTCMonth(), HOJE.getUTCDate(), 23, 59, 59);
const dias = (d: string) => (new Date(d).getTime() - 0) / 86400000; // NaN se inválida
const idade = (d: string) => (HOJE_UTC - new Date(d).getTime()) / 86400000;

/**
 * Banda só onde há CAUSA declarada: custo nativo em outra moeda, cuja conversão
 * anda sozinha. Para o resto é exato.
 */
const banda = (m: CustoModelo) => {
  if (!m.currency || m.currency === 'USD') return 0.0001;
  // Fixa, com TETO — não derivada da deriva (circular: cobre a si mesma).
  return custo.meta.fallback_band_pct / 100;
};

const converte = (m: CustoModelo, campoUsd: string, campoNativo: string) => {
  if (!m.currency || m.currency === 'USD') return m[campoUsd] as number | null | undefined;
  // Moeda estrangeira EXIGE o campo nativo e PROÍBE o campo em dólar.
  if (m[campoUsd] != null) return NaN;
  const fx = custo.meta.fx?.[m.currency];
  return (m[campoNativo] as number) / (fx?.per_usd ?? NaN);
};

/** Forma do câmbio de cada moeda que precifica algo — sem a idade, que é do sensor. */
const problemasDeCambio = (modelos: CustoModelo[], fxs: Record<string, FxLinha>) => {
  const ruins: string[] = [];
  const moedas = new Set(
    modelos.filter((m) => m.currency && m.currency !== 'USD').map((m) => m.currency),
  );
  for (const moeda of moedas) {
    const fx = fxs[moeda];
    if (!fx) {
      ruins.push(`${moeda}: modelo em ${moeda} e nenhuma linha de câmbio`);
      continue;
    }
    if (!Number.isFinite(dias(fx.checked_at))) ruins.push(`${moeda}: checked_at inválido`);
    else if (idade(fx.checked_at) < 0) ruins.push(`${moeda}: checked_at no futuro`);
    if (!(fx.per_usd > 0)) ruins.push(`${moeda}: per_usd inválido (${fx.per_usd})`);
  }
  return ruins;
};

describe('o preço da frota contra o custo do provedor', () => {
  it('exige os escalares que governam a própria comparação', () => {
    expect(custo.meta.fallback_band_pct).toBeLessThanOrEqual(BANDA_TETO_PCT);
    for (const campo of ['staleness_days', 'fallback_band_pct', 'share_staleness_days']) {
      expect(Number.isFinite(custo.meta[campo])).toBe(true);
    }
    for (const fx of Object.values(custo.meta.fx || {})) {
      for (const campo of ['per_usd', 'staleness_days'] as const) {
        expect(Number.isFinite(fx[campo])).toBe(true);
      }
    }
  });

  it('não aceita chave repetida', () => {
    const vistas = new Set<string>();
    const repetidas: string[] = [];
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
    const naFrota = new Set(FLEET_MODELS.map((f) => f.model));
    const mentindo = custo.models
      .filter((m) => m.served !== false && !naFrota.has(m.key))
      .map((m) => `${m.key}: served, e fora de FLEET_MODELS`);
    expect(mentindo).toEqual([]);
  });

  it('não carrega no fixture o que a tabela diz não servido', () => {
    const naoServidos = new Set(custo.models.filter((m) => m.served === false).map((m) => m.key));
    const mentindo = FLEET_MODELS.filter((f) => naoServidos.has(f.model)).map(
      (f) => `${f.model}: em FLEET_MODELS, e served false na tabela`,
    );
    expect(mentindo).toEqual([]);
  });

  it('compara de verdade — um conjunto vazio não é aprovação', () => {
    // Pisos separados: o yaml tem linhas `served: false` que o fixture não carrega.
    expect(FLEET_MODELS.length).toBeGreaterThanOrEqual(31);
    expect(custo.models.length).toBeGreaterThanOrEqual(34);
  });

  it('não aceita data inválida, ausente ou no futuro', () => {
    const ruins: string[] = [];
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

  it('exige câmbio legível para toda moeda que precifica algo', () => {
    expect(problemasDeCambio(custo.models, custo.meta.fx)).toEqual([]);
  });

  // A idade saiu do gate de PR (task #495): uma cotação de 8 dias reprovava
  // toda PR do fork, inclusive as que não tocam preço. Quem cobra a idade é o
  // sensor semanal, com a mesma função que este teste importa.
  it('não reprova PR por cotação velha — quem pega é o sensor semanal', () => {
    const velha = { BRL: { ...custo.meta.fx.BRL, checked_at: '2000-01-03' } };
    expect(problemasDeCambio(custo.models, velha)).toEqual([]);
    expect(staleQuotes(velha, HOJE_UTC)).toEqual([
      expect.stringMatching(
        /^BRL: cotação de \d+d \(checked_at 2000-01-03, vence em 7d \+ 1d de folga do sensor\)$/,
      ),
    ]);
    // E o controle: a cotação do arquivo, hoje, o sensor deixa passar.
    expect(
      staleQuotes(custo.meta.fx, Date.parse(`${custo.meta.fx.BRL.checked_at}T12:00:00Z`)),
    ).toEqual([]);
  });

  // Decisão comercial do dono (23/11/2026, task #495, opção B), não câmbio: o
  // divisor É o preço do cliente em BRL. Mudá-lo é mudar preço — este pino
  // obriga a decisão a aparecer no diff, em vez de chegar por "repinar".
  it('mantém o divisor BRL da imagem no preço decidido (5,5)', () => {
    expect(custo.meta.fx.BRL.image_divisor).toBe(DIVISOR_BRL_DECIDIDO);
    expect(getMultiplier({ model: 'sabia-4', endpoint: 'Maritaca', tokenType: 'prompt' })).toBe(
      5 / DIVISOR_BRL_DECIDIDO,
    );
    expect(toolCallValues.maritaca).toEqual({ web_search_call: 3000, page_read: 12000 });
  });

  // O sensor não instala nada e lê meta.fx sem js-yaml (task #648). Este teste,
  // que tem js-yaml, prova que o leitor dele vê os MESMOS números, inclusive com
  // linhas vazias, comentários e CRLF que o recorte por regex de antes perdia.
  it('o leitor sem dependência do sensor lê meta.fx como o js-yaml', () => {
    const texto = fs.readFileSync(TABELA, 'utf8');
    const variantes = [
      texto,
      texto.replace(/^( {6}image_divisor:)/m, '\n    # nota\n$1'),
      texto.replace(/^( {6}margin_floor_pct:)/m, '\n# nota\n\n$1'),
      texto.replace(/\n/g, '\r\n'),
      texto.replace(/^( {6}checked_at: '[^']*')$/m, '$1 # fixing do BCE'),
    ];
    for (const variante of variantes) {
      const fxYaml = (yaml.load(variante) as typeof custo).meta.fx;
      const campos = ['per_usd', 'checked_at', 'staleness_days', 'image_divisor'] as const;
      const esperado = Object.fromEntries(
        Object.entries(fxYaml).map(([moeda, linha]) => [
          moeda,
          {
            ...Object.fromEntries(campos.filter((c) => c in linha).map((c) => [c, linha[c]])),
            ...(linha.margin_floor_pct !== undefined
              ? { margin_floor_pct: linha.margin_floor_pct }
              : {}),
          },
        ]),
      );
      expect(readFx(variante)).toEqual(esperado);
    }
  });

  it('o gate de PR ainda pega câmbio ilegível ou datado no futuro', () => {
    const ruim = { BRL: { ...custo.meta.fx.BRL, checked_at: 'ontem' } };
    expect(problemasDeCambio(custo.models, ruim)).toEqual(['BRL: checked_at inválido']);
    const futura = { BRL: { ...custo.meta.fx.BRL, checked_at: '2999-01-01' } };
    expect(problemasDeCambio(custo.models, futura)).toEqual(['BRL: checked_at no futuro']);
    expect(problemasDeCambio(custo.models, {})).toEqual([
      'BRL: modelo em BRL e nenhuma linha de câmbio',
    ]);
  });

  it('cobra o custo do provedor, nas DUAS direções, pelo caminho que a produção usa', () => {
    const fora: string[] = [];
    let comparados = 0;
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      if (!m) continue; // já falhou no primeiro teste
      // O MESMO modelo tem dois vendedores com preços diferentes.
      if (m.endpoint !== f.endpoint) {
        fora.push(`${f.model}: fixture diz endpoint ${f.endpoint}, tabela diz ${m.endpoint}`);
        continue;
      }
      const esperado = {
        prompt: converte(m, 'prompt', 'prompt_brl'),
        completion: converte(m, 'completion', 'completion_brl'),
      };
      for (const campo of ['prompt', 'completion'] as const) {
        if (!Number.isFinite(esperado[campo])) {
          fora.push(`${m.key}.${campo}: custo ausente ou ilegível na tabela`);
          continue;
        }
        const cobrado = getMultiplier({ model: f.model, endpoint: f.endpoint, tokenType: campo });
        if (!Number.isFinite(cobrado)) {
          fora.push(`${m.key}.${campo}: getMultiplier devolveu ${cobrado}`);
          continue;
        }
        comparados += 1;
        const desvio = Math.abs(cobrado / esperado[campo] - 1);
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
    expect(comparados).toBe(FLEET_MODELS.length * 2);
  });

  it('cobra o custo do provedor também no CACHE', () => {
    const fora: string[] = [];
    let comparados = 0;
    for (const f of FLEET_MODELS) {
      const m = porChave.get(f.model);
      if (!m) continue;
      const esperado =
        m.currency && m.currency !== 'USD'
          ? converte(m, 'cache_read', 'cache_read_brl')
          : m.cache_read;
      const lido = getCacheMultiplier({ cacheType: 'read', model: f.model, endpoint: f.endpoint });
      if (esperado == null) {
        if (lido != null) fora.push(`${m.key}: cobra cache ${lido} e a tabela não declara custo`);
        continue;
      }
      if (lido == null) {
        if (!semCache.has(f.model)) {
          fora.push(`${m.key}: tabela declara cache ${esperado} e a imagem não cobra cache nenhum`);
        }
        continue;
      }
      // Custo ilegível com a imagem cobrando é defeito, não ausência — o NaN
      // passa pelos guardas de null e nunca excede banda nenhuma.
      if (!Number.isFinite(esperado)) {
        fora.push(`${m.key}: custo de cache_read ilegível e a imagem cobra ${lido}`);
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
      // E a ESCRITA, convertida pela mesma linha de câmbio do read.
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
        fora.push(`${m.key}: custo de cache_write ilegível e a imagem cobra ${escrito}`);
      }
    }
    expect(fora).toEqual([]);
    expect(comparados).toBe(FLEET_MODELS.length - NO_CACHE_RATE.length);
  });

  it('cobra o DEGRAU do provedor, não só a faixa base', () => {
    const fora: string[] = [];
    for (const m of custo.models.filter((x) => x.premium_tier && x.served !== false)) {
      const f = FLEET_MODELS.find((x) => x.model === m.key);
      if (!f) continue;
      const t = m.premium_tier;
      for (const campo of ['prompt', 'completion'] as const) {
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
    // E a direção contrária: degrau na imagem sem linha na tabela.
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
    const fora: string[] = [];
    const porModelo = new Map(PREMIUM_TIERS.map((t) => [t.model, t]));
    for (const t of PREMIUM_TIERS) {
      const m = porChave.get(t.model);
      if (!m || !m.premium_tier) {
        fora.push(`${t.model}: degrau no fixture sem premium_tier na tabela`);
        continue;
      }
      for (const campo of ['threshold', 'prompt', 'completion'] as const) {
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
    }
    for (const m of custo.models.filter((x) => x.premium_tier && x.served !== false)) {
      if (!porModelo.has(m.key)) {
        fora.push(`${m.key}: premium_tier na tabela sem pino no fixture`);
      }
    }
    expect(fora).toEqual([]);
  });

  it('confere a ponderação, em vez de acreditar na média', () => {
    const fora: string[] = [];
    for (const m of custo.models.filter((x) => x.off_peak || x.peak || x.off_peak_share)) {
      for (const campo of ['off_peak', 'peak', 'off_peak_share', 'share_measured_at']) {
        if (m[campo] == null) fora.push(`${m.key}: ponderação sem ${campo}`);
      }
      if (m.cache_read != null && !m.cache_read_inputs) {
        fora.push(`${m.key}: cache_read ponderado sem cache_read_inputs`);
      }
      if (m.off_peak == null || m.peak == null || m.off_peak_share == null) continue;
      if (m.share_measured_at && idade(m.share_measured_at) > custo.meta.share_staleness_days) {
        fora.push(`${m.key}: mistura medida há ${Math.floor(idade(m.share_measured_at))}d`);
      }
      const w = m.off_peak_share;
      if (!Number.isFinite(w) || w <= 0 || w > 1) {
        fora.push(`${m.key}: off_peak_share inválida (${w})`);
        continue;
      }
      for (const campo of ['prompt', 'completion'] as const) {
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
    const fora: string[] = [];
    for (const m of custo.models.filter((x) => x.is_proxy_for).map(vigente)) {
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
      const inst = (x: string | undefined) => (x ? Date.parse(x) : null);
      if (inst(m.expires_at) !== inst(alvo.expires_at)) {
        fora.push(
          `${m.key}: vencimento ${m.expires_at || 'nenhum'} contra ${alvo.expires_at || 'nenhum'} do alvo`,
        );
      }
    }
    expect(fora).toEqual([]);
  });

  it('mantém o degrau datado igual no fixture e na tabela', () => {
    const fora: string[] = [];
    for (const d of DATED_RATES) {
      const passo = custo.models.find((m) => m.key === d.model)?.dated_step;
      if (!passo) {
        fora.push(`${d.model}: degrau no fixture sem dated_step na tabela`);
        continue;
      }
      if (Date.parse(passo.from) !== Date.parse(d.changesOn)) {
        fora.push(`${d.model}: tabela vira em ${passo.from}, fixture em ${d.changesOn}`);
      }
      const pares = [
        ['prompt', passo.prompt, d.then.prompt],
        ['completion', passo.completion, d.then.completion],
        ['cache_read', passo.cache_read, d.alsoCache.read],
        ['cache_write', passo.cache_write, d.alsoCache.write],
      ] as const;
      for (const [campo, tabela, fixture] of pares) {
        if (tabela !== fixture)
          fora.push(`${d.model}.${campo}: tabela ${tabela}, fixture ${fixture}`);
      }
    }
    const fixados = new Set(DATED_RATES.map((d) => d.model));
    for (const m of custo.models.filter((x) => x.dated_step && !fixados.has(x.key))) {
      fora.push(`${m.key}: dated_step na tabela sem pino em DATED_RATES`);
    }
    expect(fora).toEqual([]);
  });

  // Só forma e passado: o prazo da promoção é do pricing-watch, que não trava
  // release. Exigir aqui `fleet_since < from` deixaria vermelho para sempre a
  // verdade de uma promoção atrasada, e exigir a presença travaria a release
  // que a promoção espera.
  it('registra a promoção do degrau com data legível e já passada', () => {
    const fora = custo.models
      .filter((m) => m.dated_step?.fleet_since !== undefined)
      .filter((m) => !(Date.parse(m.dated_step!.fleet_since!) <= HOJE_UTC))
      .map(
        (m) => `${m.key}: dated_step.fleet_since ${m.dated_step!.fleet_since} ilegível ou futuro`,
      );
    expect(fora).toEqual([]);
  });

  it('não cobra por modelo cujo preço o provedor JÁ mudou', () => {
    const ilegiveis = custo.models
      .filter((m) => m.expires_at && !Number.isFinite(new Date(m.expires_at).getTime()))
      .map((m) => `${m.key}: expires_at ilegível (${m.expires_at})`);
    expect(ilegiveis).toEqual([]);
    const vencidos = custo.models
      .filter((m) => m.expires_at && new Date(m.expires_at).getTime() <= HOJE.getTime())
      .map((m) => `${m.key} venceu em ${m.expires_at}: ${m.expiry_reason}`);
    expect(vencidos).toEqual([]);
  });

  it('cobra o custo das ferramentas hospedadas, nas DUAS direções', () => {
    expect(custo.tool_calls?.length).toBeGreaterThan(0);
    const porChaveTool = new Map((custo.tool_calls ?? []).map((t) => [t.key, t]));

    // Tabela da imagem → yaml: toda unidade que o código debita tem linha.
    const faltando: string[] = [];
    for (const [provider, units] of Object.entries(toolCallValues)) {
      for (const [unit, credits] of Object.entries(units)) {
        const key = `${provider}.${unit}`;
        const row = porChaveTool.get(key);
        if (!row) {
          faltando.push(`${key} cobrada pela tabela sem linha no yaml`);
          continue;
        }
        if (row.credits !== credits) {
          faltando.push(`${key}: tabela ${credits} contra yaml ${row.credits}`);
        }
      }
    }
    expect(faltando).toEqual([]);

    // yaml → tabela: nenhuma linha órfã, e BRL reconcilia pelo divisor FIXO da
    // imagem (mesma regra dos tokens: o divisor é de código, não a cotação).
    const divisor = custo.meta.fx.BRL.image_divisor ?? 5.0;
    const orfas: string[] = [];
    for (const row of custo.tool_calls ?? []) {
      const [provider, unit] = row.key.split('.');
      if (toolCallValues[provider]?.[unit] === undefined) {
        orfas.push(`${row.key} declarada no yaml mas ausente da tabela da imagem`);
        continue;
      }
      if (row.currency === 'BRL') {
        if (row.native_brl == null) {
          orfas.push(`${row.key}: BRL sem native_brl`);
          continue;
        }
        if (Math.abs(row.native_brl / divisor - row.credits / 1e6) > 1e-9) {
          orfas.push(
            `${row.key}: native_brl ${row.native_brl} não reconcilia com ${row.credits} créditos`,
          );
        }
      }
    }
    expect(orfas).toEqual([]);
  });
});
