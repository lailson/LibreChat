import { partOfDay, selectGreeting } from '../greetings';

describe('partOfDay', () => {
  it('maps hours to the correct part of day', () => {
    expect(partOfDay(2)).toBe('night');
    expect(partOfDay(8)).toBe('morning');
    expect(partOfDay(14)).toBe('afternoon');
    expect(partOfDay(19)).toBe('evening');
  });

  it('uses inclusive boundaries at 5, 12 and 17', () => {
    expect(partOfDay(4)).toBe('night');
    expect(partOfDay(5)).toBe('morning');
    expect(partOfDay(11)).toBe('morning');
    expect(partOfDay(12)).toBe('afternoon');
    expect(partOfDay(16)).toBe('afternoon');
    expect(partOfDay(17)).toBe('evening');
  });
});

describe('selectGreeting', () => {
  const day = new Date(2026, 0, 1, 12);

  afterEach(() => jest.restoreAllMocks());

  it('picks from the pool at random', () => {
    const spy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const result = selectGreeting({ firstName: 'Fab', app: 'Labs', now: day });
    expect(result.key).toMatch(/^com_ui_greeting_/);
    expect(spy).toHaveBeenCalled();
  });

  it('resolves the first pool entry to the time-of-day greeting', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const morning = selectGreeting({
      firstName: 'Fab',
      app: 'Labs',
      now: new Date(2026, 0, 1, 8),
    });
    const evening = selectGreeting({
      firstName: 'Fab',
      app: 'Labs',
      now: new Date(2026, 0, 1, 19),
    });
    expect(morning.key).toBe('com_ui_greeting_morning');
    expect(evening.key).toBe('com_ui_greeting_evening');
  });

  it('falls back to a neutral greeting with neither name nor app', () => {
    const neutral = new Set(['com_ui_greeting_what_build', 'com_ui_greeting_curious']);
    for (let r = 0; r < 10; r++) {
      jest.spyOn(Math, 'random').mockReturnValue(r / 10);
      const result = selectGreeting({ now: day });
      expect(neutral.has(result.key)).toBe(true);
      expect(result.values).toEqual({ name: undefined, app: undefined });
    }
  });

  it('never selects a name greeting when no name is present', () => {
    const allowed = new Set([
      'com_ui_greeting_how_help',
      'com_ui_greeting_ask_anything',
      'com_ui_greeting_explore',
      'com_ui_greeting_here_for_you',
      'com_ui_greeting_what_build',
      'com_ui_greeting_curious',
    ]);
    for (let r = 0; r < 10; r++) {
      jest.spyOn(Math, 'random').mockReturnValue(r / 10);
      const result = selectGreeting({ app: 'Labs', now: day });
      expect(allowed.has(result.key)).toBe(true);
      expect(result.values.name).toBeUndefined();
    }
  });

  it('passes first name and app through for interpolation', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const result = selectGreeting({ firstName: 'Fab', app: 'Labs', now: day });
    expect(result.values).toEqual({ name: 'Fab', app: 'Labs' });
  });
});
