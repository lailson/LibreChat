import { FileSources } from 'librechat-data-provider';

import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';

import { extractFileContext, resolveFileTokenLimit } from './context';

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
    /* 100 / 250 tokens with the 0.98 safety buffer keeps the first 98 characters. */
    expect(result).toContain('98 of 250 tokens (98 of 250 characters)');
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

describe('resolveFileTokenLimit', () => {
  const makeConfigReq = (fileConfig: Record<string, unknown> = {}, body: object = {}) =>
    ({ body, config: { fileConfig } }) as unknown as ServerRequest;

  it('keeps the 100k default when the model window is unknown', () => {
    expect(resolveFileTokenLimit({ req: makeConfigReq() })).toBe(100_000);
  });

  it('gives a large-window model half of its window per file', () => {
    expect(resolveFileTokenLimit({ req: makeConfigReq(), maxContextTokens: 1_000_000 })).toBe(
      500_000,
    );
  });

  it('never drops below the 100k floor for small windows', () => {
    expect(resolveFileTokenLimit({ req: makeConfigReq(), maxContextTokens: 128_000 })).toBe(
      100_000,
    );
  });

  it('honors a configured ratio, and 0 restores the fixed limit', () => {
    expect(
      resolveFileTokenLimit({
        req: makeConfigReq({ fileTokenContextRatio: 0.25 }),
        maxContextTokens: 1_000_000,
      }),
    ).toBe(250_000);
    expect(
      resolveFileTokenLimit({
        req: makeConfigReq({ fileTokenContextRatio: 0 }),
        maxContextTokens: 1_000_000,
      }),
    ).toBe(100_000);
  });

  it('lets an explicit fileTokenLimit win over the derived limit', () => {
    expect(
      resolveFileTokenLimit({
        req: makeConfigReq({}, { fileTokenLimit: 2_000 }),
        maxContextTokens: 1_000_000,
      }),
    ).toBe(2_000);
    expect(
      resolveFileTokenLimit({
        req: makeConfigReq({ fileTokenLimit: 3_000 }),
        maxContextTokens: 1_000_000,
      }),
    ).toBe(3_000);
  });

  it('reads a ~200k-token paste whole on a 1M-token model', async () => {
    const file = {
      filename: 'pasted-text.txt',
      source: FileSources.text,
      text: 'b'.repeat(200_000),
    } as IMongoFile;

    const result = await extractFileContext({
      attachments: [file],
      req: makeConfigReq(),
      tokenCountFn: countTokens,
      maxContextTokens: 1_000_000,
    });

    expect(result).toContain('b'.repeat(200_000));
    expect(result).not.toContain('[Attachment truncated:');
  });
});
