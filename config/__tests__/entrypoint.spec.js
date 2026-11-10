const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

/** The boot-time rebrand lives only in the ENTRYPOINT, and an upstream merge dropped it once. */
describe.each(['Dockerfile', 'Dockerfile.multi'])('%s entrypoint', (file) => {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const entrypoint = source.split('\n').find((line) => line.startsWith('ENTRYPOINT '));

  it('applies the app title, then busts the PWA cache, then execs the command', () => {
    expect(entrypoint).toBeDefined();
    const titleIndex = entrypoint.indexOf('node /app/config/apply-app-title.js ||');
    const bustIndex = entrypoint.indexOf('node /app/config/pwa-bust-cache.js ||');
    const execIndex = entrypoint.indexOf('exec \\"$@\\"');

    expect(titleIndex).toBeGreaterThan(-1);
    expect(titleIndex).toBeLessThan(bustIndex);
    expect(bustIndex).toBeLessThan(execIndex);
  });

  it('logs a failed rebrand under a clear prefix and still boots', () => {
    expect(entrypoint.match(/\|\| echo \\"\[entrypoint\] [^;]*>&2;/g)).toHaveLength(2);
    expect(entrypoint).not.toContain('&&');
    expect(entrypoint).not.toMatch(/set -e|sh -e/);
  });
});
