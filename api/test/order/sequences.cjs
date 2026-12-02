/**
 * Suite orders that once broke a later suite in the same Jest worker.
 *
 * Jest builds one resolver per worker (jest-runner's testWorker) and caches each
 * module ID under (requiring file, module name) only. A mock registered later
 * under a different ID — a `virtual` mock of an installed package is keyed by
 * the bare name, not the resolved path — no longer applies to a file whose
 * require was resolved by an earlier suite. The default sequencer orders suites
 * by size and past duration, so such a pair meets only on some runs: run
 * 46864099330 (attempt 2) met this one.
 *
 * Each entry runs in the listed order, in band, by `npm run test:order`.
 */
module.exports = [
  {
    // Mocks @librechat/api (non-virtual) and requires the real EndpointService.js.
    warm: 'server/services/Config/loadAsyncEndpoints.spec.js',
    // Mocked both packages as `virtual`; got the real @librechat/api over a stub data-provider.
    target: 'server/services/Config/__tests__/EndpointService.spec.js',
  },
];
