import { resolveWeeklyLimit } from './weekly';

describe('weekly limit policy', () => {
  test('takes each bar maximum without privileging roles or reducing the base', () => {
    expect(
      resolveWeeklyLimit(
        {
          general: 100,
          premium: 50,
          groups: {
            engineering: { general: 200, premium: 20 },
            research: { general: 80, premium: 300 },
          },
        },
        ['engineering', 'research', 'missing'],
      ),
    ).toEqual({ general: 200, premium: 300 });
  });
});
