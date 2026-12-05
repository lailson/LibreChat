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
const { staleQuotes, readFx, marginAlerts } = require('../../../../scripts/fx-quote-age.cjs') as {
  staleQuotes: (fx: Record<string, FxLinha>, now: number) => string[];
  readFx: (texto: string) => Record<string, FxLinha>;
  marginAlerts: (fx: Record<string, FxLinha>) => { vermelhos: string[]; amarelos: string[] };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { casosAdversarios, fronteiras } = require('../../../../scripts/fx-quote-age.casos.cjs') as {
  casosAdversarios: (base: string) => {
    casos: { nome: string; texto: string; tipo: 'negativa' | 'baixa'; yaml: 'le' | 'recusa' }[];
  };
  fronteiras: (base: string) => {
    nome: string;
    texto: string;
    margem: 'alarma' | 'fecha';
    margemBaixa: 'alarma' | 'fecha';
  }[];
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

const CAMPOS_FX = [
  'per_usd',
  'checked_at',
  'staleness_days',
  'image_divisor',
  'margin_floor_pct',
] as const;
/** Os campos vigiados de meta.fx como o js-yaml instalado os lê. */
function vigiadosJsYaml(texto: string): Record<string, Record<string, unknown>> {
  const fx = (yaml.load(texto) as typeof custo).meta.fx;
  return Object.fromEntries(
    Object.entries(fx).map(([moeda, linha]) => [
      moeda,
      Object.fromEntries(
        CAMPOS_FX.filter((c) => c in linha).map((c) => [c, linha[c as keyof FxLinha]]),
      ),
    ]),
  );
}

/**
 * O veredito do sensor sobre cada issue: 'alarma' (abre ou comenta) ou 'fecha'
 * (fecha a aberta). É o que o run() faz com as listas de achados.
 */
const FIXTURE_FX = path.join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'scripts',
  'fx-quote-age.fixture.yaml',
);
/**
 * Casas da referência: as do domínio do sensor (decimal simples de até 8 casas,
 * no máximo 100000). Nesse domínio toFixed(8) devolve o decimal do yaml sem
 * perder casa; fora dele a referência LANÇA em vez de arredondar (com 12 casas
 * fixas um piso de 2.8e-14 virava zero; Astra, r8 da #387).
 */
const CASAS_REF = 8;
const ESCALA = BigInt(10) ** BigInt(CASAS_REF);
const CEM = BigInt(100);
/** Valor em 10^-8, sem passar pela aritmética do sensor; lança se perder casa. */
function escalado(n: number) {
  const texto = n.toFixed(CASAS_REF);
  if (Number(texto) !== n) throw new Error(`referência: ${n} não cabe em ${CASAS_REF} casas`);
  return BigInt(texto.replace('.', ''));
}
/**
 * Veredito de REFERÊNCIA, calculado à parte a partir dos valores do js-yaml:
 * idade em dias de calendário e margem em inteiros de 10^-8, sem chamar
 * marginAlerts nem staleQuotes. Comparar o sensor com ele mesmo não pegava erro
 * de decisão (Astra, r7 da #387: margem arredondada a 0,5% fechava fx-margin-low).
 */
function referencia(fx: Record<string, Record<string, unknown>>, now: number) {
  const hoje = Math.floor(now / 86400000);
  let idade = false;
  let margem = false;
  let margemBaixa = false;
  for (const linha of Object.values(fx)) {
    const em = Date.parse(`${String(linha.checked_at)}T00:00:00Z`) / 86400000;
    const dias = hoje - em;
    if (!(dias >= 0 && dias < Number(linha.staleness_days) + 1)) idade = true;
    if (!('image_divisor' in linha)) continue;
    const c = escalado(linha.per_usd as number);
    const d = escalado(linha.image_divisor as number);
    const p = escalado((linha.margin_floor_pct as number | undefined) ?? 0.5);
    if (c <= d) margem = true;
    else if (CEM * ESCALA * (c - d) < p * d) margemBaixa = true;
  }
  const acao = (alarma: boolean) => (alarma ? 'alarma' : 'fecha');
  return { idade: acao(idade), margem: acao(margem), margemBaixa: acao(margemBaixa) };
}

function veredito(fx: Record<string, FxLinha>, now: number) {
  const acao = (achados: string[]) => (achados.length > 0 ? 'alarma' : 'fecha');
  const { vermelhos, amarelos } = marginAlerts(fx);
  return {
    idade: acao(staleQuotes(fx, now)),
    margem: acao(vermelhos),
    margemBaixa: acao(amarelos),
  };
}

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

  // O sensor não instala nada: lê o yaml com a cópia do js-yaml em
  // scripts/vendor/js-yaml (task #648, rodada 7 da #387). Este teste, que tem o
  // js-yaml instalado pelo npm, prova que a cópia é o MESMO pacote (bytes e versão
  // do lockfile) e que o sensor lê meta.fx com os mesmos valores.
  it('o js-yaml vendorizado do sensor é byte a byte o instalado, na mesma versão', () => {
    const raiz = path.join(__dirname, '..', '..', '..', '..');
    const instalado = path.dirname(require.resolve('js-yaml/package.json'));
    const versao = (
      JSON.parse(fs.readFileSync(path.join(instalado, 'package.json'), 'utf8')) as {
        version: string;
      }
    ).version;
    expect(versao).toBe('4.3.2');
    for (const arquivo of [['dist', 'js-yaml.js'], ['LICENSE']]) {
      const copia = fs.readFileSync(
        path.join(raiz, 'scripts', 'vendor', 'js-yaml', arquivo[arquivo.length - 1]),
      );
      expect(copia.equals(fs.readFileSync(path.join(instalado, ...arquivo)))).toBe(true);
    }
  });

  // Do arquivo de preços VIVO só se exige que o sensor o leia com os valores do
  // js-yaml; nada sobre a cotação de hoje estar saudável, que deixaria vermelho
  // todo PR no dia em que o câmbio cair (Fable, r7 da #387). As variantes e os
  // vereditos usam o fixture fixo.
  it('o sensor lê meta.fx com os valores do js-yaml', () => {
    const real = fs.readFileSync(TABELA, 'utf8');
    expect(readFx(real)).toEqual(vigiadosJsYaml(real));
    const texto = fs.readFileSync(FIXTURE_FX, 'utf8');
    const variantes = [
      texto,
      texto.replace(/^( {6}image_divisor:)/m, '\n    # nota\n$1'),
      texto.replace(/^( {6}margin_floor_pct:)/m, '\n# nota\n\n$1'),
      texto.replace(/\n/g, '\r\n'),
      texto.replace(/^( {6}checked_at: '[^']*')$/m, '$1 # fixing do BCE'),
    ];
    // Cada variante tem de mudar o texto: um replace que deixou de casar com o
    // fixture viraria cópia do original e o teste ficaria verde sem testar nada.
    for (const variante of variantes.slice(1)) expect(variante).not.toBe(texto);
    for (const variante of variantes) {
      expect(readFx(variante)).toEqual(vigiadosJsYaml(variante));
    }
  });

  // As formas de YAML com que Astra, Fable e GLM fizeram o leitor ler outro
  // câmbio (rodadas 5 a 7 da #387). Cada caso chega ao ponto que anuncia: o
  // js-yaml instalado lê o documento (ou o recusa, nos declarados inválidos), e
  // o sensor lê o MESMO valor ou recusa. O run() de cada caso está na prova.
  it('reproduções de Astra, Fable e GLM: o sensor lê o valor do js-yaml ou recusa', () => {
    const { casos } = casosAdversarios(fs.readFileSync(FIXTURE_FX, 'utf8'));
    expect(casos.length).toBeGreaterThanOrEqual(25);
    const lidos: string[] = [];
    for (const caso of casos) {
      let jsYamlLe = true;
      try {
        yaml.load(caso.texto);
      } catch {
        jsYamlLe = false;
      }
      expect({ caso: caso.nome, yaml: jsYamlLe ? 'le' : 'recusa' }).toEqual({
        caso: caso.nome,
        yaml: caso.yaml,
      });
      let lido: Record<string, FxLinha>;
      try {
        lido = readFx(caso.texto);
      } catch (erro) {
        expect((erro as Error).message).toMatch(/^meta\.fx/);
        continue;
      }
      lidos.push(caso.nome);
      expect({ caso: caso.nome, fx: lido }).toEqual({
        caso: caso.nome,
        fx: vigiadosJsYaml(caso.texto),
      });
    }
    // Controle: há casos que o sensor lê, e não só recusas.
    expect(lidos.length).toBeGreaterThanOrEqual(8);
  });

  // GLM 5.4 (r6) e Astra (r7): o que importa é o que o sensor faz com cada
  // issue, e a régua não pode ser o próprio sensor. Para o fixture, cada caso e
  // cada fronteira exata da margem, o veredito do sensor (idade, margem, margem
  // baixa) é o da REFERÊNCIA independente sobre os valores do js-yaml, ou o
  // sensor recusa. Nenhum caso lido fecha a issue que exige aberta, e cada
  // fronteira dá o veredito calculado à mão.
  it('o veredito do sensor sobre cada issue é o da referência independente, ou recusa', () => {
    const fixo = fs.readFileSync(FIXTURE_FX, 'utf8');
    const agora = Date.parse('2026-12-01T12:00:00Z');
    const exige = { negativa: 'margem', baixa: 'margemBaixa' } as const;
    const lidos: string[] = [];
    for (const { nome, texto, tipo } of [
      { nome: 'fixture', texto: fixo, tipo: undefined },
      ...casosAdversarios(fixo).casos,
    ]) {
      let doSensor: ReturnType<typeof veredito>;
      try {
        doSensor = veredito(readFx(texto), agora);
      } catch (erro) {
        // Só a recusa do sensor conta como recusa; um TypeError não.
        expect((erro as Error).message).toMatch(/^meta\.fx/);
        continue;
      }
      lidos.push(nome);
      expect({ nome, veredito: doSensor }).toEqual({
        nome,
        veredito: referencia(vigiadosJsYaml(texto), agora),
      });
      if (tipo) expect({ nome, acao: doSensor[exige[tipo]] }).toEqual({ nome, acao: 'alarma' });
    }
    expect(lidos).toContain('fixture');
    expect(lidos.length).toBeGreaterThanOrEqual(8);
    for (const f of fronteiras(fixo)) {
      const esperado = { idade: 'fecha', margem: f.margem, margemBaixa: f.margemBaixa };
      expect({ nome: f.nome, ref: referencia(vigiadosJsYaml(f.texto), agora) }).toEqual({
        nome: f.nome,
        ref: esperado,
      });
      expect({ nome: f.nome, sensor: veredito(readFx(f.texto), agora) }).toEqual({
        nome: f.nome,
        sensor: esperado,
      });
    }
  });

  // Astra e Fable (r8): fora do domínio o double não é o decimal do yaml. O
  // sensor recusa, e a referência também se recusa a decidir em vez de perder
  // o piso.
  it('fora do domínio o sensor recusa e a referência não arredonda', () => {
    const fixo = fs.readFileSync(FIXTURE_FX, 'utf8');
    const trocar = (texto: string, campo: string, v: string) =>
      texto.replace(new RegExp(`^( {6}${campo}:)[^\\n]*`, 'm'), `$1 ${v}`);
    const astra = trocar(
      trocar(trocar(fixo, 'per_usd', '1000000000000000256'), 'image_divisor', '1e18'),
      'margin_floor_pct',
      '2.8e-14',
    );
    const fable = trocar(fixo, 'per_usd', '5.52749999999999999');
    for (const texto of [astra, fable]) {
      expect(texto).not.toBe(fixo);
      expect(() => readFx(texto)).toThrow(/^meta\.fx\.BRL: per_usd/);
    }
    expect(() => escalado(2.8e-14)).toThrow(/não cabe/);
    expect(escalado(1e-8)).toBe(BigInt(1));
    expect(escalado(5.52749999)).toBe(BigInt(552749999));
    expect(escalado(100000)).toBe(BigInt(10000000000000));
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
