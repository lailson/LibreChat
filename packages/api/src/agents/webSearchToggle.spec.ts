import { inheritsWebSearch, wantsWebSearch } from './webSearchToggle';

describe('wantsWebSearch', () => {
  test.each([
    ['toggle on, spec silent', { web_search: true }, {}, true],
    ['toggle off, spec silent', { web_search: false }, {}, false],
    ['no toggle, spec on', undefined, { webSearch: true }, true],
    ['toggle on, spec refuses', { web_search: true }, { webSearch: false }, false],
    ['toggle on, no spec', { web_search: true }, null, true],
    ['nothing asks', undefined, null, false],
  ])('%s', (_label, ephemeralAgent, modelSpec, expected) => {
    expect(wantsWebSearch(ephemeralAgent, modelSpec)).toBe(expected);
  });
});

describe('inheritsWebSearch', () => {
  test.each([
    ['primary has it, spec silent', ['web_search'], undefined, {}, true],
    [
      'primary has it, spec refuses',
      ['web_search'],
      { web_search: true },
      { webSearch: false },
      false,
    ],
    ['primary lacks it, spec on', [], undefined, { webSearch: true }, true],
    ['primary lacks it, toggle on', [], { web_search: true }, null, true],
    ['nothing asks', ['execute_code'], undefined, null, false],
  ])('%s', (_label, primaryTools, chatToggles, modelSpec, expected) => {
    expect(inheritsWebSearch(primaryTools, chatToggles, modelSpec)).toBe(expected);
  });
});
