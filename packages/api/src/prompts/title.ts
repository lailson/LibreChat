import dedent from 'dedent';

/**
 * App-owned fallback prompt for conversation title generation.
 *
 * Used when no `titlePrompt` is configured for the endpoint in `librechat.yaml`.
 * The `{convo}` placeholder is filled with the rendered conversation transcript by
 * `@librechat/agents`' title runnables (completion and structured methods alike).
 */
export const DEFAULT_TITLE_PROMPT: string = dedent`
  Write a concise title for the conversation below, in its dominant language. Use 5 words or fewer, title case, and no punctuation or quotation marks. Respond with the title only.

  Conversation:
  {convo}
`;
