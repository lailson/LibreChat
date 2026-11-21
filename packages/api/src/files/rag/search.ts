import { EModelEndpoint, Tools } from 'librechat-data-provider';
import type { logger } from '@librechat/data-schemas';
import type axios from 'axios';
import type { FileCitationSelectionConfig, selectFileCitationSources } from '../citations';
import type { logAxiosError } from '~/utils/axios';

/** `filename` is the file record's logical name, used when the RAG row stores none. */
type SearchFile = { file_id: string; filename?: string; fromAgent?: boolean };
type FileSearchResult = [
  string,
  { file_search: { sources: FileSearchSource[]; fileCitations: boolean } } | undefined,
];

type FileSearchSource = {
  type: string;
  fileId: string;
  content: string;
  fileName?: string;
  relevance: number;
  pages: number[];
  pageRelevance: { [page: number]: number };
};

interface SearchHit {
  page_content: string;
  metadata: {
    source: string;
    page?: number | string | null;
    /** Logical upload name persisted by the RAG API; preferred over `source`. */
    filename?: string;
    /** Namespace the vectors were embedded under; absent on legacy rows. */
    user_id?: string;
  };
}

type SearchResults = [SearchHit, number][];

/** Model-facing note for an agent whose knowledge files the current user cannot read.
 *  Agent visibility and file access are separate grants (e.g. an ADMIN without an ACL
 *  entry on the agent): asking such a user to upload files misdirects support. The note
 *  never states how many files were withheld, since that count is itself outside the
 *  user's access. With `partial`, some files remain searchable and only the gap is named. */
export function describeWithheldFiles({ partial = false }: { partial?: boolean } = {}): string {
  if (partial) {
    return "Some of this agent's knowledge files are not shared with the current user, so search covers only the files listed above. If the answer may be in a file the user cannot read, tell them to ask the agent's owner to share the agent with them; do not ask them to upload files.";
  }
  return "This agent's knowledge files are not shared with the current user, so there is nothing this user can search. Tell the user they lack read access to the agent's files and should ask the agent's owner to share the agent with them; do not ask them to upload files.";
}

interface SearchOptions {
  query?: string;
  userId: string;
  files: readonly SearchFile[];
  /** Agent files removed by the access filter; explains an otherwise empty search. */
  withheldFileCount?: number;
  entity_id?: string;
  fileCitations: boolean;
  appConfig?: { endpoints?: Partial<Record<EModelEndpoint, FileCitationSelectionConfig>> };
  ragApiUrl?: string;
  httpClient: Pick<typeof axios, 'post'>;
  generateShortLivedToken: (userId: string) => string;
  logAxiosError: typeof logAxiosError;
  selectFileCitationSources: typeof selectFileCitationSources;
  logger: Pick<typeof logger, 'debug' | 'info'>;
}

/** Executes a file-search tool call without sending malformed queries to RAG API. */
export async function executeFileSearchQuery({
  query,
  userId,
  files,
  withheldFileCount = 0,
  entity_id,
  fileCitations,
  appConfig,
  ragApiUrl,
  httpClient,
  generateShortLivedToken,
  logAxiosError,
  selectFileCitationSources,
  logger,
}: SearchOptions): Promise<FileSearchResult> {
  if (files.length === 0 && withheldFileCount > 0) {
    return [describeWithheldFiles(), undefined];
  }
  if (files.length === 0) {
    return ['No files to search. Instruct the user to add files for the search.', undefined];
  }
  if (typeof query !== 'string' || query.trim().length === 0) {
    return ['A non-empty query is required to search the files.', undefined];
  }
  const jwtToken = generateShortLivedToken(userId);
  if (!jwtToken) {
    return ['There was an error authenticating the file search request.', undefined];
  }

  const createQueryBody = (file: SearchFile) => {
    const body: { file_id: string; query: string; k: number; entity_id?: string } = {
      file_id: file.file_id,
      query,
      k: 5,
    };
    // Only agent knowledge-base files carry entity_id. User attachments must stay user-scoped.
    if (!entity_id || file.fromAgent !== true) {
      return body;
    }
    body.entity_id = entity_id;
    logger.debug(`[${Tools.file_search}] RAG API /query body`, body);
    return body;
  };

  /** The namespace each file's vectors live under, matching what the RAG API stores in
   *  `user_id`: the agent's entity for agent knowledge-base files, the user otherwise. */
  const namespaceForFile = (file: SearchFile): string =>
    entity_id && file.fromAgent === true ? entity_id : userId;

  /** The name a hit is presented under: the RAG API persists the logical upload name in
   *  `metadata.filename`, then the file record's own name, and only then the transport path
   *  in `source` — legacy rows provisioned through a temp file carry no stored filename and
   *  must not surface their `provision-…` basename. */
  const resolveHitFilename = (metadata: SearchHit['metadata'], file: SearchFile): string => {
    const logical = typeof metadata.filename === 'string' ? metadata.filename.trim() : '';
    if (logical.length > 0) {
      return logical;
    }
    const recorded = typeof file.filename === 'string' ? file.filename.trim() : '';
    if (recorded.length > 0) {
      return recorded;
    }
    return (
      String(metadata.source ?? '')
        .split('/')
        .pop() ?? ''
    );
  };

  logger.info('[RAG_QUERY] used');
  const queryPromises = files.map((file) =>
    httpClient
      .post<SearchResults>(`${ragApiUrl}/query`, createQueryBody(file), {
        headers: {
          Authorization: `Bearer ${jwtToken}`,
          'Content-Type': 'application/json',
        },
      })
      .then((result) => ({
        data: result.data,
        file,
        namespace: namespaceForFile(file),
      }))
      .catch((error) => {
        logAxiosError({
          message: 'Error encountered in `file_search` while querying file',
          error,
        });
        return null;
      }),
  );

  const results = await Promise.all(queryPromises);
  const validResults = results.filter(
    (result): result is { data: SearchResults; file: SearchFile; namespace: string } =>
      result !== null,
  );

  if (validResults.length === 0) {
    return ['No results found or errors occurred while searching the files.', undefined];
  }

  const seenChunks = new Set<string>();
  const formattedResults = validResults
    .flatMap((result) =>
      result.data.flatMap(([docInfo, distance]) => {
        /* Validated per hit, not only on the first: an older RAG API that mixes
         * namespaces after its top-k can hand back rows this request must not show.
         * Hits without a recorded namespace (legacy rows) stay eligible. */
        const hitNamespace =
          typeof docInfo.metadata.user_id === 'string' ? docInfo.metadata.user_id : '';
        if (hitNamespace.length > 0 && hitNamespace !== result.namespace) {
          logger.debug(
            `[${Tools.file_search}] Dropped hit from namespace "${hitNamespace}" (expected "${result.namespace}") for file ${result.file.file_id}`,
          );
          return [];
        }
        return [
          {
            filename: resolveHitFilename(docInfo.metadata, result.file),
            content: docInfo.page_content,
            distance,
            file_id: result.file.file_id,
            page:
              typeof docInfo.metadata.page === 'number' &&
              Number.isInteger(docInfo.metadata.page) &&
              docInfo.metadata.page >= 0
                ? docInfo.metadata.page + 1
                : null,
          },
        ];
      }),
    )
    .sort((a, b) => a.distance - b.distance)
    /* Sorted first, so the closest copy wins: a file ingested twice (legacy rows from before
     * idempotent ingestion) returns the same chunk once per copy, and without collapsing them
     * the duplicates take top-k slots and cite the same passage twice. */
    .filter((hit) => {
      const key = `${hit.file_id}\u0000${hit.page ?? ''}\u0000${hit.content}`;
      if (seenChunks.has(key)) {
        return false;
      }
      seenChunks.add(key);
      return true;
    })
    .slice(0, 10);

  if (formattedResults.length === 0) {
    return [
      'No content found in the files. The files may not have been processed correctly or you may need to refine your query.',
      undefined,
    ];
  }

  const sources = formattedResults.map((result) => ({
    type: 'file',
    fileId: result.file_id,
    content: result.content,
    fileName: result.filename,
    relevance: 1.0 - result.distance,
    pages: result.page ? [result.page] : [],
    pageRelevance: result.page ? { [result.page]: 1.0 - result.distance } : {},
  }));

  const citationConfig = appConfig?.endpoints?.[EModelEndpoint.agents];
  const citationSources = fileCitations ? selectFileCitationSources(sources, citationConfig) : [];
  const formattedString = formattedResults
    .map((result, index) => {
      const citationIndex = citationSources.indexOf(sources[index]);
      return `File: ${result.filename}${
        citationIndex >= 0 ? `\nAnchor: \\ue202turn0file${citationIndex} (${result.filename})` : ''
      }\nRelevance: ${(1.0 - result.distance).toFixed(4)}\nContent: ${result.content}\n`;
    })
    .join('\n---\n');

  return [formattedString, { [Tools.file_search]: { sources, fileCitations } }];
}
