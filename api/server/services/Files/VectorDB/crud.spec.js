'use strict';

jest.mock('axios', () => {
  const post = jest.fn().mockResolvedValue({
    data: { status: true, known_type: true },
  });
  return {
    __esModule: true,
    default: { post },
    post,
  };
});

jest.mock('@librechat/api', () => ({
  generateShortLivedToken: jest.fn().mockReturnValue('mock-jwt-token'),
  logAxiosError: jest.fn(),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('librechat-data-provider', () => ({
  FileSources: { vectordb: 'vectordb' },
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const MultipartFormData = require('form-data');

const { uploadVectors } = require('./crud');
const axios = require('axios');

describe('uploadVectors', () => {
  let tempDir;
  let tempFile;
  /*
   * axios is mocked, so nothing ever reads the stream uploadVectors opens on the temp file. Left
   * alone, it opens the file after the test is over, and if the file is gone by then (afterAll,
   * or another run of this spec under a shared tmp dir with the old fixed name) the ENOENT is an
   * unhandled 'error' event that takes the Jest worker down. Each stream is destroyed after its
   * test, and the file lives in a directory of its own.
   */
  let streams = [];
  let streamSpy;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vectordb-crud-'));
    tempFile = path.join(tempDir, 'provision-file123-3f2a9c.tmp.pdf');
    fs.writeFileSync(tempFile, '%PDF-1.4 test');
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.RAG_API_URL = 'http://rag:8000';
    const createReadStream = fs.createReadStream;
    streamSpy = jest.spyOn(fs, 'createReadStream').mockImplementation((...args) => {
      const stream = createReadStream(...args);
      streams.push(stream);
      return stream;
    });
  });

  afterEach(async () => {
    const opened = streams;
    streams = [];
    streamSpy.mockRestore();
    await Promise.all(
      opened.map(
        (stream) =>
          new Promise((resolve, reject) => {
            if (stream.closed) {
              resolve();
              return;
            }
            stream.once('close', resolve);
            stream.once('error', reject);
            stream.destroy();
          }),
      ),
    );
  });

  const baseParams = () => ({
    req: { user: { id: 'user-1' } },
    file: {
      path: tempFile,
      originalname: 'relatorio.pdf',
      mimetype: 'application/pdf',
      size: 13,
    },
    file_id: 'file123',
  });

  it('names the multipart file part with the logical filename, not the temp basename', async () => {
    const appended = [];
    const spy = jest
      .spyOn(MultipartFormData.prototype, 'append')
      .mockImplementation(function (name, value, filename) {
        appended.push({ name, filename });
      });

    await uploadVectors(baseParams());

    spy.mockRestore();
    const filePart = appended.find((entry) => entry.name === 'file');
    expect(filePart).toBeDefined();
    expect(filePart.filename).toBe('relatorio.pdf');
  });

  it('sends file_id and reports the embedded result', async () => {
    const result = await uploadVectors(baseParams());

    expect(axios.post).toHaveBeenCalledWith(
      'http://rag:8000/embed',
      expect.any(MultipartFormData),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: expect.stringContaining('Bearer'),
        }),
      }),
    );
    expect(result).toMatchObject({
      bytes: 13,
      filename: 'relatorio.pdf',
      filepath: 'vectordb',
      embedded: true,
      deduplicated: false,
    });
  });

  it('propagates the RAG deduplicated flag so provisioning can reconcile the namespace', async () => {
    axios.post.mockResolvedValueOnce({
      data: { status: true, known_type: true, deduplicated: true },
    });

    const result = await uploadVectors(baseParams());
    expect(result.deduplicated).toBe(true);
    expect(result.embedded).toBe(true);
  });

  it('throws when the filetype is unknown to the RAG API', async () => {
    axios.post.mockResolvedValueOnce({
      data: { status: true, known_type: false },
    });

    await expect(uploadVectors(baseParams())).rejects.toThrow(/not supported/);
  });
});
