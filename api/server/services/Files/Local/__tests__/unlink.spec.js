// o crud da 0.8.8 importa stripCacheBust e guards remotos do pacote; só o
// deleteRagFile é mockado (requireActual para o resto — aprendizado #10.2)
jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return { ...actual, deleteRagFile: jest.fn() };
});
jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn() },
}));

const mockTmpBase = require('fs').mkdtempSync(
  require('path').join(require('os').tmpdir(), 'crud-unlink-'),
);

jest.mock('~/config/paths', () => {
  const path = require('path');
  return {
    publicPath: path.join(mockTmpBase, 'public'),
    uploads: path.join(mockTmpBase, 'uploads'),
  };
});

const fs = require('fs');
const path = require('path');
const { deleteLocalFile } = require('../crud');

const userId = 'user1';
const userUploadDir = path.join(mockTmpBase, 'uploads', userId);

const makeReq = () => ({
  user: { id: userId },
  config: {
    paths: {
      publicPath: path.join(mockTmpBase, 'public'),
      uploads: path.join(mockTmpBase, 'uploads'),
    },
  },
});

const makeFile = (filename) => ({
  file_id: 'file-id',
  filepath: `/uploads/${userId}/${filename}`,
});

describe('deleteLocalFile blob/record reconciliation', () => {
  beforeEach(() => {
    fs.mkdirSync(userUploadDir, { recursive: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(userUploadDir, { recursive: true, force: true });
  });

  afterAll(() => {
    fs.rmSync(mockTmpBase, { recursive: true, force: true });
  });

  test('removes the blob and resolves when the file exists', async () => {
    const filename = 'present.txt';
    const diskPath = path.join(userUploadDir, filename);
    fs.writeFileSync(diskPath, 'content');

    await expect(deleteLocalFile(makeReq(), makeFile(filename))).resolves.toBeUndefined();
    expect(fs.existsSync(diskPath)).toBe(false);
  });

  test('resolves when the blob is already absent (ENOENT) so the record can be dropped', async () => {
    await expect(deleteLocalFile(makeReq(), makeFile('missing.txt'))).resolves.toBeUndefined();
  });

  test('rejects on a real unlink error so the DB record is retained', async () => {
    const filename = 'locked.txt';
    fs.writeFileSync(path.join(userUploadDir, filename), 'content');

    const error = new Error('permission denied');
    error.code = 'EACCES';
    jest.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(error);

    await expect(deleteLocalFile(makeReq(), makeFile(filename))).rejects.toThrow(
      'permission denied',
    );
  });
});
