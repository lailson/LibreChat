import { EModelEndpoint, Tools } from 'librechat-data-provider';
import type { FileCitationSource } from '../citations';
import { executeFileSearchQuery, describeWithheldFiles } from './search';

jest.mock('@librechat/data-schemas', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const mockLogger = jest.requireMock('@librechat/data-schemas').logger as {
  debug: jest.Mock;
  info: jest.Mock;
};

type SearchOptions = Parameters<typeof executeFileSearchQuery>[0];

function makeDeps({
  postImpl,
  selectImpl,
}: {
  postImpl?: jest.Mock;
  selectImpl?: jest.Mock;
} = {}): SearchOptions {
  const httpClient = {
    post: postImpl ?? jest.fn(),
  };
  return {
    query: 'what is in the file',
    userId: 'user-1',
    files: [{ file_id: 'file-abc' }],
    fileCitations: false,
    httpClient,
    generateShortLivedToken: jest.fn().mockReturnValue('mock-jwt-token'),
    logAxiosError: jest.fn(),
    selectFileCitationSources: selectImpl ?? jest.fn(() => []),
    logger: mockLogger,
    ragApiUrl: 'http://rag:8000',
  };
}

function hit(
  content: string,
  source: string,
  distance: number,
  extra: Record<string, unknown> = {},
): [[{ page_content: string; metadata: Record<string, unknown> }, number]] {
  return [[{ page_content: content, metadata: { source, ...extra } }, distance]];
}

describe('executeFileSearchQuery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('records one usage marker per search, including failed requests', async () => {
    const deps = makeDeps({ postImpl: jest.fn().mockRejectedValue(new Error('rag down')) });
    deps.files = [{ file_id: 'one' }, { file_id: 'two' }];
    await executeFileSearchQuery(deps);
    expect(mockLogger.info).toHaveBeenCalledTimes(1);
    expect(mockLogger.info).toHaveBeenCalledWith('[RAG_QUERY] used');
  });

  it('does not record usage for a rejected search', async () => {
    const deps = makeDeps();
    deps.query = ' ';
    await executeFileSearchQuery(deps);
    expect(mockLogger.info).not.toHaveBeenCalled();
  });

  describe('citation filename resolution (fix: provision-<uuid> leak)', () => {
    it('prefers the logical filename persisted by the RAG API over the transport path', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('chunk text', '/tmp/uploads/user-1/handbook_9f2c.pdf', 0.1, {
          filename: 'handbook.pdf',
          user_id: 'user-1',
        }),
      });
      const [formatted, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(payload?.file_search.sources[0].fileName).toBe('handbook.pdf');
      expect(formatted).toContain('File: handbook.pdf');
      expect(formatted).not.toContain('provision-');
      expect(formatted).not.toContain('_9f2c');
    });

    it('falls back to the source basename when no logical filename is stored (legacy rows)', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('chunk text', '/uploads/legacy/report.pdf', 0.2, { user_id: 'user-1' }),
      });
      const [formatted, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(payload?.file_search.sources[0].fileName).toBe('report.pdf');
      expect(formatted).toContain('File: report.pdf');
    });
  });

  describe('legacy duplicated vectors (card #278)', () => {
    const legacySource = '/app/uploads/agent_1/provision-file-abc-1b2c3d4e.pdf';

    it('names a legacy provision-<uuid> hit after the file record, not the temp basename', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('chunk text', legacySource, 0.1, { user_id: 'user-1' }),
      });
      const [formatted, payload] = await executeFileSearchQuery({
        ...makeDeps({ postImpl: post }),
        files: [{ file_id: 'file-abc', filename: 'SEBRAE.pdf' }],
      });

      expect(payload?.file_search.sources[0].fileName).toBe('SEBRAE.pdf');
      expect(formatted).toContain('File: SEBRAE.pdf');
      expect(formatted).not.toContain('provision-');
    });

    it('still prefers the logical filename stored by the RAG API over the file record', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('chunk text', legacySource, 0.1, { filename: 'stored.pdf', user_id: 'user-1' }),
      });
      const [, payload] = await executeFileSearchQuery({
        ...makeDeps({ postImpl: post }),
        files: [{ file_id: 'file-abc', filename: 'record.pdf' }],
      });

      expect(payload?.file_search.sources[0].fileName).toBe('stored.pdf');
    });

    it('collapses the same chunk stored twice into one source, keeping the closest copy', async () => {
      const post = jest.fn().mockResolvedValue({
        data: [
          ...hit('same chunk', '/app/uploads/agent_1/SEBRAE.pdf', 0.2, { page: 0 }),
          ...hit('same chunk', legacySource, 0.1, { page: 0 }),
          ...hit('other chunk', '/app/uploads/agent_1/SEBRAE.pdf', 0.3, { page: 0 }),
        ],
      });
      const [formatted, payload] = await executeFileSearchQuery({
        ...makeDeps({ postImpl: post }),
        files: [{ file_id: 'file-abc', filename: 'SEBRAE.pdf' }],
      });

      const sources = payload?.file_search.sources ?? [];
      expect(sources.map((source) => source.content)).toEqual(['same chunk', 'other chunk']);
      expect(sources[0].relevance).toBeCloseTo(0.9);
      expect(sources.every((source) => source.fileName === 'SEBRAE.pdf')).toBe(true);
      expect(formatted.match(/Content: same chunk/g)).toHaveLength(1);
    });

    it('keeps identical text on different pages as distinct sources', async () => {
      const post = jest.fn().mockResolvedValue({
        data: [
          ...hit('header', '/f/a.pdf', 0.1, { filename: 'a.pdf', page: 0 }),
          ...hit('header', '/f/a.pdf', 0.2, { filename: 'a.pdf', page: 1 }),
        ],
      });
      const [, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(payload?.file_search.sources.map((source) => source.pages)).toEqual([[1], [2]]);
    });
  });

  describe('per-hit namespace validation (fix: mixed namespaces)', () => {
    it('drops hits whose user_id namespace does not match the queried namespace', async () => {
      const post = jest.fn().mockResolvedValue({
        data: [
          ...hit('mine', '/f/mine.pdf', 0.1, { filename: 'mine.pdf', user_id: 'user-1' }),
          ...hit('foreign', '/f/foreign.pdf', 0.05, {
            filename: 'foreign.pdf',
            user_id: 'agent-other',
          }),
        ],
      });
      const [formatted, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(payload?.file_search.sources.map((source) => source.content)).toEqual(['mine']);
      expect(formatted).not.toContain('foreign');
    });

    it('keeps legacy hits without a recorded namespace', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('legacy chunk', '/f/legacy.pdf', 0.3, { filename: 'legacy.pdf' }),
      });
      const [, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(payload?.file_search.sources.map((source) => source.content)).toEqual([
        'legacy chunk',
      ]);
    });

    it('validates agent-scoped hits against the entity namespace, not the user', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('agent chunk', '/f/agent.pdf', 0.1, {
          filename: 'agent.pdf',
          user_id: 'agent-1',
        }),
      });
      const [, payload] = await executeFileSearchQuery({
        ...(makeDeps({ postImpl: post }) as Parameters<typeof executeFileSearchQuery>[0]),
        entity_id: 'agent-1',
        files: [{ file_id: 'file-abc', fromAgent: true }],
      });

      expect(payload?.file_search.sources.map((source) => source.content)).toEqual(['agent chunk']);
    });
  });

  describe('query body construction', () => {
    it('sends entity_id only for agent knowledge-base files', async () => {
      const post = jest.fn().mockResolvedValue({ data: [] });
      await executeFileSearchQuery({
        ...(makeDeps({ postImpl: post }) as Parameters<typeof executeFileSearchQuery>[0]),
        entity_id: 'agent-1',
        files: [
          { file_id: 'from-agent', fromAgent: true },
          { file_id: 'from-user', fromAgent: false },
        ],
      });

      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[0][1]).toMatchObject({
        file_id: 'from-agent',
        entity_id: 'agent-1',
        k: 5,
      });
      expect(post.mock.calls[1][1]).not.toHaveProperty('entity_id');
    });
  });

  describe('citation selection alignment', () => {
    it('aligns anchors with the selected citation sources', async () => {
      const post = jest.fn().mockResolvedValue({
        data: hit('cited content', '/f/selected.pdf', 0.1, {
          filename: 'selected.pdf',
          user_id: 'user-1',
        }),
      });
      const deps = makeDeps({ postImpl: post });
      deps.fileCitations = true;
      deps.appConfig = { endpoints: { [EModelEndpoint.agents]: {} } };
      deps.selectFileCitationSources = jest.fn(
        (_sources: readonly FileCitationSource[] | null | undefined): FileCitationSource[] =>
          (_sources ?? []) as FileCitationSource[],
      ) as unknown as SearchOptions['selectFileCitationSources'];

      const [formatted] = await executeFileSearchQuery(
        deps as unknown as Parameters<typeof executeFileSearchQuery>[0],
      );

      expect(formatted).toContain(`Anchor: \\ue202turn0file0 (selected.pdf)`);
      expect(deps.selectFileCitationSources).toHaveBeenCalled();
    });
  });

  describe('guard behavior preserved', () => {
    it('returns early when there are no files to search', async () => {
      const deps = makeDeps();
      deps.files = [];
      const [message, payload] = await executeFileSearchQuery(
        deps as unknown as Parameters<typeof executeFileSearchQuery>[0],
      );

      expect(message).toBe('No files to search. Instruct the user to add files for the search.');
      expect(payload).toBeUndefined();
    });

    it('explains withheld agent files instead of asking the user to upload', async () => {
      const deps = makeDeps();
      deps.files = [];
      const [message, payload] = await executeFileSearchQuery({
        ...(deps as unknown as Parameters<typeof executeFileSearchQuery>[0]),
        withheldFileCount: 2,
      });

      expect(message).toBe(describeWithheldFiles());
      expect(message).not.toMatch(/\b2\b/);
      expect(message).not.toContain('add files');
      expect(message).toContain('access');
      expect(payload).toBeUndefined();
      expect(deps.httpClient.post).not.toHaveBeenCalled();
    });

    it('searches the accessible files when only some were withheld', async () => {
      const deps = makeDeps({ postImpl: jest.fn().mockResolvedValue({ data: [] }) });
      const [message] = await executeFileSearchQuery({
        ...(deps as unknown as Parameters<typeof executeFileSearchQuery>[0]),
        withheldFileCount: 1,
      });

      expect(message).not.toBe(describeWithheldFiles());
      expect(message).not.toContain('nothing this user can search');
      expect(deps.httpClient.post).toHaveBeenCalled();
    });

    it('describes partial access generically, without counts', () => {
      const note = describeWithheldFiles({ partial: true });
      expect(note).not.toMatch(/\d/);
      expect(note).not.toContain('nothing this user can search');
      expect(describeWithheldFiles()).not.toMatch(/\d/);
    });

    it('keeps the upload hint when nothing was withheld', async () => {
      const deps = makeDeps();
      deps.files = [];
      const [message] = await executeFileSearchQuery({
        ...(deps as unknown as Parameters<typeof executeFileSearchQuery>[0]),
        withheldFileCount: 0,
      });

      expect(message).toBe('No files to search. Instruct the user to add files for the search.');
    });

    it('returns early when the query is blank', async () => {
      const deps = makeDeps();
      deps.query = '   ';
      const [message] = await executeFileSearchQuery(
        deps as unknown as Parameters<typeof executeFileSearchQuery>[0],
      );

      expect(message).toBe('A non-empty query is required to search the files.');
    });

    it('reports when every file query fails', async () => {
      const post = jest.fn().mockRejectedValue(new Error('rag down'));
      const [message] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

      expect(message).toBe('No results found or errors occurred while searching the files.');
    });
  });

  it('uses the file_search tool key in the structured payload', async () => {
    const post = jest.fn().mockResolvedValue({
      data: hit('chunk', '/f/x.pdf', 0.1, { filename: 'x.pdf', user_id: 'user-1' }),
    });
    const [, payload] = await executeFileSearchQuery(makeDeps({ postImpl: post }));

    expect(Object.keys(payload ?? {})).toEqual([Tools.file_search]);
  });
});
