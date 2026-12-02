/**
 * A `virtual` jest.mock of a module that resolves is order-dependent: Jest keeps
 * one resolver per worker and caches module IDs by (requiring file, name), so
 * once an earlier suite in the worker resolved that name from the same file,
 * the virtual mock (keyed by the bare name) stops applying and the real module
 * loads. Run 46864099330 lost EndpointService.spec.js that way; `npm run
 * test:order` replays it. `virtual` is for modules that do not resolve.
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');

const apiRoot = path.resolve(__dirname, '../..');
const SPEC_FILE = /\.(spec|test)\.[cm]?js$/;
const SKIP_DIRS = new Set(['node_modules', 'coverage', 'dist']);
const MOCK_CALLS = new Set(['mock', 'doMock']);

/** @returns {string[]} */
function specFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIP_DIRS.has(entry.name) ? [] : specFiles(full);
    }
    return SPEC_FILE.test(entry.name) ? [full] : [];
  });
}

function isVirtualOption(node) {
  return (
    node?.type === 'ObjectExpression' &&
    node.properties.some(
      (prop) =>
        prop.type === 'ObjectProperty' &&
        (prop.key.name === 'virtual' || prop.key.value === 'virtual') &&
        prop.value.type === 'BooleanLiteral' &&
        prop.value.value === true,
    )
  );
}

/** Literal module names passed to jest.mock/jest.doMock with `{ virtual: true }`. */
function virtualMockNames(source) {
  const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
  const names = [];
  const visit = (node) => {
    if (node == null || typeof node.type !== 'string') {
      return;
    }
    const { callee, arguments: args } = node;
    if (
      node.type === 'CallExpression' &&
      callee.type === 'MemberExpression' &&
      callee.object.name === 'jest' &&
      MOCK_CALLS.has(callee.property.name) &&
      args[0]?.type === 'StringLiteral' &&
      isVirtualOption(args[2])
    ) {
      names.push({ name: args[0].value, line: node.loc.start.line });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (value && typeof value === 'object') {
        visit(value);
      }
    }
  };
  visit(ast.program);
  return names;
}

function resolvesFrom(name, file) {
  try {
    require.resolve(name, { paths: [path.dirname(file)] });
    return true;
  } catch {
    return false;
  }
}

describe('virtual jest mocks', () => {
  it('finds the jest.mock calls it checks', () => {
    const sample = "jest.mock('x', () => ({}), { virtual: true }); jest.doMock('y', f);";
    expect(virtualMockNames(sample).map(({ name }) => name)).toEqual(['x']);
  });

  it('are used only for modules that do not resolve', () => {
    const offenders = specFiles(apiRoot).flatMap((file) =>
      virtualMockNames(fs.readFileSync(file, 'utf8'))
        .filter(({ name }) => resolvesFrom(name, file))
        .map(({ name, line }) => `${path.relative(apiRoot, file)}:${line} ${name}`),
    );
    expect(offenders).toEqual([]);
  });
});
