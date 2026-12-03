/**
 * Suite orders that once broke a later suite in the same Jest worker.
 *
 * Jest builds one resolver per worker (jest-runner's testWorker) and caches each
 * module ID under (requiring file, module name) only. A mock registered later
 * under a different ID — a `virtual` mock of a module that resolves, directly or
 * through moduleNameMapper, is keyed by the bare name, not the resolved path —
 * no longer applies to a file whose require was resolved by an earlier suite.
 * The default sequencer orders suites by size and past duration, so such a pair
 * meets only on some runs.
 *
 * Each entry runs `warm` and then its `targets`, in this order and in band, by
 * `npm run test:order`. A target must fail if the mock does not reach the module
 * under test; otherwise the replay proves nothing.
 */
module.exports = [
  {
    // Mocks @librechat/api (non-virtual) and requires the real EndpointService.js.
    warm: 'server/services/Config/loadAsyncEndpoints.spec.js',
    // Run 46864099330 (attempt 2): mocked both packages as `virtual` and got the real
    // @librechat/api over a stub data-provider (Tools undefined).
    targets: ['server/services/Config/__tests__/EndpointService.spec.js'],
  },
  {
    // Requires StableDiffusion.js without mocking ~/config/paths.
    warm: 'app/clients/tools/structured/specs/imageTools-agent.spec.js',
    // Mocked ~/config/paths as `virtual`; each counts the mock's loads.
    targets: [
      'app/clients/tools/structured/specs/StableDiffusion.spec.js',
      'app/clients/tools/structured/StableDiffusion.spec.js',
    ],
  },
];
