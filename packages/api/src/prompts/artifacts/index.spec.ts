import { ArtifactModes, EModelEndpoint } from 'librechat-data-provider';
import { generateArtifactsPrompt } from './index';

describe('generateArtifactsPrompt', () => {
  describe('CUSTOM mode', () => {
    it.each([EModelEndpoint.anthropic, EModelEndpoint.openAI])(
      'returns null for %s so the user supplies their own prompt',
      (endpoint) => {
        expect(generateArtifactsPrompt({ endpoint, artifacts: ArtifactModes.CUSTOM })).toBeNull();
      },
    );
  });

  describe('directive + canvas-alias invariants', () => {
    const prompts = [
      [
        'anthropic',
        generateArtifactsPrompt({
          endpoint: EModelEndpoint.anthropic,
          artifacts: ArtifactModes.DEFAULT,
        }),
      ],
      [
        'openAI',
        generateArtifactsPrompt({
          endpoint: EModelEndpoint.openAI,
          artifacts: ArtifactModes.DEFAULT,
        }),
      ],
    ] as const;

    it.each(prompts)('%s prompt instructs the literal :::artifact directive', (_name, prompt) => {
      expect(prompt).toContain(':::artifact{');
    });

    it.each(prompts)('%s prompt teaches that "canvas" means an artifact', (_name, prompt) => {
      expect(prompt).toContain('they mean an artifact as described here');
    });
  });

  describe('endpoint selection', () => {
    it('uses the XML <artifact_instructions> variant for anthropic', () => {
      const prompt = generateArtifactsPrompt({
        endpoint: EModelEndpoint.anthropic,
        artifacts: ArtifactModes.DEFAULT,
      });
      expect(prompt).toContain('<artifact_instructions>');
      expect(prompt).not.toContain('## Artifact Instructions');
    });

    it('uses the markdown "## Artifact Instructions" variant for non-anthropic endpoints', () => {
      const prompt = generateArtifactsPrompt({
        endpoint: EModelEndpoint.openAI,
        artifacts: ArtifactModes.DEFAULT,
      });
      expect(prompt).toContain('## Artifact Instructions');
      // rc2: fences passaram a variáveis (4+ backticks) — ver index.ts regra 7
      expect(prompt).toContain(
        'Use a backtick fence longer than any backtick fence in the artifact content',
      );
    });
  });

  describe('SHADCNUI mode', () => {
    it('appends the shadcn component instructions for anthropic', () => {
      const base = generateArtifactsPrompt({
        endpoint: EModelEndpoint.anthropic,
        artifacts: ArtifactModes.DEFAULT,
      });
      const withShadcn = generateArtifactsPrompt({
        endpoint: EModelEndpoint.anthropic,
        artifacts: ArtifactModes.SHADCNUI,
      });
      expect(withShadcn).toContain('Additional Artifact Instructions for React Components');
      expect((withShadcn as string).length).toBeGreaterThan((base as string).length);
    });
  });
});
