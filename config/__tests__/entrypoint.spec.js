const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

/** The boot-time rebrand lives only in the ENTRYPOINT, and an upstream merge dropped it once. */
describe.each(['Dockerfile', 'Dockerfile.multi'])('%s entrypoint', (file) => {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
  /* Docker runs the last ENTRYPOINT of the last stage; an earlier one, or one in a
     build stage, says nothing about the image. */
  const finalStage = source.split(/^FROM\s/m).pop();
  const entrypoint = finalStage
    .split('\n')
    .filter((line) => line.startsWith('ENTRYPOINT '))
    .pop();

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
