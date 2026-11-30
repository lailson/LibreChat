import { wantsWebSearch } from './webSearchToggle';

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
