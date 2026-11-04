import { configSchema } from './config';

it('keeps new share offers disabled unless explicitly enabled', () => {
  expect(configSchema.parse({ version: '1.3.1' }).shareOffers.enabled).toBe(false);
  expect(
    configSchema.parse({ version: '1.3.1', shareOffers: { enabled: true } }).shareOffers.enabled,
  ).toBe(true);
});
