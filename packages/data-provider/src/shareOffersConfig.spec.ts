import { configSchema } from './config';

it('keeps new share offers disabled unless explicitly enabled', () => {
  expect(configSchema.parse({ version: '1.3.1' }).shareOffers.enabled).toBe(false);
  expect(
    configSchema.parse({ version: '1.3.1', shareOffers: { enabled: true } }).shareOffers.enabled,
  ).toBe(true);
});

it('bounds the share offer recovery interval', () => {
  const parse = (recoveryIntervalMinutes: number) =>
    configSchema.safeParse({ version: '1.3.1', shareOffers: { recoveryIntervalMinutes } }).success;
  expect(parse(15)).toBe(true);
  expect(parse(0)).toBe(false);
  expect(parse(1.5)).toBe(false);
  expect(parse(1441)).toBe(false);
});
