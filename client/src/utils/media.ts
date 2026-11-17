import { imageExtRegex, findMessageById, sanitizeFilenameSegment } from 'librechat-data-provider';
import type { TAttachment, TMessage, TFile } from 'librechat-data-provider';

/** Sources the browser already resolves on its own. */
const ABSOLUTE_SOURCE_PATTERN = /^(?:[a-z][a-z\d+\-.]*:|\/\/)/i;

/**
 * Root-relative paths this app serves itself. One constant because two
 * questions depend on the same answer: which paths need the API base
 * (`toAbsoluteFilePath`), and which markdown sources are already an explicit
 * address rather than a name to look up (`mediaKeyFromSource`). Letting those
 * drift apart is how a source the author addressed exactly gets reduced to its
 * basename and resolved to a different attachment that shares the leaf.
 */
const SERVED_PATH_PATTERN = /^\/(?:images|api)\//i;

/** Shared instance so the overwhelmingly common "no attachments" turn keeps a
 *  referentially stable map, and every consumer memoized on it stays put. */
const EMPTY_ATTACHMENTS_BY_NAME: ReadonlyMap<string, TAttachment> = new Map<string, TAttachment>();

/**
 * Lookup key for a filename: the final path segment, lowercased. The backend
 * stores filenames as forward-slash paths regardless of host OS, so the last
 * segment is all a markdown reference and an attachment need to agree on.
 */
function mediaNameKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return '';
  }
  const slash = trimmed.lastIndexOf('/');
  return (slash < 0 ? trimmed : trimmed.slice(slash + 1)).toLowerCase();
}

/** The stored file an attachment record points at: `file_id ?? filepath`.
 *  Two records with the same key are the same file, whichever call emitted
 *  them — which is what an inline reference and an attachment card must agree
 *  on before one of them can stand in for the other. */
export function mediaFileKey(attachment: TAttachment): string | undefined {
  const { file_id, filepath } = attachment as Partial<TFile>;
  return file_id ?? filepath;
}

const fileKeyOf = mediaFileKey;

function ownerOf(attachment: TAttachment): {
  toolCallId?: string;
  agentId?: string;
} {
  const owned = attachment as { toolCallId?: string; agentId?: string };
  return { toolCallId: owned.toolCallId, agentId: owned.agentId };
}

/**
 * Stable identity for an attachment: `file_id ?? filepath` scoped by
 * `toolCallId` and `agentId`, else `type:toolCallId` for unkeyed tool
 * artifacts like file_search citations. `undefined` means the row has no
 * stable identity and must never be compared to another — two entries that
 * cannot be told apart are two entries, not one.
 *
 * The ownership dimensions are not decoration. Sibling code calls can share a
 * claimed `file_id` for the same filename and handoff agents can repeat
 * provider tool ids, so `file_id` alone collapses attachments the merge in
 * `useAttachments` deliberately keeps as separate cards — which is why that
 * merge is the caller this lives next to, rather than a second definition.
 */
export function attachmentIdentity(attachment: TAttachment): string | undefined {
  const { type } = attachment as { type?: string };
  const { toolCallId, agentId } = ownerOf(attachment);
  const fileKey = fileKeyOf(attachment);
  if (fileKey) {
    if (toolCallId == null) {
      return fileKey;
    }
    return agentId ? `${fileKey}::${toolCallId}::${agentId}` : `${fileKey}::${toolCallId}`;
  }
  if (type != null && toolCallId != null) {
    return `${type}:${toolCallId}`;
  }
  return undefined;
}

/**
 * Identity for deciding whether two records render as the SAME artifact, which
 * is `attachmentIdentity` plus the host run step.
 *
 * The extra dimension is the difference between merging and rendering. The
 * merge in `useAttachments` reconciles DB rows against live SSE records, whose
 * `stepId` may not have arrived yet, so it matches wildcard-tolerantly and
 * must not split on a field one side can lack. A rendered row has no such
 * excuse: `filterAttachmentsForPart` deliberately routes records to their
 * owning part BY run step, so two executions that reuse a provider tool-call
 * id and claim the same `file_id` are two artifacts. Collapsing them would
 * drop one from the media row, which — once the fold hides the parts' own
 * copies — is the only place it appears.
 *
 * A record with no `stepId` keeps the plain identity, so a legacy row never
 * splits away from itself.
 */
export function attachmentRenderKey(attachment: TAttachment): string | undefined {
  const identity = attachmentIdentity(attachment);
  if (identity == null) {
    return undefined;
  }
  const { stepId } = attachment as { stepId?: string };
  return stepId == null ? identity : `${identity}::step:${stepId}`;
}

/**
 * Indexes a turn's attachments by the filename a markdown image would name
 * them with.
 *
 * A basename naming more than one STORED FILE is ambiguous and is dropped.
 * Nothing in `![...](output.png)` says which one the author meant, and picking
 * either renders one file under the other's caption — the only outcome worse
 * than not rendering. Dropping the name costs little: the reference renders as
 * it does today, and the media row, which never lost either file, is where
 * both stay visible.
 *
 * Only files an `<img>` can display are indexed — an image extension and a
 * fetchable path. Deliberately NOT `isImageAttachment`, which additionally
 * demands width and height: those exist so `<Image>` can reserve layout space,
 * and a markdown `<img>` needs neither. Requiring them would drop the
 * download-fallback an oversized output produces, which carries an image name
 * and a working URL and displays perfectly well.
 *
 * Identity is the stored file (`file_id ?? filepath`), not the call that
 * emitted it. One file surfacing under two calls — inherited across steps, or
 * a regeneration that updated the record in place — is one file and still
 * resolves. Two different files are ambiguous no matter who wrote them: an
 * earlier version read a same-author collision as supersession and let the
 * later file win, but a regeneration and two sibling calls that both wrote
 * `output.png` are indistinguishable from the metadata, so that guess could
 * only ever have been right by luck.
 */
export function buildAttachmentsByName(
  attachments: ReadonlyArray<TAttachment> | undefined,
): ReadonlyMap<string, TAttachment> {
  const byName = new Map<string, TAttachment>();
  const ambiguous = new Set<string>();
  for (const attachment of attachments ?? []) {
    if (!attachment?.filepath || !imageExtRegex.test(attachment.filename ?? '')) {
      continue;
    }
    const key = mediaNameKey(attachment.filename ?? '');
    if (!key || ambiguous.has(key)) {
      continue;
    }
    const claimed = byName.get(key);
    if (claimed != null && fileKeyOf(claimed) !== fileKeyOf(attachment)) {
      ambiguous.add(key);
      byName.delete(key);
      continue;
    }
    /** New, or a fresher record of the SAME file — a tool rewriting one path
     *  reuses its `file_id` and the later record carries the newer URL, so
     *  keeping the first would resolve to a stale one. Matches what
     *  `collectPhaseAttachments` and the attachment renderer both do. */
    byName.set(key, attachment);
  }
  return byName.size === 0 ? EMPTY_ATTACHMENTS_BY_NAME : byName;
}

/**
 * Indexes every stored file a turn produced by its stored path — the
 * `filename` a code output is saved under, directory included — for markdown
 * LINKS: a model that writes `[Download the PDF](sandbox:/mnt/data/report.pdf)`
 * names the file its attachment card already offers. A path names one file in
 * the sandbox, so unlike the image index there is no leaf to collide on; a
 * later record for the same path is the newer write and replaces the earlier.
 */
export function buildFilesByPath(
  attachments: ReadonlyArray<TAttachment> | undefined,
): ReadonlyMap<string, TAttachment> {
  const byPath = new Map<string, TAttachment>();
  for (const attachment of attachments ?? []) {
    if (attachment?.filepath && attachment.filename) {
      byPath.set(attachment.filename, attachment);
    }
  }
  return byPath.size === 0 ? EMPTY_ATTACHMENTS_BY_NAME : byPath;
}

/**
 * Absolute URL for a stored file path.
 *
 * Root-relative paths the app serves itself — `/images/…` uploads and `/api/…`
 * downloads, which is what every code-execution artifact resolves to — must
 * carry the API base or the browser requests them against the origin root and
 * they 404 under a subpath deployment. Shared with `Image` so a rendered
 * attachment and an inline reference to that same attachment cannot disagree
 * about which paths need the prefix.
 */
export function toAbsoluteFilePath(path: string, baseUrl: string): string {
  if (!path || path.startsWith('http') || path.startsWith('data:')) {
    return path;
  }
  return SERVED_PATH_PATTERN.test(path) ? `${baseUrl}${path}` : path;
}

/**
 * Lookup key for a markdown image destination, or `''` when the source is
 * already an address rather than a name — anything carrying a scheme, or a
 * root-relative path this app serves.
 *
 * A scheme is never looked up, `sandbox:` included. The markdown
 * `urlTransform` keeps that scheme for links only, so a `sandbox:` image source is still
 * blanked before the image component ever sees it; treating it as a name here
 * would claim a file the renderer cannot display. The last case matters: an author writing
 * `/api/files/…/chart.png` addressed one specific file, and reducing that to
 * `chart.png` could resolve it to a different attachment sharing the leaf and
 * display the wrong image.
 */
function mediaKeyFromSource(src: string): string {
  if (ABSOLUTE_SOURCE_PATTERN.test(src) || SERVED_PATH_PATTERN.test(src)) {
    return '';
  }
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    /* A malformed escape is not a reference we can resolve; match the raw form. */
  }
  return mediaNameKey(decoded.split(/[?#]/, 1)[0]);
}

/**
 * The attachment a markdown image source refers to, or `undefined` when the
 * source is already resolvable or names nothing this turn produced — in which
 * case the caller keeps its existing behavior.
 */
export function resolveInlineMedia(
  src: string | undefined,
  byName: ReadonlyMap<string, TAttachment> | undefined,
): TAttachment | undefined {
  if (!src || byName == null || byName.size === 0) {
    return undefined;
  }
  const key = mediaKeyFromSource(src);
  return key ? byName.get(key) : undefined;
}

/**
 * The attachment an EARLIER turn of the same thread produced under the name a
 * markdown image source refers to, or `undefined` when nothing matches.
 *
 * A model asked, a turn later, to embed the chart it already drew writes
 * `![chart](/mnt/data/chart.png)` in a reply that produced no file of its
 * own. The sandbox still has the file and the earlier turn stored it, so the
 * reference names a real attachment — just not one of this turn's. Without
 * this lookup the browser requests `/mnt/data/chart.png` from the app and
 * gets a 404.
 *
 * Only the reply's ancestors are searched, nearest first: a sibling branch is
 * a conversation the reader is not looking at, and the nearest turn that wrote
 * the name holds the version the model last saw. Each turn is indexed by
 * `buildAttachmentsByName`, so a name ambiguous within that turn stays
 * unresolved rather than picking one of its files.
 */
export function resolveAncestorMedia(
  src: string | undefined,
  messages: ReadonlyArray<TMessage | undefined> | null | undefined,
  messageId: string | null | undefined,
): TAttachment | undefined {
  if (!src || messages == null || messages.length === 0) {
    return undefined;
  }
  const key = mediaKeyFromSource(src);
  if (!key) {
    return undefined;
  }
  const list = messages as (TMessage | undefined)[];
  const visited = new Set<string>();
  let parentId = findMessageById(list, messageId)?.parentMessageId;
  while (parentId != null && !visited.has(parentId)) {
    visited.add(parentId);
    const ancestor = findMessageById(list, parentId);
    if (ancestor == null) {
      return undefined;
    }
    if (ancestor.attachments != null && ancestor.attachments.length > 0) {
      const match = buildAttachmentsByName(ancestor.attachments).get(key);
      if (match != null) {
        return match;
      }
    }
    parentId = ancestor.parentMessageId;
  }
  return undefined;
}

/**
 * Destinations a model writes for a file inside the code-execution sandbox:
 * the `sandbox:` scheme OpenAI models are trained to emit, or the bare
 * `/mnt/data/` path. Neither is an address the browser can open — under the
 * app's `<base href="/">` both resolve to the SPA and land on a new chat.
 */
const SANDBOX_REFERENCE_PATTERN = /^(?:sandbox:|\/mnt\/data\/)/i;

export function isSandboxReference(href: string | undefined): boolean {
  return !!href && SANDBOX_REFERENCE_PATTERN.test(href);
}

/** The sandbox-relative path a link points at — what the code run reported
 *  the file as — with the query and fragment cut BEFORE decoding, so an
 *  escaped `%23` or `%3F` stays part of the name instead of truncating it to
 *  another file's. Not trimmed: the server hashes the raw name. `undefined`
 *  when nothing names a file. */
function sandboxRelativeName(href: string): string | undefined {
  const raw = href.replace(/^sandbox:/i, '').split(/[?#]/, 1)[0];
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    /* A malformed escape is not a reference we can resolve; match the raw form. */
  }
  const relative = decoded.replace(/^\/mnt\/data\//i, '');
  return relative && !relative.endsWith('/') ? relative : undefined;
}

/**
 * The stored file a sandbox link names, or `undefined` when nothing this turn
 * produced is stored under that exact path. Only called for sandbox
 * references: any other destination is an address, not a name. The match is
 * the whole relative path, case and directory included: on the sandbox's
 * filesystem `v1/report.csv` and `Report.csv` are other files, and a link
 * that downloads the wrong file is worse than one that downloads nothing. A
 * name the server had to sanitize takes `resolveSanitizedSandboxFile`.
 */
export function resolveSandboxFile(
  href: string,
  filesByPath: ReadonlyMap<string, TAttachment> | undefined,
): TAttachment | undefined {
  const relative = sandboxRelativeName(href);
  return relative == null ? undefined : filesByPath?.get(relative);
}

/**
 * The stored file for a sandbox name the server had to sanitize — a space,
 * `@`, `#`, a leading dot. `sanitizeArtifactPath` sanitizes each segment,
 * prefixes a dotfile leaf with `_`, and then embeds `-<hash>` in the leaf
 * (before the extension when there is one), where the hash is the first six
 * hex digits of the SHA-256 of the raw relative name: `relatório final.pdf`
 * is saved as `relatório_final-d22309.pdf`. Recomputing the exact hash,
 * rather than matching the shape, is what keeps `out 1.csv` from resolving
 * to the file `out@1.csv` produced: both sanitize to `out_1.csv`.
 *
 * Asynchronous because Web Crypto is; `undefined` when the name needed no
 * sanitizing, nothing matches, or the page has no `crypto.subtle` (an
 * insecure origin). Not covered: a `..` segment, which the server flattens,
 * and a segment past the 255-byte cap, which it truncates — those links stay
 * text and the card still downloads the file.
 */
export async function resolveSanitizedSandboxFile(
  href: string,
  filesByPath: ReadonlyMap<string, TAttachment> | undefined,
): Promise<TAttachment | undefined> {
  const relative = sandboxRelativeName(href);
  const subtle = globalThis.crypto?.subtle;
  if (relative == null || filesByPath == null || filesByPath.size === 0 || subtle == null) {
    return undefined;
  }
  const segments = relative.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.includes('..')) {
    return undefined;
  }
  const sanitized = segments.map(sanitizeFilenameSegment);
  const leafIndex = sanitized.length - 1;
  if (sanitized[leafIndex].startsWith('.')) {
    sanitized[leafIndex] = `_${sanitized[leafIndex]}`;
  }
  if (sanitized.join('/') === relative) {
    return undefined;
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(relative));
  const hash = Array.from(new Uint8Array(digest).slice(0, 3), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const leaf = sanitized[leafIndex];
  const dot = leaf.lastIndexOf('.');
  sanitized[leafIndex] =
    dot <= 1 ? `${leaf}-${hash}` : `${leaf.slice(0, dot)}-${hash}${leaf.slice(dot)}`;
  return filesByPath.get(sanitized.join('/'));
}

/**
 * The previous index when `next` holds the same records under the same
 * paths. `useAttachments` returns a fresh array whenever its inputs move —
 * while a reply streams, for one — and a fresh map would push a new context
 * value at every markdown link and reset a sanitized link's confirmed match.
 * Compares every field the link hands to the download, so a record that gains
 * its `source` or `user` later still replaces the earlier one.
 */
export function reuseFilesByPath(
  previous: ReadonlyMap<string, TAttachment> | undefined,
  next: ReadonlyMap<string, TAttachment>,
): ReadonlyMap<string, TAttachment> {
  if (previous == null || previous === next || previous.size !== next.size) {
    return next;
  }
  for (const [key, file] of next) {
    const kept = previous.get(key) as Partial<TFile> | undefined;
    const fresh = file as Partial<TFile>;
    if (
      kept == null ||
      kept.file_id !== fresh.file_id ||
      kept.filepath !== fresh.filepath ||
      kept.user !== fresh.user ||
      kept.source !== fresh.source
    ) {
      return next;
    }
  }
  return previous;
}
