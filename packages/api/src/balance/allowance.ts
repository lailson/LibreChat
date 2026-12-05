import { EModelEndpoint, normalizeEndpointName } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';

type PriceKey = (model: string, endpoint?: string) => string | undefined;

function isRate(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Whether billing has its own rate for the pair, rather than the default multiplier. */
function hasExplicitPrice(
  appConfig: AppConfig,
  endpoint: string,
  model: string,
  priceKey: PriceKey,
): boolean {
  const name = normalizeEndpointName(endpoint);
  const custom = appConfig.endpoints?.[EModelEndpoint.custom]?.find(
    (config) => normalizeEndpointName(config.name) === name,
  );
  const rates = custom?.tokenConfig?.[model];
  if (rates && isRate(rates.prompt) && isRate(rates.completion)) {
    return true;
  }
  return priceKey(model, endpoint) != null;
}

/**
 * Fails the load when an enabled monthly allowance lists a model billing has no rate for:
 * its admission estimate would otherwise fall to the default multiplier. Called on the base
 * config, so startup aborts and a reload keeps the last good config.
 */
export function assertAllowancePricing(appConfig: AppConfig, priceKey: PriceKey): void {
  const allowance = appConfig.balance?.allowance;
  if (!allowance?.enabled) {
    return;
  }
  const unpriced = (allowance.models ?? []).filter(
    ({ endpoint, model }) =>
      !endpoint || !model || !hasExplicitPrice(appConfig, endpoint, model, priceKey),
  );
  if (unpriced.length === 0) {
    return;
  }
  const pairs = unpriced.map(({ endpoint, model }) => `${endpoint}/${model}`).join(', ');
  throw new Error(
    `balance.allowance lists models without an explicit price (rate table or endpoint ` +
      `tokenConfig): ${pairs}. Price them or remove them from balance.allowance.models.`,
  );
}
