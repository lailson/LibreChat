const { EModelEndpoint, ArtifactModes } = require('librechat-data-provider');
const { ARTIFACT_START } = require('~/server/services/Artifacts/update');
const generateArtifactsPrompt = require('./artifacts');

describe('legacy generateArtifactsPrompt (Assistants path)', () => {
  it.each([EModelEndpoint.anthropic, EModelEndpoint.openAI])(
    'returns null in CUSTOM mode for %s',
    (endpoint) => {
      expect(generateArtifactsPrompt({ endpoint, artifacts: ArtifactModes.CUSTOM })).toBeNull();
    },
  );

  describe.each([
    ['anthropic', EModelEndpoint.anthropic, '<artifact_instructions>'],
    ['openAI', EModelEndpoint.openAI, '## Artifact Instructions'],
  ])('%s default prompt', (_name, endpoint, instructionsMarker) => {
    const prompt = generateArtifactsPrompt({ endpoint, artifacts: ArtifactModes.DEFAULT });

    it('instructs the model to emit the exact token the backend parses', () => {
      expect(prompt).toContain(`${ARTIFACT_START}{`);
    });

    it('teaches that "canvas" means an artifact', () => {
      expect(prompt).toContain('they mean an artifact as described here');
    });

    it('selects the correct instructions format for the endpoint', () => {
      expect(prompt).toContain(instructionsMarker);
    });
  });

  it('appends the shadcn instructions in SHADCNUI mode', () => {
    const prompt = generateArtifactsPrompt({
      endpoint: EModelEndpoint.anthropic,
      artifacts: ArtifactModes.SHADCNUI,
    });
    expect(prompt).toContain('Additional Artifact Instructions for React Components');
  });
});
