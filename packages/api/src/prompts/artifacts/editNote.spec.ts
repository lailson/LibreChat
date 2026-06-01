import { ARTIFACT_USER_EDIT_NOTE } from './editNote';

describe('ARTIFACT_USER_EDIT_NOTE', () => {
  it('is a non-empty model-facing note that signals a user edit', () => {
    expect(typeof ARTIFACT_USER_EDIT_NOTE).toBe('string');
    expect(ARTIFACT_USER_EDIT_NOTE.length).toBeGreaterThan(0);
    expect(ARTIFACT_USER_EDIT_NOTE.toLowerCase()).toContain('user');
    expect(ARTIFACT_USER_EDIT_NOTE.toLowerCase()).toContain('edited');
  });

  it('is re-exported from the artifacts prompt barrel', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ARTIFACT_USER_EDIT_NOTE: fromBarrel } = require('./index');
    expect(fromBarrel).toBe(ARTIFACT_USER_EDIT_NOTE);
  });
});
