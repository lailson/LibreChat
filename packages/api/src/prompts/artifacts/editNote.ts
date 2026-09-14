import dedent from 'dedent';

/**
 * Model-facing note appended to an assistant message whose artifact (canvas)
 * content was manually edited by the user in the editor. It is injected only
 * into the prompt sent to the model — never persisted to the message text nor
 * rendered in the chat UI — so the model understands the displayed content
 * reflects the user's edits rather than its own original output.
 */
export const ARTIFACT_USER_EDIT_NOTE: string = dedent`[System note: The user manually edited the content of the artifact (canvas) shown above directly in the editor. The version above reflects the user's edits, not your original output. Treat it as the current source of truth.]`;
