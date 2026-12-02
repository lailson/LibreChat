const fs = require('fs');
const os = require('os');
const path = require('path');
const InvasionReporter = require('./reporter.cjs');

const { REQUIRED_SUITES } = InvasionReporter;

/** A Jest aggregate where `suite` passes `passing` cases and the rest pass their floor. */
function results(overrides = {}) {
  const testResults = Object.entries({ ...REQUIRED_SUITES, ...overrides }).map(
    ([file, passing]) => ({
      testFilePath: `/repo/api/test/tenant-invasion/${file}`,
      numFailingTests: 0,
      testResults: Array.from({ length: passing }, (_, index) => ({
        fullName: `${file} case ${index}`,
        status: 'passed',
        duration: 1,
      })),
    }),
  );
  return {
    testResults,
    numFailedTestSuites: 0,
    numFailedTests: 0,
    numPendingTests: 0,
    numTotalTests: testResults.reduce((sum, suite) => sum + suite.testResults.length, 0),
  };
}

describe('tenant invasion reporter', () => {
  let destination;
  // --runInBand shares process.env with the real reporter: restore, never delete.
  const saved = {};
  beforeAll(() => {
    for (const name of ['TENANT_INVASION_REPORT', 'TENANT_INVASION_HEAD_COMMIT']) {
      saved[name] = process.env[name];
    }
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });
  beforeEach(() => {
    destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'invasion-')), 'report.json');
    process.env.TENANT_INVASION_REPORT = destination;
    process.env.TENANT_INVASION_HEAD_COMMIT = 'head-sha';
  });
  afterEach(() => {
    fs.rmSync(path.dirname(destination), { recursive: true, force: true });
  });
  const report = (aggregate) => {
    new InvasionReporter().onRunComplete([], aggregate);
    return JSON.parse(fs.readFileSync(destination, 'utf8'));
  };

  it('is negative when every suite passes its floor, recording head and tested commits', () => {
    const written = report(results());
    expect(written.result).toBe('negative');
    expect(written.headCommit).toBe('head-sha');
    expect(written.testedCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(written.belowMinimum).toEqual([]);
    expect(written.aboveFloor).toEqual([]);
  });

  it('fails a suite that grew past its floor, so the floor must rise with it', () => {
    const passing = REQUIRED_SUITES['surface.spec.js'] + 1;
    const written = report(results({ 'surface.spec.js': passing }));
    expect(written.result).toBe('failed');
    expect(written.belowMinimum).toEqual([]);
    expect(written.aboveFloor).toEqual([
      { suite: 'surface.spec.js', passed: passing, floor: REQUIRED_SUITES['surface.spec.js'] },
    ]);
  });

  it('fails a suite emptied below its floor even though the file ran', () => {
    const written = report(results({ 'search.spec.js': 0 }));
    expect(written.result).toBe('failed');
    expect(written.missingSuites).toEqual([]);
    expect(written.belowMinimum).toEqual([
      { suite: 'search.spec.js', passed: 0, minimum: REQUIRED_SUITES['search.spec.js'] },
    ]);
  });

  it('fails when a required suite never ran', () => {
    const aggregate = results();
    aggregate.testResults = aggregate.testResults.filter(
      (suite) => !suite.testFilePath.endsWith('vectors.spec.js'),
    );
    const written = report(aggregate);
    expect(written.result).toBe('failed');
    expect(written.missingSuites).toEqual(['vectors.spec.js']);
  });

  it('requires a floor of at least one case for every suite', () => {
    for (const minimum of Object.values(REQUIRED_SUITES)) {
      expect(minimum).toBeGreaterThan(0);
    }
  });
});
