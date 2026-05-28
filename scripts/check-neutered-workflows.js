#!/usr/bin/env node
// labschat guard: every inherited upstream workflow must stay neutered
// (top-level `on:` === workflow_dispatch only). Catches workflows that a future
// upstream-tag merge adds un-neutered (merge=ours cannot guard additions).
// labschat-authored workflows (labschat-*.yml) are allowlisted. Pure node (fs only) — no deps.

const fs = require('fs');
const path = require('path');

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');
const isOurs = (file) => file.startsWith('labschat-');

const isTopLevelKey = (line) => line.length > 0 && !/^[\s#]/.test(line);

const triggerKeysOf = (lines) => {
  const start = lines.findIndex((l) => /^on:/.test(l) && isTopLevelKey(l));
  if (start === -1) {
    return null;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (isTopLevelKey(lines[i])) {
      end = i;
      break;
    }
  }
  // inline form: `on: workflow_dispatch` or `on: [push, ...]`
  const inline = lines[start].slice(3).trim();
  if (inline) {
    return inline
      .replace(/[[\]]/g, '')
      .split(',')
      .map((s) => s.split(':')[0].trim())
      .filter(Boolean);
  }
  return lines
    .slice(start + 1, end)
    .filter((l) => /^\s{2}\S/.test(l) && !l.trimStart().startsWith('#'))
    .map((l) => l.trim().replace(/:.*$/, ''));
};

const violations = [];
for (const file of fs.readdirSync(WORKFLOWS_DIR).sort()) {
  if (!file.endsWith('.yml') || isOurs(file)) {
    continue;
  }
  const lines = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8').split('\n');
  const triggers = triggerKeysOf(lines);
  if (triggers === null) {
    violations.push(`${file}: no top-level \`on:\` found`);
    continue;
  }
  const bad = triggers.filter((t) => t !== 'workflow_dispatch');
  if (bad.length) {
    violations.push(
      `${file}: live trigger(s) [${bad.join(', ')}] — neuter to \`on: { workflow_dispatch }\` or git rm`,
    );
  }
}

if (violations.length) {
  console.log(`::error::${violations.length} non-neutered inherited workflow(s) detected:`);
  for (const v of violations) {
    console.log(`  - ${v}`);
  }
  console.log('A future upstream merge likely re-introduced these. Neuter or remove them.');
  process.exit(1);
}

const all = fs.readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.yml'));
const ours = all.filter(isOurs).length;
console.log(
  `OK — ${all.length - ours} inherited workflow(s) neutered (workflow_dispatch only); ${ours} labschat-* workflows allowlisted.`,
);
