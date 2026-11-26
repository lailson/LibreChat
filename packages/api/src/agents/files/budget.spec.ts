import { FileSources } from 'librechat-data-provider';
import { createPruneMessages } from '@librechat/agents';
import { HumanMessage } from '@langchain/core/messages';
import type { BaseMessage } from '@langchain/core/messages';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import {
  resolveFileContextBudget,
  MAX_RESPONSE_RESERVE_SHARE,
  DEFAULT_RESPONSE_RESERVE_TOKENS,
} from './budget';
import { extractFileContext } from '~/files/context';

const countChars = (text: string) => text.length;

describe('resolveFileContextBudget', () => {
  it('sizes the shared text for the primary agent and passes the smallest other window apart', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 1_000_000,
      agent: { maxContextTokens: 1_000_000 },
      agents: [{ maxContextTokens: 30_400 }, { maxContextTokens: 180_000 }, {}],
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 1_000_000, recipientContextTokens: 30_400 });
  });

  it("falls back to the primary agent's own window when the client has none", async () => {
    const budget = await resolveFileContextBudget({
      agent: { maxContextTokens: 200_000 },
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 200_000, recipientContextTokens: undefined });
  });
});

describe('resolveFileContextBudget reserve', () => {
  const instructions = 'i'.repeat(4_000);
  const toolDefinitions = [{ name: 'lookup', description: 'd'.repeat(2_000), parameters: {} }];
  const toolTokens = JSON.stringify(toolDefinitions).length;

  it('reserves the instructions, the tool schemas, the typed text and the reply', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 128_000,
      agent: {
        maxContextTokens: 128_000,
        instructions,
        additional_instructions: 'extra',
        toolDefinitions,
        maxOutputTokens: 8_000,
      },
      text: 'Summarize.',
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(4_000 + 5 + toolTokens + 'Summarize.'.length + 8_000);
  });

  it('reserves no reply when the window already leaves the output tokens out', async () => {
    /* initializeAgent derives the default window from the base, which excludes the reply. */
    const budget = await resolveFileContextBudget({
      maxContextTokens: 114_000,
      agent: { maxContextTokens: 114_000, baseContextTokens: 120_000, maxOutputTokens: 8_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(0);
  });

  it('reserves only the part of the reply a hand-set window does not leave out', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 125_000,
      agent: { maxContextTokens: 125_000, baseContextTokens: 120_000, maxOutputTokens: 8_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(5_000);
  });

  it('reserves a fixed reply share when the output limit is unknown', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 128_000,
      agent: { maxContextTokens: 128_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(DEFAULT_RESPONSE_RESERVE_TOKENS);
  });

  it('keeps the fixed reply share to a quarter of a small window', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 4_096,
      agent: { maxContextTokens: 4_096 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(4_096 * MAX_RESPONSE_RESERVE_SHARE);
  });
});

describe('a 128k agent with 20k of instructions and 10k of tools against the real pruner', () => {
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

  it('keeps the user turn with two large attachments', async () => {
    const instructions = 'i'.repeat(20_000 * 4);
    const toolDefinitions = [
      { name: 'mcp_search', description: 'd'.repeat(10_000 * 4 - 56), parameters: {} },
    ];
    const typed = 'Compare both attached files.';
    const agent = { maxContextTokens: 128_000, instructions, toolDefinitions };
    const files = ['first.txt', 'second.txt'].map((name) => makeFile(name, 120_000));

    const budget = await resolveFileContextBudget({
      agent,
      maxContextTokens: agent.maxContextTokens,
      text: typed,
      tokenCountFn: charTokens,
    });
    const fileContext = await extractFileContext({
      attachments: files,
      req: { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest,
      tokenCountFn: charTokens,
      ...budget,
    });
    const messages: BaseMessage[] = [new HumanMessage(`${fileContext ?? ''}\n\n${typed}`)];
    const instructionTokens =
      charTokens(instructions) + charTokens(JSON.stringify(toolDefinitions));
    expect(instructionTokens).toBeGreaterThanOrEqual(30_000);

    const { context } = createPruneMessages({
      startIndex: messages.length,
      tokenCounter,
      maxTokens: agent.maxContextTokens,
      indexTokenCountMap: { '0': tokenCounter(messages[0]) },
      getInstructionTokens: () => instructionTokens,
    })({ messages });

    expect(context).toHaveLength(1);
    expect(context[0].content).toContain(typed);
    expect(fileContext).toContain('[Attachment truncated: "first.txt"');
    expect(fileContext).toContain('[Attachment truncated: "second.txt"');
  });
});
