/**
 * O preço da imagem contra o custo do provedor.
 *
 * O teste que faltava. Sete tarifas saíram do custo sem ninguém notar até uma
 * auditoria manual em 09/09, e a "correção" que veio depois trocou o preço
 * certo da `z-ai/glm-5.2` por um número que não corresponde a modelo nenhum —
 * medido em 10/09 contra o catálogo do OpenRouter. Nenhum teste podia pegar
 * isso porque não havia contra o que comparar: `tx.js` era conferido contra
 * `tx.js`.
 *
 * `pricing/provider-costs.yaml` é esse "contra o quê". Cada linha carrega a URL
 * da página do provedor e a data da consulta, então o arquivo é auditável por
 * fora — sem isso, este teste provaria consistência interna e chamaria de custo.
 */
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { tokenValues } = require('./tx');

const TABELA = path.join(__dirname, '..', '..', 'pricing', 'provider-costs.yaml');
const custo = yaml.load(fs.readFileSync(TABELA, 'utf8'));

const HOJE = new Date();
const diasDesde = (d) => Math.floor((HOJE - new Date(d)) / 86400000);

/**
 * Estrito quando a tabela da imagem é o caminho VIVO; banda quando é fallback.
 * O regime é POR ENDPOINT, não global: o F5 entrega cartão endpoint a endpoint,
 * e um nome só entra em `endpoints_with_cards` quando o cartão dele existe.
 */
const ehFallback = (m) =>
  m.regime === 'custom' && (custo.meta.endpoints_with_cards || []).includes(m.endpoint);

describe('a tabela de preço da imagem contra o custo do provedor', () => {
  it('não aceita linha vencida — datada é o que substitui estar sempre atual', () => {
    const velhas = custo.models
      .filter((m) => diasDesde(m.checked_at) > custo.meta.staleness_days)
      .map((m) => `${m.key} (${diasDesde(m.checked_at)}d)`);
    expect(velhas).toEqual([]);
  });

  it('não aceita câmbio vencido — ele anda mais rápido que as tarifas que vigia', () => {
    for (const [moeda, fx] of Object.entries(custo.meta.fx)) {
      expect(`${moeda}:${diasDesde(fx.checked_at)}`).toBe(`${moeda}:${Math.min(diasDesde(fx.checked_at), fx.staleness_days)}`);
    }
  });

  it('não aceita linha sem fonte e sem data — senão prova consistência, não custo', () => {
    const semLastro = custo.models.filter((m) => !m.source || !m.checked_at).map((m) => m.key);
    expect(semLastro).toEqual([]);
  });

  it('cobra o custo do provedor, nas DUAS direções', () => {
    const fora = [];
    for (const m of custo.models.filter((x) => x.served !== false)) {
      const naImagem = tokenValues[m.key];
      if (!naImagem) {
        fora.push(`${m.key}: servido e SEM chave na tabela — cai em findMatchingPattern`);
        continue;
      }
      // Moeda nativa do provedor convertida pela linha de câmbio, não por número solto.
      const fx = m.currency && m.currency !== 'USD' ? custo.meta.fx[m.currency].per_usd : 1;
      const esperado = {
        prompt: m.prompt != null ? m.prompt : m.prompt_brl / fx,
        completion: m.completion != null ? m.completion : m.completion_brl / fx,
      };
      const banda = ehFallback(m) ? custo.meta.fallback_band_pct / 100 : 0.0001;
      for (const campo of ['prompt', 'completion']) {
        const desvio = Math.abs(naImagem[campo] / esperado[campo] - 1);
        if (desvio > banda) {
          const sinal = naImagem[campo] > esperado[campo] ? 'SOBRE' : 'SUB';
          fora.push(
            `${m.key}.${campo}: imagem ${naImagem[campo]} contra custo ${esperado[campo].toFixed(6)} ` +
              `— ${sinal}cobra ${(desvio * 100).toFixed(1)}% (banda ${(banda * 100).toFixed(1)}%)`,
          );
        }
      }
    }
    expect(fora).toEqual([]);
  });

  it('não cobra por modelo cujo preço o provedor JÁ mudou', () => {
    // Vencimento futuro é aviso; vencimento passado é tarifa errada rodando.
    const vencidos = custo.models
      .filter((m) => m.expires_at && new Date(m.expires_at) <= HOJE)
      .map((m) => `${m.key} venceu em ${m.expires_at}: ${m.expiry_reason}`);
    const proximos = custo.models
      .filter((m) => m.expires_at && new Date(m.expires_at) > HOJE)
      .filter((m) => new Date(m.expires_at) <= new Date(HOJE.getTime() + 21 * 86400000));
    for (const m of proximos) {
      // eslint-disable-next-line no-console
      console.warn(`[preço] ${m.key} vence em ${m.expires_at}: ${m.expiry_reason}`);
    }
    expect(vencidos).toEqual([]);
  });
});
