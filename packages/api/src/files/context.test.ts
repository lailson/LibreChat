import { FileSources } from 'librechat-data-provider';
import { HumanMessage } from '@langchain/core/messages';
import { createPruneMessages, DEFAULT_RESERVE_RATIO } from '@librechat/agents';
import type { BaseMessage } from '@langchain/core/messages';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import {
  extractFileContext,
  allocateFileTokenLimits,
  FILE_CONTEXT_OVERHEAD_TOKENS,
  resolveRecipientContextWindow,
} from './context';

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

describe('allocateFileTokenLimits', () => {
  const makeConfigReq = (fileConfig: Record<string, unknown> = {}, body: object = {}) =>
    ({ body, config: { fileConfig } }) as unknown as ServerRequest;

  it('keeps the legacy 100k per-file limit when the model window is unknown', () => {
    expect(
      allocateFileTokenLimits({ tokenCounts: [150_000, 20_000], req: makeConfigReq() }),
    ).toEqual([100_000, 20_000]);
  });

  it('returns no limits when the configured limit disables extraction', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [10],
        req: makeConfigReq({ fileTokenLimit: 0 }),
        maxContextTokens: 1_000_000,
      }),
    ).toBeUndefined();
  });

  it('gives a single file the turn budget on a large-window model', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [600_000],
        req: makeConfigReq(),
        maxContextTokens: 1_000_000,
      }),
    ).toEqual([500_000]);
  });

  it('splits the turn budget so a small file stays whole and the large ones share the rest', () => {
    const limits = allocateFileTokenLimits({
      tokenCounts: [400_000, 10_000, 400_000],
      req: makeConfigReq(),
      maxContextTokens: 1_000_000,
    });

    expect(limits).toEqual([245_000, 10_000, 245_000]);
  });

  it('never gives a file less than the legacy limit when the legacy total fits the ceiling', () => {
    /* 128k window: half is 64k, but the old 100k per file fits under the 90% ceiling. */
    expect(
      allocateFileTokenLimits({
        tokenCounts: [200_000],
        req: makeConfigReq(),
        maxContextTokens: 128_000,
      }),
    ).toEqual([100_000]);
  });

  it('caps the turn at the ceiling share of the window, minus the per-file marker reserve', () => {
    const limits = allocateFileTokenLimits({
      tokenCounts: [140_000, 140_000, 140_000],
      req: makeConfigReq(),
      maxContextTokens: 320_000,
    });

    const total = (limits ?? []).reduce((sum, limit) => sum + limit, 0);
    expect(total).toBeLessThanOrEqual(320_000 * 0.9 - 3 * FILE_CONTEXT_OVERHEAD_TOKENS);
    expect(new Set(limits)).toEqual(new Set([limits?.[0]]));
  });

  it('honors a configured ratio and ceiling, and ratio 0 keeps the legacy limit inside the ceiling', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [600_000],
        req: makeConfigReq({ fileTokenContextRatio: 0.25 }),
        maxContextTokens: 1_000_000,
      }),
    ).toEqual([250_000]);
    expect(
      allocateFileTokenLimits({
        tokenCounts: [600_000],
        req: makeConfigReq({ fileTokenContextRatio: 0 }),
        maxContextTokens: 1_000_000,
      }),
    ).toEqual([100_000]);
    expect(
      allocateFileTokenLimits({
        tokenCounts: [100_000, 100_000],
        req: makeConfigReq({ fileTokenContextRatio: 0, fileTokenContextCeiling: 0.1 }),
        maxContextTokens: 1_000_000,
      }),
    ).toEqual([50_000 - FILE_CONTEXT_OVERHEAD_TOKENS, 50_000 - FILE_CONTEXT_OVERHEAD_TOKENS]);
  });

  it('keeps an explicit fileTokenLimit as the per-file cap, still inside the turn ceiling', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [600_000],
        req: makeConfigReq({}, { fileTokenLimit: 2_000 }),
        maxContextTokens: 1_000_000,
      }),
    ).toEqual([2_000]);
    /* A hand-set 300k on a 249k model no longer overflows the window. */
    const limits = allocateFileTokenLimits({
      tokenCounts: [300_000],
      req: makeConfigReq({ fileTokenLimit: 300_000 }),
      maxContextTokens: 249_000,
    });
    expect(limits?.[0]).toBeLessThanOrEqual(249_000 * 0.9);
  });

  it('never cuts shared text below the legacy limit because a smaller agent shares the graph', () => {
    /* A handoff whose model is outside the map runs on 30,400 tokens; on main the primary
     * still read 100k of a 300k paste, and that agent's window used to cut it to 27,232. */
    expect(
      allocateFileTokenLimits({
        tokenCounts: [300_000],
        req: makeConfigReq(),
        maxContextTokens: 1_000_000,
        recipientContextTokens: 30_400,
      }),
    ).toEqual([100_000]);
  });

  it("keeps the smaller agent's share when it is above the legacy limit", () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [600_000],
        req: makeConfigReq(),
        maxContextTokens: 1_000_000,
        recipientContextTokens: 400_000,
      }),
    ).toEqual([200_000]);
  });

  it('still caps the shared text at what the primary window holds', () => {
    const limits = allocateFileTokenLimits({
      tokenCounts: [200_000, 200_000],
      req: makeConfigReq(),
      maxContextTokens: 128_000,
      recipientContextTokens: 30_400,
    });
    const total = (limits ?? []).reduce((sum, limit) => sum + limit, 0);
    expect(total).toBeLessThanOrEqual(128_000 * 0.9 - 2 * FILE_CONTEXT_OVERHEAD_TOKENS);
  });

  it('sizes for the recipient window alone when the primary reports none', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [300_000],
        req: makeConfigReq(),
        recipientContextTokens: 1_000_000,
      }),
    ).toEqual([300_000]);
  });

  it('leaves the measured prompt, the pruner headroom and the markers outside the files', () => {
    const limits = allocateFileTokenLimits({
      tokenCounts: [200_000, 200_000],
      req: makeConfigReq(),
      maxContextTokens: 128_000,
      reservedTokens: 40_000,
    });

    const total = (limits ?? []).reduce((sum, limit) => sum + limit, 0);
    expect(total).toBe(
      Math.floor(128_000 * (1 - DEFAULT_RESERVE_RATIO)) - 40_000 - 2 * FILE_CONTEXT_OVERHEAD_TOKENS,
    );
  });

  it('leaves the unmeasured-context margin out only when the files would be cut', () => {
    const shape = { req: makeConfigReq(), maxContextTokens: 128_000, reservedTokens: 40_000 };
    const cut = allocateFileTokenLimits({
      ...shape,
      tokenCounts: [200_000, 200_000],
      unmeasuredTokens: 12_800,
    });
    const total = (cut ?? []).reduce((sum, limit) => sum + limit, 0);
    expect(total).toBe(
      Math.floor(128_000 * (1 - DEFAULT_RESERVE_RATIO)) -
        40_000 -
        12_800 -
        2 * FILE_CONTEXT_OVERHEAD_TOKENS,
    );

    expect(
      allocateFileTokenLimits({
        ...shape,
        tokenCounts: [20_000, 30_000],
        unmeasuredTokens: 12_800,
      }),
    ).toEqual([20_000, 30_000]);
  });

  it('splits one budget with the peer attachments and returns only its own limits', () => {
    const shape = { req: makeConfigReq(), maxContextTokens: 128_000, reservedTokens: 40_000 };
    const joint = allocateFileTokenLimits({ ...shape, tokenCounts: [200_000, 200_000] });
    const own = allocateFileTokenLimits({
      ...shape,
      tokenCounts: [200_000],
      peerTokenCounts: [200_000],
    });

    expect(own).toEqual([joint?.[0]]);
    expect(allocateFileTokenLimits({ ...shape, tokenCounts: [200_000] })?.[0]).toBeGreaterThan(
      own?.[0] ?? 0,
    );
  });

  it('gives files nothing, never a negative limit, when the prompt alone fills the window', () => {
    expect(
      allocateFileTokenLimits({
        tokenCounts: [50_000],
        req: makeConfigReq(),
        maxContextTokens: 128_000,
        reservedTokens: 130_000,
      }),
    ).toEqual([0]);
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

describe('turn budget against the real pruner', () => {
  /** About four characters per token, the same estimate for the files and the pruner. */
  const charTokens = (text: string) => Math.ceil(text.length / 4);
  const tokenCounter = (message: BaseMessage): number =>
    charTokens(typeof message.content === 'string' ? message.content : '');
  const makeFile = (name: string, tokens: number) =>
    ({
      filename: name,
      source: FileSources.text,
      text: `${name} `.padEnd(tokens * 4, 'x'),
    }) as IMongoFile;

  async function pruneTurn(files: IMongoFile[], maxContextTokens: number) {
    const fileContext = await extractFileContext({
      attachments: files,
      req: { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest,
      tokenCountFn: charTokens,
      maxContextTokens,
    });
    const messages: BaseMessage[] = [
      new HumanMessage(`${fileContext ?? ''}\n\nSummarize every attached file.`),
    ];
    const { context } = createPruneMessages({
      startIndex: messages.length,
      tokenCounter,
      maxTokens: maxContextTokens,
      indexTokenCountMap: { '0': tokenCounter(messages[0]) },
      getInstructionTokens: () => 2_000,
    })({ messages });
    return { fileContext: fileContext ?? '', context };
  }

  const expectEveryFileMarked = (fileContext: string, files: IMongoFile[]) => {
    const markers = fileContext.match(/\[Attachment truncated: "[^"]+"/g) ?? [];
    expect(markers).toEqual(files.map((file) => `[Attachment truncated: "${file.filename}"`));
  };

  it('keeps the user turn when three 140k-token files meet a 320k window', async () => {
    const files = ['a.txt', 'b.txt', 'c.txt'].map((name) => makeFile(name, 140_000));

    const { fileContext, context } = await pruneTurn(files, 320_000);

    expect(context).toHaveLength(1);
    expect(context[0].content).toContain('Summarize every attached file.');
    expectEveryFileMarked(fileContext, files);
  });

  it('keeps the user turn when two 124k-token files meet a 249k window', async () => {
    const files = ['first.txt', 'second.txt'].map((name) => makeFile(name, 124_000));

    const { fileContext, context } = await pruneTurn(files, 249_000);

    expect(context).toHaveLength(1);
    expect(context[0].content).toContain('Summarize every attached file.');
    expectEveryFileMarked(fileContext, files);
  });
});

describe('resolveRecipientContextWindow', () => {
  it('sizes shared text for the smallest window among the agents that receive it', () => {
    expect(resolveRecipientContextWindow([1_000_000, undefined, 180_000, 400_000])).toBe(180_000);
  });

  it('ignores unknown or invalid windows, and is undefined when none is known', () => {
    expect(resolveRecipientContextWindow([0, -1, Number.NaN, 250_000])).toBe(250_000);
    expect(resolveRecipientContextWindow([undefined, null])).toBeUndefined();
    expect(resolveRecipientContextWindow([])).toBeUndefined();
  });
});
