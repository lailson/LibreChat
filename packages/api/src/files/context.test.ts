import { FileSources } from 'librechat-data-provider';

import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';

import { extractFileContext } from './context';

const makeReq = () =>
  ({
    body: { fileTokenLimit: 1000 },
    config: { fileConfig: {} },
  }) as ServerRequest;

const countTokens = (text: string) => text.length;

describe('extractFileContext', () => {
  it('should skip files with llmDeliveryPath "none"', async () => {
    const file = {
      filename: 'hidden.txt',
      source: FileSources.text,
      text: 'do not include this',
      llmDeliveryPath: 'none',
    } as IMongoFile;

    await expect(
      extractFileContext({ attachments: [file], req: makeReq(), tokenCountFn: countTokens }),
    ).resolves.toBeUndefined();
  });

  it('should include legacy text-source files with undefined llmDeliveryPath', async () => {
    const file = {
      filename: 'legacy.txt',
      source: FileSources.text,
      text: 'legacy text',
    } as IMongoFile;

    const result = await extractFileContext({
      attachments: [file],
      req: makeReq(),
      tokenCountFn: countTokens,
    });

    expect(result).toContain('# "legacy.txt"');
    expect(result).toContain('legacy text');
  });

  it('should include standard-storage files with text and llmDeliveryPath "text"', async () => {
    const file = {
      filename: 'stored.txt',
      source: FileSources.local,
      text: 'stored extracted text',
      llmDeliveryPath: 'text',
    } as IMongoFile;

    const result = await extractFileContext({
      attachments: [file],
      req: makeReq(),
      tokenCountFn: countTokens,
    });

    expect(result).toContain('# "stored.txt"');
    expect(result).toContain('stored extracted text');
  });
});

describe('extractFileContext truncation marker', () => {
  const makeLimitedReq = (fileTokenLimit: number) =>
    ({
      body: { fileTokenLimit },
      config: { fileConfig: {} },
    }) as ServerRequest;

  it('tells the model how much of a cut attachment it received', async () => {
    const file = {
      filename: 'pasted-text.txt',
      source: FileSources.text,
      text: 'a'.repeat(250),
    } as IMongoFile;

    const result = await extractFileContext({
      attachments: [file],
      req: makeLimitedReq(100),
      tokenCountFn: countTokens,
    });

    expect(result).toContain('[Attachment truncated:');
    expect(result).toContain('"pasted-text.txt"');
    expect(result).toMatch(/\b\d+ of 250 tokens\b/);
    expect(result).toMatch(/\b\d+ of 250 characters\b/);
    expect(result).not.toContain('a'.repeat(101));
  });

  it('adds no marker when the attachment fits', async () => {
    const file = {
      filename: 'small.txt',
      source: FileSources.text,
      text: 'short text',
    } as IMongoFile;

    const result = await extractFileContext({
      attachments: [file],
      req: makeLimitedReq(100),
      tokenCountFn: countTokens,
    });

    expect(result).toContain('short text');
    expect(result).not.toContain('truncated');
  });
});
