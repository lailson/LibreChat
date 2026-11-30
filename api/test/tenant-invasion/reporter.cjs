const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/** F1 (http), F2 (search, vectors); F3 is the probe inside every one of them. */
const REQUIRED_SUITES = ['http.spec.js', 'search.spec.js', 'vectors.spec.js'];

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
    const ran = new Set(results.testResults.map((suite) => path.basename(suite.testFilePath)));
    const missing = REQUIRED_SUITES.filter((suite) => !ran.has(suite));
    const complete =
      missing.length === 0 &&
      results.numFailedTestSuites === 0 &&
      results.numFailedTests === 0 &&
      results.numPendingTests === 0 &&
      results.numTotalTests > 0;
    const report = {
      schemaVersion: 1,
      commit:
        process.env.TENANT_INVASION_COMMIT ||
        execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      result: complete ? 'negative' : 'failed',
      completedAt: new Date().toISOString(),
      suites: results.testResults.map((suite) => ({
        file: path.basename(suite.testFilePath),
        // A suite that fails in beforeAll reports its error here, not as cases.
        failed: suite.numFailingTests > 0 || Boolean(suite.testExecError),
      })),
      cases,
      failedSuites: results.numFailedTestSuites,
      missingSuites: missing,
    };
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, `${JSON.stringify(report, null, 2)}\n`);
  }
}

module.exports = InvasionReporter;
