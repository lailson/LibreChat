const path = require('path');
const fs = require('fs').promises;
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { File } = require('@librechat/data-schemas').createModels(mongoose);
const { askQuestion, silentExit } = require('./helpers');
const connect = require('./connect');

/**
 * Reconciles the local file store against the File collection:
 *   - orphan blobs:   a file on disk with no DB record  (the leak fixed in unlinkFile)
 *   - orphan records: a DB record whose blob is missing from disk
 *
 * Local strategy only. Avatars are always skipped (they live on disk but are
 * referenced by User.avatar / agent avatar fields, never by a File record).
 * Dry-run by default — pass --side=records and --apply to delete tenant records.
 * Blob cleanup is disabled until references across tenants can be fenced safely.
 */

const ROOT = path.resolve(__dirname, '..');
const UPLOADS_ROOT = path.join(ROOT, 'uploads');
const PUBLIC_PATH = path.join(ROOT, 'client', 'public');
const IMAGES_ROOT = path.join(PUBLIC_PATH, 'images');

/** Disk roots paired with the DB `filepath` prefix they map to. */
const DISK_MAP = [
  { prefix: '/uploads', root: UPLOADS_ROOT },
  { prefix: '/images', root: IMAGES_ROOT },
];

const isAvatar = (basename) => /(?:^|-)avatar-/.test(basename);

const stripQuery = (filepath) => filepath.split('?')[0];

/** Build the canonical DB `filepath` key for a file found on disk. */
const diskToKey = (prefix, root, fullPath) => {
  const rel = path.relative(root, fullPath).split(path.sep);
  return path.posix.join(prefix, ...rel);
};

/** Resolve a DB `filepath` to its expected absolute location on disk, or null. */
const recordToDiskPath = (filepath) => {
  const clean = stripQuery(filepath);
  if (clean.startsWith('/uploads/')) {
    return path.join(ROOT, clean);
  }
  if (clean.startsWith('/images/')) {
    return path.join(PUBLIC_PATH, clean);
  }
  return null;
};

const isLocalRecord = (file) => {
  if (file.source && file.source !== 'local') {
    return false;
  }
  if (!file.filepath || typeof file.filepath !== 'string') {
    return false;
  }
  const clean = stripQuery(file.filepath);
  return clean.startsWith('/uploads/') || clean.startsWith('/images/');
};

/** Recursively collect absolute file paths under a directory (skips symlinks). */
const walk = async (dir) => {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const collected = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...(await walk(full)));
    } else if (entry.isFile()) {
      collected.push(full);
    }
  }
  return collected;
};

const parseArgs = (args) => {
  const argv = args.slice(2);
  const sideArg = argv.find((a) => a.startsWith('--side='));
  const ageArg = argv.find((a) => a.startsWith('--min-age-hours='));

  const side = sideArg ? sideArg.split('=')[1] : 'both';
  const minAgeHours = ageArg ? parseInt(ageArg.split('=')[1], 10) : 24;

  return {
    apply: argv.includes('--apply'),
    skipConfirm: argv.includes('--yes'),
    side: ['both', 'blobs', 'records'].includes(side) ? side : 'both',
    minAgeHours: Number.isNaN(minAgeHours) || minAgeHours < 0 ? 24 : minAgeHours,
  };
};

const toMB = (bytes) => (bytes / (1024 * 1024)).toFixed(2);

const printSamples = (label, items, render) => {
  if (items.length === 0) {
    return;
  }
  const sampleSize = Math.min(5, items.length);
  console.purple(`\n  Sample ${label}:`);
  for (let i = 0; i < sampleSize; i++) {
    console.purple(`    - ${render(items[i])}`);
  }
  if (items.length > sampleSize) {
    console.purple(`    ... and ${items.length - sampleSize} more`);
  }
};

const findOrphanBlobs = async (dbKeys, cutoffMs) => {
  const orphans = [];
  let skippedAvatar = 0;
  let skippedTooNew = 0;

  for (const { prefix, root } of DISK_MAP) {
    const files = await walk(root);
    for (const full of files) {
      const basename = path.basename(full);
      if (isAvatar(basename)) {
        skippedAvatar++;
        continue;
      }

      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      if (stat.mtimeMs > cutoffMs) {
        skippedTooNew++;
        continue;
      }

      const key = diskToKey(prefix, root, full);
      if (dbKeys.has(key)) {
        continue;
      }
      orphans.push({ full, key, bytes: stat.size });
    }
  }

  return { orphans, skippedAvatar, skippedTooNew };
};

const findOrphanRecords = async (localFiles, cutoffMs) => {
  const orphans = [];
  let skippedAvatar = 0;
  let skippedTooNew = 0;

  for (const file of localFiles) {
    if (file.filename && isAvatar(file.filename)) {
      skippedAvatar++;
      continue;
    }
    if (file.createdAt && new Date(file.createdAt).getTime() > cutoffMs) {
      skippedTooNew++;
      continue;
    }

    const diskPath = recordToDiskPath(file.filepath);
    if (!diskPath) {
      continue;
    }

    try {
      await fs.access(diskPath);
    } catch {
      orphans.push(file);
    }
  }

  return { orphans, skippedAvatar, skippedTooNew };
};

const deleteOrphanBlobs = async (orphans) => {
  let deleted = 0;
  let failed = 0;
  for (const { full } of orphans) {
    try {
      await fs.unlink(full);
      deleted++;
    } catch (error) {
      failed++;
      console.red(`  ✗ Failed to unlink ${full}: ${error.message}`);
    }
  }
  console.green(`✓ Orphan blobs removed: ${deleted} successful, ${failed} failed`);
};

const deleteOrphanRecords = async (orphans) => {
  let deleted = 0;
  let failed = 0;
  for (const file of orphans) {
    try {
      await File.deleteOne({ _id: file._id });
      deleted++;
    } catch (error) {
      failed++;
      console.red(`  ✗ Failed to delete record ${file.file_id}: ${error.message}`);
    }
  }
  console.green(`✓ Orphan records removed: ${deleted} successful, ${failed} failed`);
};

async function main(args = process.argv, env = process.env) {
  return runWithTenantCli(env.LIBRECHAT_CLI_TENANT_ID, () =>
    cleanup(args, env.LIBRECHAT_CLI_TENANT_ID),
  );
}

async function cleanup(args, tenantId) {
  const { apply, skipConfirm, side, minAgeHours } = parseArgs(args);
  if (side !== 'records') {
    throw new Error(
      'Blob cleanup is unavailable: storage paths may be shared across tenants; use --side=records',
    );
  }
  await connect();

  console.purple('--------------------------');
  console.purple('Cleanup orphaned local files (disk ⇄ DB reconciliation)');
  console.purple('--------------------------');
  console.orange(`Tenant:       ${tenantId}`);
  console.orange(`Mode:         ${apply ? 'APPLY (will delete)' : 'DRY RUN (no changes)'}`);
  console.orange(`Side:         ${side}`);
  console.orange(`Min age:      ${minAgeHours}h (newer items are skipped)`);
  console.orange('Avatars:      always skipped');

  const cutoffMs = Date.now() - minAgeHours * 60 * 60 * 1000;

  let allFiles;
  try {
    allFiles = await File.find(
      {},
      'file_id filepath source context createdAt bytes filename user',
    ).lean();
  } catch (error) {
    console.red(`Error querying database: ${error.message}`);
    silentExit(1);
  }

  const dbKeys = new Set();
  const localFiles = [];
  for (const file of allFiles) {
    if (!file.filepath || typeof file.filepath !== 'string') {
      continue;
    }
    const clean = stripQuery(file.filepath);
    if (clean.startsWith('/uploads/') || clean.startsWith('/images/')) {
      dbKeys.add(clean);
    }
    if (isLocalRecord(file)) {
      localFiles.push(file);
    }
  }

  console.purple(`\nDB records scanned: ${allFiles.length} (${localFiles.length} local)`);

  let orphanBlobs = [];
  let orphanRecords = [];

  if (side === 'both' || side === 'blobs') {
    const result = await findOrphanBlobs(dbKeys, cutoffMs);
    orphanBlobs = result.orphans;
    const blobBytes = orphanBlobs.reduce((sum, o) => sum + o.bytes, 0);
    console.purple('\n[Orphan blobs] files on disk with no DB record:');
    console.purple(`  Found:        ${orphanBlobs.length} (${toMB(blobBytes)} MB)`);
    console.purple(
      `  Skipped:      ${result.skippedAvatar} avatars, ${result.skippedTooNew} too new`,
    );
    printSamples('orphan blobs', orphanBlobs, (o) => o.key);
  }

  if (side === 'both' || side === 'records') {
    const result = await findOrphanRecords(localFiles, cutoffMs);
    orphanRecords = result.orphans;
    const recBytes = orphanRecords.reduce((sum, r) => sum + (r.bytes || 0), 0);
    console.purple('\n[Orphan records] DB records whose blob is missing:');
    console.purple(`  Found:        ${orphanRecords.length} (${toMB(recBytes)} MB)`);
    console.purple(
      `  Skipped:      ${result.skippedAvatar} avatars, ${result.skippedTooNew} too new`,
    );
    printSamples(
      'orphan records',
      orphanRecords,
      (r) => `${r.filename} (${r.context || 'unknown'})`,
    );
  }

  if (orphanBlobs.length === 0 && orphanRecords.length === 0) {
    console.green('\nNothing to clean up. 🎉');
    silentExit(0);
  }

  if (!apply) {
    console.green('\nDRY RUN complete. Re-run with --apply to delete the items above.');
    silentExit(0);
  }

  if (!skipConfirm) {
    const confirmation = await askQuestion(
      `\nDelete ${orphanBlobs.length} blobs and ${orphanRecords.length} records? (yes/no):`,
    );
    if (confirmation.toLowerCase() !== 'yes') {
      console.orange('Operation cancelled.');
      silentExit(0);
    }
  }

  console.purple('\nDeleting...');
  if (orphanBlobs.length > 0) {
    await deleteOrphanBlobs(orphanBlobs);
  }
  if (orphanRecords.length > 0) {
    await deleteOrphanRecords(orphanRecords);
  }

  silentExit(0);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
module.exports = { main };

if (require.main === module)
  process.on('uncaughtException', (err) => {
    if (err.message.includes('fetch failed')) {
      return;
    }
    console.error('There was an uncaught error:');
    console.error(err);
    process.exit(1);
  });
