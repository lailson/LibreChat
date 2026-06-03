import { packRounds } from './regenerateTitle';
import type { TitleRound } from './regenerateTitle';

const rounds: TitleRound[] = [
  { user: 'q1', assistant: 'a1' },
  { user: 'q2', assistant: 'a2' },
];

describe('packRounds', () => {
  describe('without a configured titlePromptTemplate', () => {
    it('packs the full interleaved transcript into a single {input} slot', () => {
      expect(packRounds(rounds)).toEqual({
        inputText: 'User: q1\nAI: a1\n\nUser: q2\nAI: a2',
        contentParts: [],
        titlePromptTemplate: '{input}',
      });
    });

    it('renders a single round without a trailing separator', () => {
      expect(packRounds([{ user: 'q1', assistant: 'a1' }])).toEqual({
        inputText: 'User: q1\nAI: a1',
        contentParts: [],
        titlePromptTemplate: '{input}',
      });
    });
  });

  describe('with a configured titlePromptTemplate', () => {
    it('buckets user turns into {input} and assistant turns into {output}, passing the template through', () => {
      expect(packRounds(rounds, 'Custom: {input} / {output}')).toEqual({
        inputText: 'q1\nq2',
        contentParts: [{ type: 'text', text: 'a1\na2' }],
        titlePromptTemplate: 'Custom: {input} / {output}',
      });
    });
  });
});
