const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/**
 * F1 (admin, http, surface, viewonly), F2 (search, vectors); F3 is the probe inside every
 * one of them. Each suite must pass exactly this many cases: below, a suite
 * emptied or cut down would still count as present; above, a case added without
 * raising the count would leave slack for a later deletion to hide in. Change a
 * count in the same commit as its suite.
 */
const REQUIRED_SUITES = {
  'admin.spec.js': 17,
  'http.spec.js': 125,
  'reporter.spec.js': 5,
  'retarget.spec.js': 12,
  'search.spec.js': 4,
  'surface.spec.js': 41,
  'vectors.spec.js': 7,
  'viewonly.spec.js': 5,
};

/** Keep tokens, request bodies and database diagnostics out of the release artifact. */
class InvasionReporter {
  onRunComplete(_contexts, results) {
    const destination = process.env.TENANT_INVASION_REPORT;
    if (!destination) {
      return;
    }
    const cases = results.testResults.flatMap((suite) =>
      suite.testResults.map((test) => ({
        case: test.fullName,
        result: test.status,
        durationMs: test.duration,
      })),
    );
    const passedBySuite = new Map(
      results.testResults.map((suite) => [
        path.basename(suite.testFilePath),
        suite.testResults.filter((test) => test.status === 'passed').length,
      ]),
    );
    const missing = Object.keys(REQUIRED_SUITES).filter((suite) => !passedBySuite.has(suite));
    const belowMinimum = Object.entries(REQUIRED_SUITES)
      .filter(([suite, minimum]) => passedBySuite.has(suite) && passedBySuite.get(suite) < minimum)
      .map(([suite, minimum]) => ({ suite, passed: passedBySuite.get(suite), minimum }));
    const aboveFloor = Object.entries(REQUIRED_SUITES)
      .filter(([suite, floor]) => passedBySuite.get(suite) > floor)
      .map(([suite, floor]) => ({ suite, passed: passedBySuite.get(suite), floor }));
    const complete =
      missing.length === 0 &&
      belowMinimum.length === 0 &&
      aboveFloor.length === 0 &&
      results.numFailedTestSuites === 0 &&
      results.numFailedTests === 0 &&
      results.numPendingTests === 0 &&
      results.numTotalTests > 0;
    // A pull_request run tests the merge commit, not the pushed head: record both.
    const testedCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const report = {
      schemaVersion: 2,
      headCommit: process.env.TENANT_INVASION_HEAD_COMMIT || testedCommit,
      testedCommit,
      result: complete ? 'negative' : 'failed',
      completedAt: new Date().toISOString(),
      suites: results.testResults.map((suite) => ({
        file: path.basename(suite.testFilePath),
        // A suite that fails in beforeAll reports its error here, not as cases.
        failed: suite.numFailingTests > 0 || Boolean(suite.testExecError),
        passedCases: passedBySuite.get(path.basename(suite.testFilePath)),
      })),
      cases,
      failedSuites: results.numFailedTestSuites,
      missingSuites: missing,
      belowMinimum,
      aboveFloor,
    };
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, `${JSON.stringify(report, null, 2)}\n`);
  }
}

module.exports = InvasionReporter;
module.exports.REQUIRED_SUITES = REQUIRED_SUITES;
