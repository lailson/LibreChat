# fork-audit — 2026-10-11T00:48:06.350Z

- base: `9e74cc0e57b395926122bd4062c1fcedc48ed465` · target: `e8f3be086`
- pre-merge: `f31203835` · post-merge: `HEAD`
- escopo: `total` — 3935 arquivo(s) no manifest

## Tier A — contratos violados: 0

## Tier B — perda de conteúdo do fork: 507 arquivo(s) (3510 com conteúdo do fork conferido)

- `client/src/components/SidePanel/Agents/Tools/ToolsSection.tsx` — **150** perdida(s), permitidas 0 (bloco 142, costura 8)
    - `Label,`
    - `Switch,`
    - `OGDialog,`
    - `HoverCard,`
    - `HoverCardPortal,`
    - `HoverCardContent,`
    - `OGDialogTemplate,`
    - `useToastContext,`
    - _… e mais 142_

- `AGENTS.md` — **140** perdida(s), permitidas 0 (bloco 140, costura 0)
    - `# LibreChat`
    - `## Project Overview`
    - `LibreChat is a monorepo with the following key workspaces:`
    - `| Workspace                 | Language         | Side     | Dependency                                                  …`
    - `| ------------------------- | ---------------- | -------- | ------------------------------------------------------------…`
    - `| `/api`                    | JS (legacy)      | Backend  | `packages/api`, `packages/data-schemas`, `packages/data-prov…`
    - `| `/packages/api`           | **TypeScript**   | Backend  | `packages/data-schemas`, `packages/data-provider`           …`
    - `| `/packages/data-schemas`  | TypeScript       | Backend  | `packages/data-provider`                                    …`
    - _… e mais 132_

- `packages/data-provider/src/types/assistants.ts` — **131** perdida(s), permitidas 0 (bloco 127, costura 4)
    - `export {`
    - `STATEFUL_CODE_ENVIRONMENTS,`
    - `resolveStatefulCodeEnvironment,`
    - `resolveAllowedStatefulCodeEnvironments,`
    - `} from '../stateful-code';`
    - `export type { StatefulCodeEnvironment } from '../stateful-code';`
    - `* If true (and the `run_in_background` capability is enabled), the tool's`
    - `* schema gains a `run_in_background` boolean so the model can dispatch the`
    - _… e mais 123_

- `api/server/services/Files/Code/process.js` — **116** perdida(s), permitidas 0 (bloco 91, costura 25)
    - `const unknownText = detectedType == null ? extractCodeArtifactRawText(buffer, 'utf8-text') : null;`
    - `const mimeType = unknownText != null ? 'text/plain' : (detectedMimeType ?? fallbackType);`
    - `const category = unknownText != null ? 'utf8-text' : classifyCodeArtifact(leafName, mimeType);`
    - `const content = unknownText ?? extractCodeArtifactRawText(buffer, category);`
    - `const extractedText = await extractCodeArtifactInspectionText(`
    - `* @param {Buffer} [params.preparedBuffer] - Bytes downloaded during a`
    - `*   no-write content inspection preflight.`
    - `* @param {boolean} [params.downloadFallback] - Return the bounded download`
    - _… e mais 108_

- `e2e/specs/mock/tool-approvals.spec.ts` — **95** perdida(s), permitidas 0 (bloco 92, costura 3)
    - `import type { Locator, Page, Request, Route } from '@playwright/test';`
    - `import type { AgentDetail } from './agents.helpers';`
    - `import { cleanupAgent, openAgentBuilder, uniqueAgentName } from './agents.helpers';`
    - `MOCK_ENDPOINTS,`
    - `NEW_CHAT_PATH,`
    - `fetchJson,`
    - `getAccessToken,`
    - `messagesView,`
    - _… e mais 87_

- `api/server/services/Files/images/encode.spec.js` — **92** perdida(s), permitidas 0 (bloco 88, costura 4)
    - `const { Readable } = require('stream');`
    - `const mockRunGuardedEncode = jest.fn((_bytes, task) => task());`
    - `jest.mock('axios');`
    - `jest.mock('@librechat/api', () => ({`
    - `logAxiosError: jest.fn(({ message }) => message),`
    - `validateImage: jest.fn().mockResolvedValue({ isValid: true }),`
    - `runGuardedEncode: (...args) => mockRunGuardedEncode(...args),`
    - `}));`
    - _… e mais 84_

- `api/server/services/Files/Code/process.spec.js` — **81** perdida(s), permitidas 0 (bloco 79, costura 2)
    - `/* Sandbox destination assignment, mirrored the same way the identity`
    - `* helpers above are. The real policy — directory-prefix conflicts, the`
    - `* byte cap, flattening, the hashed suffix — lives in`
    - `* `packages/api/src/files/code/destinations.ts` under its own`
    - `* `destinations.spec.ts`; these stubs carry just enough of its shape`
    - `* (an identity-derived suffix, shared-then-newest ordering) for the`
    - `* `primeFiles` tests to assert that it is wired to `name` and to the tool`
    - `* context at all. The suffix here is the raw identity rather than a`
    - _… e mais 73_

- `client/src/components/Nav/Favorites/tests/FavoritesList.spec.tsx` — **77** perdida(s), permitidas 0 (bloco 67, costura 10)
    - `const mockUseGetEndpointsQuery = jest.fn(`
    - `(): { data?: Record<string, unknown>; isLoading?: boolean } => ({`
    - `data: { [EModelEndpoint.agents]: { order: 0 } },`
    - `mockUseAgentsMapContext.mockImplementation(() => ({}));`
    - `mockUseGetEndpointsQuery.mockImplementation(() => ({`
    - `data: { [EModelEndpoint.agents]: { order: 0 } },`
    - `describe('memoization', () => {`
    - `it('does not re-run when the parent re-renders with stable props (insulated from streaming)', () => {`
    - _… e mais 69_

- `client/src/components/Chat/Input/AskUserQuestionPopover.tsx` — **61** perdida(s), permitidas 0 (bloco 57, costura 4)
    - `* free-form answer box. Collapse (chevron) hides the popover but keeps`
    - `* answer mode live via the chat card; × dismisses it entirely. Pure`
    - `* rendering off {@link useAskAnswerMode}; disappears the moment an answer`
    - `* submits from any surface, and locks while one is in flight.`
    - `<div className="flex items-center">`
    - `<button`
    - `type="button"`
    - `aria-label={localize('com_ui_collapse')}`
    - _… e mais 53_

- `client/src/components/SidePanel/Agents/Tools/__tests__/ToolsSection.spec.tsx` — **58** perdida(s), permitidas 0 (bloco 50, costura 8)
    - `describe('use all skills toggle', () => {`
    - `const enableSwitch = () => screen.getByRole('switch', { name: 'com_ui_skills_enable' });`
    - `const useAllSwitch = () => screen.getByRole('switch', { name: 'com_ui_skills_use_all' });`
    - `test('renders both controls off inside the Skills section by default', () => {`
    - `expect(screen.getByText('com_ui_skills_enable')).toBeInTheDocument();`
    - `expect(screen.getByText('com_ui_skills_enable_hint')).toBeInTheDocument();`
    - `expect(screen.getByText('com_ui_skills_use_all')).toBeInTheDocument();`
    - `expect(screen.getByText('com_ui_skills_use_all_hint')).toBeInTheDocument();`
    - _… e mais 50_

- `client/src/hooks/Input/useAskAnswerMode.ts` — **51** perdida(s), permitidas 0 (bloco 47, costura 4)
    - `import { getAskAnswerDraftId } from '~/utils';`
    - `import store from '~/store';`
    - `/** Dismissed action ids — recoil so every consumer reacts. */`
    - `const dismissedAskActionsAtom = atom<string[]>({`
    - `key: 'askAnswerModeDismissedActions',`
    - `default: [],`
    - `/** Collapsed action ids: popover chrome hidden, answer mode still live. */`
    - `const collapsedAskActionsAtom = atom<string[]>({`
    - _… e mais 43_

- `.github/workflows/gitnexus-deploy.yml` — **49** perdida(s), permitidas 0 (bloco 45, costura 4)
    - `#     1. Resolves latest successful index runs for main, dev, and every`
    - `#        open PR that already has an index artifact (contributor-gated`
    - `#        upstream by the index workflow's author_association check)`
    - `#     4. Removes any stale folders on the droplet for PRs that closed`
    - `#        (even though gitnexus-cleanup-pr.yml also handles that path,`
    - `#        this is a safety net in case the close event was missed)`
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - _… e mais 41_

- `client/src/components/Chat/Messages/MessagesView.tsx` — **42** perdida(s), permitidas 0 (bloco 39, costura 3)
    - `const intersectionThreshold = 0.85;`
    - `const visibilityDebounceRate = 150;`
    - `/**`
    - `* Owns the messages-end IntersectionObserver and the button visibility state,`
    - `* so scroll-position flips re-render only this component instead of the whole`
    - `* message tree host. Intersection is reported up through `onNearBottomChange``
    - `* for the resize-follow logic in `useMessageScrolling`.`
    - `*/`
    - _… e mais 34_

- `packages/data-schemas/src/methods/insights.ts` — **42** perdida(s), permitidas 0 (bloco 23, costura 19)
    - `type DailyUsers = {`
    - `date: string;`
    - `users: number;`
    - `type UserMessageTotals = {`
    - `messages: number;`
    - `type RecentConversation = {`
    - `conversationId: string;`
    - `date: Date;`
    - _… e mais 34_

- `client/src/components/Artifacts/DownloadArtifact.tsx` — **41** perdida(s), permitidas 0 (bloco 40, costura 1)
    - `import {`
    - `useAttachmentLink,`
    - `isLocallyStoredSource,`
    - `} from '~/components/Chat/Messages/Content/Parts/LogLink';`
    - `/* Office artifacts (pptx/xlsx/docx) render a server-generated HTML`
    - `* preview in `content`, not the binary file — serializing that blob`
    - `* would download the preview instead of the original. Fetch the real`
    - `* file through the same path the inline card uses. Source-code and`
    - _… e mais 33_

- `client/src/components/SidePanel/Agents/Tools/MarketplaceSidebar.tsx` — **39** perdida(s), permitidas 0 (bloco 37, costura 2)
    - `<SidebarItem`
    - `icon={<LayoutGrid className="size-4" />}`
    - `label={localize('com_ui_all_proper')}`
    - `active={activeKind === 'all' && activeView === 'marketplace'}`
    - `onClick={() => {`
    - `<SidebarItem`
    - `icon={<ListFilter className="size-4" />}`
    - `label={localize('com_ui_tools_kind_official')}`
    - _… e mais 31_

- `client/src/components/Nav/Favorites/FavoritesList.tsx` — **36** perdida(s), permitidas 0 (bloco 29, costura 7)
    - `const status = (error as { response?: { status?: number } }).response?.status;`
    - `return status === 404 || status === 403;`
    - `return false;`
    - `/**`
    - `* HTML5 drag needs a hover-capable pointer. Connecting the drag source on touch would`
    - `* stamp `draggable="true"` on this wrapper, and iOS Safari hands a touch on a draggable`
    - `* element to the drag recognizer instead of synthesizing a click, so the row underneath`
    - `* only selects on the second tap.`
    - _… e mais 28_

- `packages/data-schemas/src/methods/agent.ts` — **36** perdida(s), permitidas 0 (bloco 33, costura 3)
    - `/** Builds an atomic update that prunes deleted IDs without discarding surviving edge members. */`
    - `function createEdgeCleanupPipeline(agentIds: string[]): PipelineStage[] {`
    - `const cleanEndpoint = (endpoint: string) => ({`
    - `$cond: [`
    - `{ $isArray: endpoint },`
    - `$filter: {`
    - `input: endpoint,`
    - `as: 'agentId',`
    - _… e mais 28_

- `client/src/components/Conversations/__tests__/PinnedSection.spec.tsx` — **35** perdida(s), permitidas 0 (bloco 31, costura 4)
    - `const pinnedConvo = {`
    - `conversationId: 'pinned-1',`
    - `title: 'Pinned Chat',`
    - `pinned: true,`
    - `endpoint: 'openAI',`
    - `createdAt: new Date().toISOString(),`
    - `updatedAt: new Date().toISOString(),`
    - `} as TConversation;`
    - _… e mais 27_

- `client/src/components/Messages/Content/Error.tsx` — **35** perdida(s), permitidas 0 (bloco 29, costura 6)
    - `import {`
    - `ErrorTypes,`
    - `alternateName,`
    - `ViolationTypes,`
    - `parseLangChainErrorCode,`
    - `stripLangChainTroubleshootingUrl,`
    - `} from 'librechat-data-provider';`
    - `/**`
    - _… e mais 27_

- `packages/api/src/agents/checkpointer.ts` — **35** perdida(s), permitidas 0 (bloco 28, costura 7)
    - `/** Default approval window and checkpoint TTL: 24h. */`
    - `export const DEFAULT_CHECKPOINT_TTL_SECONDS = 86400;`
    - `const DEFAULT_CHECKPOINT_COLLECTION = 'agent_checkpoints';`
    - `const DEFAULT_CHECKPOINT_WRITES_COLLECTION = 'agent_checkpoint_writes';`
    - `/** Checkpointer settings with all defaults applied. */`
    - `export interface ResolvedCheckpointerConfig {`
    - `type: 'mongo' | 'memory';`
    - `/** Approval window / TTL in seconds. */`
    - _… e mais 27_

- `client/src/hooks/Chat/useSteering.ts` — **34** perdida(s), permitidas 0 (bloco 30, costura 4)
    - `message?.isCreatedByUser === false && typeof message.messageId === 'string'`
    - `? message.messageId`
    - `: undefined;`
    - `const parentMessageId = liveMessageState?.parentMessageId;`
    - `/** The active epoch is the authority-transfer fence. During startup an`
    - `* existing branch tail may already be visible while no generation owns`
    - `* it yet, so keep those turns local until the epoch is concrete. */`
    - `/** Consumes the composer's autosaved draft once its text has been taken into`
    - _… e mais 26_

- `.env.example` — **32** perdida(s), permitidas 0 (bloco 32, costura 0)
    - `# --- Rate limiting & bans --------------------------------------------------`
    - `# Two axes: per-IP gates (pre-auth: register/login; optional for messages) and`
    - `# per-user gates (post-auth). Violations accrue a score; when score hits`
    - `# BAN_INTERVAL the actor is banned for BAN_DURATION (only if BAN_VIOLATIONS=true).`
    - `# Per-IP limits are wrong-shaped for any deployment where users share egress IPs`
    - `# (corporate NAT, school Wi-Fi, conference venue, mobile carrier). Lean on`
    - `# per-user limits past the auth boundary; over-provision the pre-auth ones.`
    - `# Env                       | 10 users | 50 users | 100 users | 500 users | EVENT (300+ on 1 NAT)`
    - _… e mais 24_

- `client/src/components/Chat/Messages/Content/AskUserQuestion.tsx` — **31** perdida(s), permitidas 0 (bloco 28, costura 3)
    - `* takes over when the popover is collapsed (answer mode stays live; the`
    - `* chevron re-expands it) or dismissed (and in contexts without a`
    - `* ChatContext, where the popover can't exist).`
    - `<div className="flex shrink-0 items-center">`
    - `<button`
    - `type="button"`
    - `aria-label={localize('com_ui_expand')}`
    - `className="rounded p-1 text-text-secondary hover:bg-surface-hover"`
    - _… e mais 23_

- `client/src/components/Chat/Messages/Content/Wakeup.tsx` — **31** perdida(s), permitidas 0 (bloco 28, costura 3)
    - `const title =`
    - `kind === 'subagent'`
    - `? (task.subagentType ?? '')`
    - `: getToolDisplayLabel(task.toolName ?? '', localize, mcpServerNames);`
    - `return localize(`
    - `display.tasks[0]?.status === 'error'`
    - `? 'com_ui_wakeup_task_errored'`
    - `: 'com_ui_wakeup_task_finished',`
    - _… e mais 23_

- `client/src/hooks/Input/useAskAnswerMode.spec.ts` — **31** perdida(s), permitidas 0 (bloco 27, costura 4)
    - `jest.mock('~/utils', () => ({ getAskAnswerDraftId: (id: string) => `draft-${id}` }));`
    - `jest.mock('recoil', () => ({`
    - `atom: (cfg: unknown) => cfg,`
    - `useRecoilState: (state: { key?: string }) => {`
    - `if (state.key === 'askAnswerModeSelection') {`
    - `return [null, mockSetSelected];`
    - `if (state.key === 'askAnswerModeChecked') {`
    - `return [[], mockSetChecked];`
    - _… e mais 23_

- `api/server/controllers/agents/client.js` — **30** perdida(s), permitidas 0 (bloco 19, costura 11)
    - `MAX_AGENT_EVENT_ACTOR_ENCODING_LENGTH,`
    - `MAX_AGENT_EVENT_ACTOR_SUMMARY_LENGTH,`
    - `} = require('@librechat/data-schemas');`
    - `typeof summary.text !== 'string' ||`
    - `summary.text.length === 0 ||`
    - `summary.text.length > MAX_AGENT_EVENT_ACTOR_SUMMARY_LENGTH ||`
    - `!Number.isFinite(summary.tokenCount) ||`
    - `summary.tokenCount < 0`
    - _… e mais 22_

- `client/src/components/Chat/Input/PendingSteerChips.tsx` — **29** perdida(s), permitidas 0 (bloco 25, costura 4)
    - `const actionPendingRef = useRef(false);`
    - `const [actionPending, setActionPending] = useState(false);`
    - `/** A recovered item has a replayable parked source. Edit/remove must first`
    - `* cancel that source by receipt; local-only rows settle synchronously through`
    - `* the same control. The ref closes the pre-render double-click window. */`
    - `// The steering hook reports request failures and leaves the row in`
    - `// place. Keep this guard for test/custom control implementations.`
    - `if (!discarded) {`
    - _… e mais 21_

- `packages/api/src/agents/background.ts` — **28** perdida(s), permitidas 0 (bloco 19, costura 9)
    - `}) => Promise<`
    - `| { status: 'acquired' | 'not_found' | 'not_ready' }`
    - `| { status: 'claimed'; claim?: { kind: 'manual' | 'wakeup'; claimId: string } }`
    - `>;`
    - `if (task.liveArtifactPollRequired === true) {`
    - `/** The poll is executing inside the still-unfinished dispatch`
    - `* generation, so waiting for the durable row would require`
    - `* that generation to end before it can obey its mandatory`
    - _… e mais 20_

- `packages/api/src/agents/handlers.ts` — **28** perdida(s), permitidas 0 (bloco 17, costura 11)
    - `/* Models often stringify nested JSON (JSON-in-JSON) instead of passing a`
    - `real array/object, which would otherwise fail validation and cost a retry`
    - `round-trip. Parse a JSON string back to its value; leave non-strings and`
    - `unparseable strings untouched so the explicit errors below still fire. */`
    - `function coerceJsonValue(value: unknown): unknown {`
    - `if (typeof value !== 'string') {`
    - `* True for the errors a sandbox raises about the requested PATH, and only`
    - `* those. Deliberately narrower than {@link isSandboxMissingFileError}: that`
    - _… e mais 20_

- `client/src/components/Chat/Input/QuoteButton.tsx` — **27** perdida(s), permitidas 0 (bloco 26, costura 1)
    - `* Whether the selection is still on screen, judged against the window`
    - `* intersected with every ancestor that clips it, on both axes. Text slipping`
    - `* under the chat header or sideways out of a table is invisible even though its`
    - `* un-clipped rect is still inside the window, and checking the window alone`
    - `* would leave the popup floating over unrelated UI.`
    - `const isAnchorVisible = (anchor: Anchor, clippers: HTMLElement[]): boolean => {`
    - `let top = 0;`
    - `let bottom = window.innerHeight;`
    - _… e mais 19_

- `client/src/components/UnifiedSidebar/__tests__/ConversationsSection.spec.tsx` — **27** perdida(s), permitidas 0 (bloco 16, costura 11)
    - `mockUseFavorites.mock.calls.length +`
    - `mockUseGetConversationTags.mock.calls.length +`
    - `mockUseTitleGeneration.mock.calls.length;`
    - `* Yield a full event-loop turn inside act. The lazy BookmarkNav's Suspense commit`
    - `* lands during waitFor's polling, outside act, so its follow-up work sits in the real`
    - `* scheduler as a macrotask that a microtask-only `await act(async () => {})` misses.`
    - `// BookmarkNav is lazy-loaded; wait until it has actually rendered (its own`
    - `// data hook firing is the deterministic signal that the chunk resolved).`
    - _… e mais 19_

- `packages/data-schemas/src/methods/test-helpers.ts` — **27** perdida(s), permitidas 0 (bloco 27, costura 0)
    - `* Finds the LONGEST matching key in a tokens/values map by substring match,`
    - `* scanning in reverse so the last-defined key wins a same-length tie and an`
    - `* exact-length match returns at once.`
    - `* Mirrors @librechat/api `findMatchingPattern` (packages/api/src/utils/tokens.ts)`
    - `* — the function production injects into `createTxMethods` — in everything but`
    - `* the miss value: the real one returns `null`, this one `undefined`, because`
    - `* that is what the `TxDeps` seam is typed to accept. tx.ts tests both results`
    - `* for truthiness only (`if (matchedKey)`), so no lookup can tell them apart;`
    - _… e mais 19_

- `api/server/routes/__tests__/insights.spec.js` — **26** perdida(s), permitidas 0 (bloco 23, costura 3)
    - `jest.mock('@librechat/data-schemas', () => ({`
    - `SystemCapabilities: {`
    - `ACCESS_ADMIN: 'access:admin',`
    - `READ_INSIGHTS: 'read:insights',`
    - `checkAdmin: (req, res, next) => {`
    - `if (req.user.role !== 'ADMIN') {`
    - `return res.status(403).json({ message: 'Forbidden' });`
    - `jest.mock('~/server/middleware/roles/capabilities', () => ({`
    - _… e mais 18_

- `api/server/routes/convos.js` — **26** perdida(s), permitidas 0 (bloco 23, costura 3)
    - `const deadline = Date.now() + GENERATION_PERSISTENCE_DRAIN_TIMEOUT_MS;`
    - `while (true) {`
    - `const current = await GenerationJobManager.getJob(conversationId);`
    - `current == null ||`
    - `current.createdAt !== job.createdAt ||`
    - `current.metadata?.terminalPersistencePending !== true`
    - `if (Date.now() >= deadline) {`
    - `throw new Error(`Timed out waiting for generation persistence: ${conversationId}`);`
    - _… e mais 18_

- `client/src/components/Chat/Messages/Content/ApprovalContext.tsx` — **26** perdida(s), permitidas 0 (bloco 18, costura 8)
    - `/** Per-action submission lifecycle, surfaced to the cards so they can disable`
    - `*  controls and explain a terminal outcome. */`
    - `type ActionStatus = 'idle' | 'submitting' | 'submitted' | 'expired' | 'error';`
    - `* Ask-answer submit status keyed by `actionId`. This lives in Recoil, NOT the`
    - `* {@link ApprovalContext} React state, because the PRIMARY answer surface is`
    - `* the composer in `ChatForm` — which renders OUTSIDE `ApprovalProvider` (that`
    - `* only wraps message content). A React context read there degrades to the`
    - `* inert {@link FALLBACK}, so an in-flight lock / expired status tracked in the`
    - _… e mais 18_

- `client/src/components/Chat/Messages/Content/ActivityPhaseGroup.tsx` — **24** perdida(s), permitidas 0 (bloco 22, costura 2)
    - `import { AttachmentGroup, EmptyText } from './Parts';`
    - `import Container from './Container';`
    - `import { cn } from '~/utils';`
    - `/** Matches `EXPAND_TRANSITION` so the header, the panel, and the card chrome`
    - `*  all resolve on the same curve — three properties animating on two different`
    - `*  easings is what makes a fold read as two separate movements. */`
    - `const FOLD_EASING = 'duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none';`
    - `*  looking at. The card therefore mounts in the shape of what was there`
    - _… e mais 16_

- `client/src/components/Chat/Messages/Content/ToolCallGroup.tsx` — **24** perdida(s), permitidas 0 (bloco 22, costura 2)
    - `/** Labeled activity blocks also contain THINK parts, which yield null`
    - `*  metadata. Narrow to tool entries once: they alone drive the count, the`
    - `*  completion check, and the icon strip — passing a null-derived empty`
    - `*  name to StackedToolIcons would render a phantom generic tool icon. */`
    - `const toolMetadata = useMemo(`
    - `() => parts.map((p) => getToolMeta(p.part)).filter((m): m is ToolMeta => m != null),`
    - `*  tools — ask_user_question") with a question glyph. A group only exists`
    - `*  at count >= 2, so the plural is always grammatical. */`
    - _… e mais 16_

- `client/src/components/Messages/Content/Mermaid/Export.tsx` — **24** perdida(s), permitidas 0 (bloco 23, costura 1)
    - `const isBusy = isExportingPng;`
    - `let liveMessage = exportStatus;`
    - `if (isExportingPng) {`
    - `liveMessage = localize('com_ui_mermaid_exporting_png');`
    - `} catch {`
    - `showExportError();`
    - `} finally {`
    - `const statusItems: MenuItemProps[] = [];`
    - _… e mais 16_

- `client/src/components/Chat/Messages/Content/EditContentParts.tsx` — **23** perdida(s), permitidas 0 (bloco 19, costura 4)
    - `/** An editable part holds either a bare string or a `{ value, annotations }` object,`
    - `*  which is how the Assistants thread sync stores a response that carries file`
    - `*  citations. Both the read and the write below go through this, so an edit lands in`
    - `*  the same shape it was read from. */`
    - `const getPartValue = (part: TMessageContentParts): string | TextData => {`
    - `if (part.type === ContentTypes.TEXT) {`
    - `return part.text;`
    - `if (part.type === ContentTypes.THINK) {`
    - _… e mais 15_

- `client/src/components/Chat/Subagents/SubagentConversation.tsx` — **23** perdida(s), permitidas 0 (bloco 22, costura 1)
    - `<span className="flex size-6 items-center justify-center rounded-full bg-surface-tertiary text-text-secondary">`
    - `<Icon size={14} aria-hidden />`
    - `</span>`
    - `<div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">`
    - `<TriggerIcon kind="external_event" />`
    - `<span>{label}</span>`
    - `<Button`
    - `type="button"`
    - _… e mais 15_

- `client/src/hooks/Messages/useCopyToClipboard.ts` — **23** perdida(s), permitidas 0 (bloco 20, costura 3)
    - `return parts.join('\n');`
    - `function buildClipboardText({ text, content, searchResults }: ClipboardSource): string {`
    - `const messageText = serializeMessageForClipboard({ text, content });`
    - `const html = messageId ? scrapeHtml(messageId) : '';`
    - `const written = writeClipboard(html, clipboardText);`
    - `if (!written) {`
    - `function scrapeHtml(messageId: string): string {`
    - `const root = typeof document !== 'undefined' ? document.getElementById(messageId) : null;`
    - _… e mais 15_

- `e2e/specs/mock/agent-skills.spec.ts` — **23** perdida(s), permitidas 0 (bloco 23, costura 0)
    - `const enableSkillsSwitch = form.getByRole('switch', { name: 'Enable skills' });`
    - `if ((await enableSkillsSwitch.getAttribute('aria-checked')) !== 'true') {`
    - `await enableSkillsSwitch.click();`
    - `await expect(enableSkillsSwitch).toHaveAttribute('aria-checked', 'true');`
    - `await form.getByRole('button', { name: 'Add Skills', exact: true }).click();`
    - `const disableResponse = await disableResponsePromise;`
    - `expect(disableResponse.status(), await disableResponse.text()).toBe(200);`
    - `expect(disableResponse.request().postDataJSON()).toMatchObject({`
    - _… e mais 15_

- `packages/api/src/agents/run.ts` — **23** perdida(s), permitidas 0 (bloco 19, costura 4)
    - `* tool-approval wiring: only AgentClient (chat + resume) sets this. The OpenAI-compatible`
    - `* and Responses controllers leave it false, so an approval-gated tool can't pause on a`
    - `* route that has no approval surface or resume endpoint (it would otherwise emit a normal`
    - `* final response / `[DONE]` with the tool call left unresolved).`
    - `* Human-in-the-loop tool approval — OFF by default. When the agents endpoint`
    - `* opts in (`toolApproval.enabled`), attach the `PreToolUse` policy hook + the`
    - `* `humanInTheLoop` switch, and bind a durable checkpointer so a run that pauses`
    - `* for review can be rebuilt and resumed on any worker (see `agents/checkpointer.ts``
    - _… e mais 15_

- `README.md` — **22** perdida(s), permitidas 0 (bloco 22, costura 0)
    - `## 🚀 What's New in v0.8.8-rc2`
    - `- **Agent run control:** Interrupt an Agent before visible answer text, steer runs with files and quoted excerpts, durab…`
    - `- **Agent activity:** Optional generated labels group reasoning and tool work, fold completed groups into live phase car…`
    - `- **Human-in-the-loop Agents:** Stream up to four related questions, pause for input or tool approval, and resume durabl…`
    - `- **Unified Agent Builder:** Configure Skills, MCP, Code Interpreter, orchestration, Programmatic Tool Calling, model-sp…`
    - `- **Durable Agent automation:** Authenticated Agent Events support bound child actors, expected-action receipts, per-act…`
    - `- **Deeper Subagent history:** Browse branch-aware child turns with bounded reasoning and stable live event views, load …`
    - `- **Background tools:** Eligible Code Interpreter, MCP, Plugin, and Action tools can run while an Agent keeps working, w…`
    - _… e mais 14_

- `api/server/controllers/agents/resume.js` — **22** perdida(s), permitidas 0 (bloco 19, costura 3)
    - `findUndecidedToolCalls,`
    - `findDisallowedDecisions,`
    - `findIncompleteDecisions,`
    - `const undecided = findUndecidedToolCalls(payload, resolutions);`
    - `if (undecided.length > 0) {`
    - `return { status: 400, error: 'Every paused tool call must be decided', undecided };`
    - `// Enforce the policy's per-tool allowed_decisions — a crafted POST must not`
    - `// approve a tool the policy restricted to (e.g.) reject/respond.`
    - _… e mais 14_

- `packages/api/src/agents/triggers/actor.ts` — **22** perdida(s), permitidas 0 (bloco 21, costura 1)
    - `captureAgentEventCheckpoint,`
    - `deleteAgentCheckpoint,`
    - `forkAgentEventCheckpoint,`
    - `getAgentCheckpointer,`
    - `getApprovalTtlMs,`
    - `} from '../checkpointer';`
    - `undefined,`
    - `throwOnError: true,`
    - _… e mais 14_

- `.github/workflows/gitnexus-index.yml` — **21** perdida(s), permitidas 0 (bloco 19, costura 2)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`
    - `# Push + dispatch run unconditionally. Native pull_request events`
    - `# are restricted to PRs authored by danny-avila only — this keeps`
    - `# automatic CI spend low on a repo with 200+ open PRs.`
    - `#`
    - `# Other contributors' PRs can still be indexed on demand:`
    - _… e mais 13_

- `client/src/components/SidePanel/Agents/Tools/items/mutations.ts` — **21** perdida(s), permitidas 0 (bloco 20, costura 1)
    - `/**`
    - `* Selection edits enable the capability and move its catalog between an`
    - `* explicit allowlist and an authoring-only empty scope. They never produce`
    - `* the full-catalog state; only the "use all skills" control can do that.`
    - `*/`
    - `export function skillsSelectionTransition(`
    - `next: string[],`
    - `enabled: boolean | undefined,`
    - _… e mais 13_

- `api/server/controllers/UserController.js` — **20** perdida(s), permitidas 0 (bloco 15, costura 5)
    - `const convoDeletion = await db.deleteConvos(user.id);`
    - `// HITL: prune the deleted conversations' durable checkpoints — a paused run's`
    - `// checkpoint would otherwise persist until the Mongo TTL. Never throws.`
    - `await deleteAgentCheckpoints(`
    - `convoDeletion?.conversationIds,`
    - `appConfig?.endpoints?.agents?.checkpointer,`
    - `flowDeletes.map(([flowId, type]) =>`
    - `type === 'mcp_oauth'`
    - _… e mais 12_

- `client/src/components/SidePanel/Agents/Tools/items/__tests__/mutations.spec.ts` — **20** perdida(s), permitidas 0 (bloco 18, costura 2)
    - `describe('skillsSelectionTransition', () => {`
    - `test('a non-empty selection enables skills and selects the allowlist scope', () => {`
    - `expect(skillsSelectionTransition(['s1'], undefined, undefined, undefined)).toEqual({`
    - `enabled: true,`
    - `authoringEnabled: false,`
    - `scope: SkillsScope.selected,`
    - `expect(skillsSelectionTransition(['s1', 's2'], false, true, SkillsScope.none)).toEqual({`
    - `enabled: true,`
    - _… e mais 12_

- `packages/api/src/agents/backgroundCompletionWakeup.ts` — **20** perdida(s), permitidas 0 (bloco 13, costura 7)
    - `limit?: number;`
    - `}): Promise<BackgroundToolResultClaim>;`
    - `releaseBackgroundToolResultClaims(params: {`
    - `messageId: string;`
    - `taskIds?: string[];`
    - `kind: 'manual' | 'wakeup';`
    - `const payload = results.map((result) => ({`
    - `background_task_id: result.taskId,`
    - _… e mais 12_

- `packages/api/src/agents/skillFiles.ts` — **20** perdida(s), permitidas 0 (bloco 19, costura 1)
    - `/** Cap on concurrent skill batch uploads per process. Bounds burst pressure`
    - `*  on codeapi's per-user upload limiter (default 30 requests / 5 min). */`
    - `const SKILL_UPLOAD_CONCURRENCY = 3;`
    - `/** Retry a 429'd upload only when the server's Retry-After fits under this`
    - `*  cap; a longer wait would stall a live chat turn worse than degrading. */`
    - `const MAX_RETRY_AFTER_MS = 15_000;`
    - `const uploadSlots = createConcurrencyLimiter(SKILL_UPLOAD_CONCURRENCY);`
    - `/** Single retry on 429, honoring Retry-After up to MAX_RETRY_AFTER_MS.`
    - _… e mais 12_

- `client/src/components/Chat/Messages/Content/ProgressText.tsx` — **19** perdida(s), permitidas 0 (bloco 18, costura 1)
    - `const duration =`
    - `phase === 'completed' && isReportableRunStepDuration(durationMs)`
    - `? getRunStepDurationLabels(durationMs, i18n.language)`
    - `: undefined;`
    - `arbitrary authored text (a question, a server name), so it takes`
    - `essentially all of the shrink and ellipsizes instead of pushing`
    - `the line past the message column. */}`
    - `{errorSuffix && <span className="font-normal text-status-error">· {errorSuffix}</span>}`
    - _… e mais 11_

- `client/src/routes/Root.tsx` — **19** perdida(s), permitidas 0 (bloco 19, costura 0)
    - `{/* Também atrás da gaveta: ele fica ACIMA do container do chat,`
    - `fora do `inert` abaixo, e um Shift+Tab a partir do painel`
    - `aberto vazava para ele — o foco saía do diálogo sem que nada`
    - `o anunciasse. É o que fecha a promessa do `role="dialog"``
    - `sem declarar um `aria-modal` que não temos como sustentar`
    - `(não há armadilha de foco). */}`
    - `{/* `display: contents` porque um wrapper comum vira o containing`
    - `block do `Banner`, cujo root é `sticky top-0`: a caixa`
    - _… e mais 11_

- `packages/client/src/icons/provider/registry.spec.ts` — **19** perdida(s), permitidas 0 (bloco 19, costura 0)
    - `const packageAssets = path.resolve(__dirname, 'assets');`
    - `const packagedAssetFiles = [`
    - `'anyscale.png',`
    - `'apipie.png',`
    - `'cohere.png',`
    - `'deepseek.svg',`
    - `'fireworks.png',`
    - `'groq.png',`
    - _… e mais 11_

- `packages/data-schemas/src/methods/schedule.ts` — **19** perdida(s), permitidas 0 (bloco 16, costura 3)
    - `return err?.code === DUPLICATE_KEY && err.keyPattern != null && 'scheduledFor' in err.keyPattern;`
    - `/** A duplicate-key error whose conflict is the single-active-run partial index`
    - `*  ({scheduleId} where status:'started'). Matched EXACTLY on scheduleId so the`
    - `*  global {capacitySlot} index below is never misread as a per-schedule overlap. */`
    - `err?.code === DUPLICATE_KEY &&`
    - `err.keyPattern != null &&`
    - `'scheduleId' in err.keyPattern &&`
    - `!('scheduledFor' in err.keyPattern)`
    - _… e mais 11_

- `packages/api/src/agents/triggers/service.ts` — **18** perdida(s), permitidas 0 (bloco 12, costura 6)
    - `recoverAgentTriggerLanePublications: (limit?: number) => Promise<number>;`
    - `recoverAgentTriggerBatchReceipts: (limit?: number) => Promise<number>;`
    - `reclaimInactiveAgentTriggerLanes: (limit?: number) => Promise<number>;`
    - `const [purgedUsers, publishedLanes, batchRecovery, expiredLegacyActorReceipts] =`
    - `await Promise.all([`
    - `isolated('user purges', () => methods.recoverAgentTriggerUserPurges(purgeRecoveryLimit)),`
    - `void recoverPurges();`
    - `purgeRecoveryTimer = setInterval(() => void recoverPurges(), purgeRecoveryIntervalMs);`
    - _… e mais 10_

- `packages/api/src/schedules/service.ts` — **18** perdida(s), permitidas 0 (bloco 17, costura 1)
    - `*  Arms nothing else — no claims, firing, cadence advancement, or absence-based`
    - `*  reconciliation — and refuses to infer owner death from a process-local missing job`
    - `*  (isTopologySafeToArm gates that). See startScheduleErasureSweep. */`
    - `* The clustered entrypoint's ONLY schedule maintenance. Exposes the same erasure sweep`
    - `* the standard entrypoint falls back to, so a soft-deleted row whose delete/terminal`
    - `* erase-on-settle attempts missed still drains instead of retaining the owner's prompt`
    - `* forever. It shares startErasureFallback's idempotent startup guard, the sweep's own`
    - `* shutdown registration, and the topology-fenced owner-death policy — and arms nothing`
    - _… e mais 10_

- `client/src/components/Chat/Input/Files/__tests__/FileContainer.spec.tsx` — **17** perdida(s), permitidas 0 (bloco 17, costura 0)
    - `expect(control).toBeInTheDocument();`
    - `/** The swapped spans are decorative; the accessible name comes from the label. */`
    - `expect(screen.getByText('Plain')).toHaveAttribute('aria-hidden', 'true');`
    - `/** The swap keys off the chip's own `group`, so pointing anywhere on the chip offers it. */`
    - `const resting = screen.getByText('Plain');`
    - `const revealed = screen.getByText('Move back into message');`
    - `expect(resting.className).toContain('group-hover:hidden');`
    - `expect(revealed.className).toContain('group-hover:inline');`
    - _… e mais 9_

- `client/src/components/Nav/Favorites/FavoriteItem.tsx` — **17** perdida(s), permitidas 0 (bloco 15, costura 2)
    - `className={`
    - `// Interactive by default so it's tappable on touch; only`
    - `// hidden-until-hover on hover-capable pointers. Otherwise the`
    - `// whole row is hover-dependent and the first tap just reveals`
    - `// this instead of selecting (the iOS double-tap).`
    - `'absolute right-1 flex items-center group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:po…`
    - `<TooltipAnchor`
    - `description={localize('com_ui_unpin')}`
    - _… e mais 9_

- `packages/api/src/agents/queuedTurns.ts` — **17** perdida(s), permitidas 0 (bloco 11, costura 6)
    - `timer = setInterval(() => {`
    - `void recover().catch((error: unknown) => {`
    - `logger.warn('[agentQueuedTurns] Delivery recovery pass failed', error);`
    - `}, recoveryIntervalMs);`
    - `timer.unref?.();`
    - `await recover().catch((error: unknown) => {`
    - `logger.warn('[agentQueuedTurns] Initial delivery recovery pass failed', error);`
    - `if (timer != null) {`
    - _… e mais 9_

- `api/server/services/Endpoints/agents/initialize.js` — **15** perdida(s), permitidas 0 (bloco 12, costura 3)
    - `const conversationId = req.body?.conversationId;`
    - `const runtimeRequestBody = requestBody ?? req.body;`
    - `let requestConversationPromise = Promise.resolve(null);`
    - `if (Object.prototype.hasOwnProperty.call(req, 'resolvedConversation')) {`
    - `requestConversationPromise = Promise.resolve(req.resolvedConversation);`
    - `} else if (typeof conversationId === 'string' && conversationId !== '') {`
    - `requestConversationPromise = db.getConvo(req.user.id, conversationId);`
    - `const hasConfiguredCodeEnvironment =`
    - _… e mais 7_

- `client/src/utils/activityLabels.ts` — **15** perdida(s), permitidas 0 (bloco 15, costura 0)
    - `*  client-built folds stand down. */`
    - `const foldable = !definedIndices.some(`
    - `(index) => (content[index] as { groupId?: string } | undefined)?.groupId != null,`
    - `* Resolves the assistant response message an activity-label event targets.`
    - `* Exact-id assistant match when `responseMessageId` is present (a miss`
    - `* returns -1 so the caller retries next frame); best-effort last assistant`
    - `* otherwise. Mirrors `findSteerMessageIndex`.`
    - `const isAssistant = (message: TMessage | undefined) => message?.isCreatedByUser === false;`
    - _… e mais 7_

- `packages/api/src/agents/checkpointer.integration.spec.ts` — **15** perdida(s), permitidas 0 (bloco 14, costura 1)
    - `it('deleteAgentCheckpoints bulk-prunes exactly the given threads (checkpoints AND writes)', async () => {`
    - `// The bulk path behind conversation deletion / delete-all / account deletion:`
    - `// one $in deleteMany per collection instead of two round-trips per thread.`
    - `await seedInterruptCheckpoint(saver!, threadC);`
    - `// Falsy entries are skipped rather than widening the delete.`
    - `await deleteAgentCheckpoints([threadA, undefined, threadB, null], MONGO_CFG);`
    - `const writesFilter = { thread_id: { $in: [threadA, threadB] } };`
    - `expect(await db.collection('agent_checkpoints').countDocuments(writesFilter)).toBe(0);`
    - _… e mais 7_

- `packages/data-schemas/misc/documentdb/documentdb-compat.md` — **15** perdida(s), permitidas 0 (bloco 15, costura 0)
    - `- **`collMod` is only "Partial"** on every version — avoid`
    - ``Model.syncIndexes()` against DocumentDB (it may issue `collMod` beyond the`
    - `documented `expireAfterSeconds`).`
    - `- **Read-side aggregations** (3 files: `methods/prompt.ts`,`
    - ``methods/aclEntry.ts`, `methods/agentCategory.ts`) were not audited`
    - `stage-by-stage; no exotic stages (`$facet`, `$setWindowFields`,`
    - ``$unionWith`, `$graphLookup`) are used anywhere.`
    - `| Capability (LibreChat dependency)       | 3.6 | 4.0 | 5.0 | 8.0 | Elastic |`
    - _… e mais 7_

- `api/server/services/PermissionService.js` — **14** perdida(s), permitidas 0 (bloco 13, costura 1)
    - `* Tracks non-public principals granted in this same request so their revoke is skipped below.`
    - `* Grants are flushed before deletes, so a principal present in both `updatedPrincipals` and`
    - `* `revokedPrincipals` would be upserted and then deleted, stripping access the caller just set`
    - `* (e.g. a resource owner landing in both lists from a client `id`/`idOnTheSource` mismatch).`
    - `* Granting wins to make owner lockout impossible regardless of the client-side diff (#14316).`
    - `* PUBLIC is deliberately excluded: an explicit `public: false` disable adds the public principal`
    - `* to the revoke list, and disabling public access must always win over a stale/contradictory`
    - `* grant so a resource is never left public when the caller asked to make it private.`
    - _… e mais 6_

- `client/src/components/Chat/Input/Files/FileContainer.tsx` — **14** perdida(s), permitidas 0 (bloco 14, costura 0)
    - `/** Reads as the subtitle it replaces, so no colour of its own; the underline is`
    - `* the only thing marking it as clickable, and it lands once the pointer is on`
    - `* the label rather than merely on the chip. The hit area is the label and`
    - `* nothing more: `inline-block` keeps it off the rest of the row, and`
    - `* `leading-4` keeps it inside its 20px line so the chip's own center still`
    - `* opens the editor. */`
    - `'pointer-events-auto relative z-10 inline-block max-w-full truncate rounded text-left align-middle leading-4 text-text-s…`
    - `<span`
    - _… e mais 6_

- `client/src/components/Chat/Input/TokenUsage/Breakdown.tsx` — **14** perdida(s), permitidas 0 (bloco 6, costura 8)
    - `className="flex items-center justify-between gap-4 text-sm"`
    - `onPointerEnter={id != null ? () => onHoverChange?.(id) : undefined}`
    - `onPointerLeave={id != null ? () => onHoverChange?.(null) : undefined}`
    - `{segments.map(`
    - `({ id, label, value, ...segment }) =>`
    - `value > 0 && (`
    - `import { useState } from 'react';`
    - `import { ChevronDown, ExternalLink } from 'lucide-react';`
    - _… e mais 6_

- `client/src/utils/convos.ts` — **14** perdida(s), permitidas 0 (bloco 13, costura 1)
    - `return params as { tags?: string[]; search?: string };`
    - `/** Inserts must not land in a bookmark or search cache the row would not`
    - `* appear in on the server. Search is not matchable client-side, so those`
    - `* variants are skipped. */`
    - `function conversationMatchesListQuery(`
    - `if (!conversationMatchesProjectQuery(queryKey, conversation)) {`
    - `return false;`
    - `const { tags, search } = getConversationListQueryParams(queryKey);`
    - _… e mais 6_

- `packages/api/src/agents/handlers.background.spec.ts` — **14** perdida(s), permitidas 0 (bloco 0, costura 14)
    - `import { BACKGROUND_TASK_ABORT_GRACE_MS, BACKGROUND_TASK_TIMEOUT_MS } from './backgroundCompletion';`
    - `import { backgroundTaskRegistry, CHECK_BACKGROUND_TASK_NAME } from './background';`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - `claim: jest.fn(async () => ({ status: 'acquired' as const })),`
    - _… e mais 6_

- `packages/api/src/mcp/catalog/recovery.ts` — **14** perdida(s), permitidas 0 (bloco 11, costura 3)
    - `* unauthenticated fallback all draw down this single budget, so a slot is held for at most this`
    - `* long regardless of where the server stalls. Recovery targets a server that is reachable and`
    - `* authorized but whose catalog cache expired, and such a server answers well inside this window.`
    - `* A recovered catalog cannot be retained: a discovery connection owns no publication generation`
    - `* and is disposed, and the tool cache refuses unfenced writes, so the result is served only to`
    - `* the requesting user. Recovery therefore stays stateless and individually cheap rather than`
    - `* scheduling around a result it is not allowed to keep — it skips only what configuration alone`
    - `* proves pointless, and bounds everything else by a per-server budget.`
    - _… e mais 6_

- `packages/api/src/stream/implementations/RedisEventTransport.ts` — **14** perdida(s), permitidas 0 (bloco 14, costura 0)
    - `*   guard fails. A single-event frame passes count 1 and splices the seq; a coalesced`
    - `*   frame passes its event count, reserves that many consecutive sequences in one INCRBY,`
    - `*   and splices the base — event i in the frame owns base + i.`
    - `const encoded = JSON.stringify(event);`
    - `batch.events.push(encoded);`
    - `batch.bytes += encoded.length;`
    - `* One INCRBY reserves a consecutive sequence per buffered event, so subscribers`
    - `* unpack the frame into individually sequenced chunks and the reorder buffer is`
    - _… e mais 6_

- `api/server/controllers/agents/request.js` — **13** perdida(s), permitidas 0 (bloco 0, costura 13)
    - `const { logger, tenantStorage } = require('@librechat/data-schemas');`
    - `status: candidateStatus,`
    - `isTemporary: req?._agentEventBindingRetention?.isTemporary ?? req?.body?.isTemporary,`
    - `expiredAt: req?._agentEventBindingRetention?.expiredAt,`
    - `isTemporary: req._agentEventBindingRetention?.isTemporary ?? req.body?.isTemporary,`
    - `isTemporary: req?._agentEventBindingRetention?.isTemporary ?? req?.body?.isTemporary,`
    - `expiredAt: req?._agentEventBindingRetention?.expiredAt,`
    - `expiredAt: req?._agentEventBindingRetention?.expiredAt,`
    - _… e mais 5_

- `client/src/components/Chat/Messages/Content/ContentParts.tsx` — **13** perdida(s), permitidas 0 (bloco 9, costura 4)
    - `/** Legacy rows lack run-step identity. Their provider ids may repeat,`
    - `* so preserve the first group's historic stable key and distinguish`
    - `* later occurrences by sequence rather than a shifting content index. */`
    - `/** Hoisted a level higher when a phase card owns the media row, so the`
    - `*  same file is not offered by both the block and the card. */`
    - `const groupAttachments = hideAttachments`
    - `const relativeGlobalLastContentIdx = lastCursorContentIdx(content ?? []);`
    - `const globalLastContentIdx =`
    - _… e mais 5_

- `client/src/components/Messages/Content/__tests__/Error.spec.tsx` — **13** perdida(s), permitidas 0 (bloco 11, costura 2)
    - `/**`
    - `* Resolves keys against the real English catalog rather than a stub, so a typed error whose`
    - `* localization key is missing or misspelled fails here instead of reaching users as a raw key.`
    - `*/`
    - `/** The exact payload `resolveGoogleVideoError` emits from the server. */`
    - `const payload = JSON.stringify({ type: ErrorTypes.GOOGLE_VIDEO_UNPROCESSABLE });`
    - `render(<Error text={payload} />);`
    - `[ErrorTypes.MODEL_NOT_FOUND, 'com_error_model_not_found'],`
    - _… e mais 5_

- `client/src/components/SidePanel/Agents/Tools/SkillsDialog.tsx` — **13** perdida(s), permitidas 0 (bloco 12, costura 1)
    - `const transition = skillsSelectionTransition(`
    - `next,`
    - `getValues('skills_enabled'),`
    - `getValues('skill_authoring_enabled'),`
    - `getValues('skills_scope'),`
    - `if (transition.enabled !== undefined) {`
    - `setValue('skills_enabled', transition.enabled, { shouldDirty: true });`
    - `if (transition.authoringEnabled !== undefined) {`
    - _… e mais 5_

- `packages/data-schemas/src/methods/triggerDelivery.ts` — **13** perdida(s), permitidas 0 (bloco 3, costura 10)
    - `recoverAgentTriggerLanePublications: (limit?: number) => Promise<number>;`
    - `recoverAgentTriggerBatchReceipts: (limit?: number) => Promise<number>;`
    - `reclaimInactiveAgentTriggerLanes: (limit?: number) => Promise<number>;`
    - `retireAgentTriggerDelivery: (input: {`
    - `recoverAgentTriggerUserPurges: (limit?: number) => Promise<number>;`
    - `$unset: { leaseBy: 1, leaseUntil: 1, claimToken: 1 },`
    - `$unset: { leaseBy: 1, leaseUntil: 1, claimToken: 1 },`
    - `$inc: { attempts: -1 },`
    - _… e mais 5_

- `client/src/components/Chat/Input/TokenUsage/Breakdown.spec.tsx` — **12** perdida(s), permitidas 0 (bloco 11, costura 1)
    - `'bg-series-2', // system prompt`
    - `'bg-series-3', // system tools`
    - `'bg-series-3', // system tools, deferred`
    - `'bg-series-4', // mcp tools`
    - `'bg-series-4', // mcp tools, deferred`
    - `'bg-series-5', // skills`
    - `'bg-series-6', // subagents`
    - `'bg-series-7', // summary`
    - _… e mais 4_

- `client/src/utils/groupToolCalls.ts` — **12** perdida(s), permitidas 0 (bloco 12, costura 0)
    - `* Legacy behavior is preserved exactly when no ACTIVITY_LABEL part arrives`
    - `* (feature off, older conversations): the tentative block is re-split so`
    - `* THINK parts render standalone in their original positions and only runs`
    - `* of >= 2 tool calls group.`
    - `let toolRun: PartWithIndex[] = [];`
    - `const flushToolRun = () => {`
    - `if (toolRun.length >= 2) {`
    - `result.push({ type: 'tool-group', parts: [...toolRun] });`
    - _… e mais 4_

- `packages/api/src/assistants/protection.ts` — **12** perdida(s), permitidas 0 (bloco 10, costura 2)
    - `content: message.content?.map((part) => {`
    - `if (part == null) {`
    - `return part;`
    - `const text = part.text;`
    - `...part,`
    - `text: typeof text === 'string' ? text : text?.value,`
    - `}),`
    - `submittedMessages: hasActivePiiPatterns(legacyPii)`
    - _… e mais 4_

- `packages/api/src/mcp/oauth/handler.ts` — **12** perdida(s), permitidas 0 (bloco 12, costura 0)
    - `* deleted first on purpose: it is what makes a provider callback`
    - `* completable, and teardown runs after the server's tokens were removed, so`
    - `* a surviving callback-capable flow could recreate credentials the user`
    - `* just revoked. A failure between the two deletes leaves at worst an`
    - `* orphaned mapping, which the callback's stored-state equality gates reduce`
    - `* to a clean invalid_state. Both deletes are attempted regardless of the`
    - `* other's outcome; any reported storage failure is surfaced as a rejection`
    - `* for the caller's best-effort logging.`
    - _… e mais 4_

- `api/server/controllers/agents/v1.js` — **11** perdida(s), permitidas 0 (bloco 9, costura 2)
    - `* Derived from the same bit as `canReturnSkillConfig` but answering a different question:`
    - `* skill-config exposure versus edit-permission reporting. An EDIT-scoped request matches`
    - `* only editable agents, so it needs no second lookup to know which ones those are.`
    - `cachedRefreshEntry != null &&`
    - `typeof cachedRefreshEntry === 'object' &&`
    - `cachedRefreshEntry.urlCache != null;`
    - `revertVersion.stateful_code_sessions,`
    - `revertVersion.stateful_code_environment,`
    - _… e mais 3_

- `client/src/components/Chat/Messages/MessageParts.tsx` — **11** perdida(s), permitidas 0 (bloco 9, costura 2)
    - `const authorHeader = useMemo(`
    - `() =>`
    - `isCreatedByUser === true ? undefined : (`
    - `<AuthorHeader`
    - `icon={<MessageIcon iconData={iconData} assistant={assistant} agent={agent} />}`
    - `label={name}`
    - `icon={<MessageIcon iconData={iconData} assistant={assistant} agent={agent} />}`
    - `label={name}`
    - _… e mais 3_

- `client/src/components/Messages/Content/ActionButton.tsx` — **11** perdida(s), permitidas 0 (bloco 9, costura 2)
    - `import { Check } from 'lucide-react';`
    - `import { TooltipAnchor } from '@librechat/client';`
    - `import type { LucideIcon } from 'lucide-react';`
    - `<span className="relative flex size-[18px] items-center justify-center" aria-hidden="true">`
    - `<Icon`
    - `size={18}`
    - `/>`
    - `<Check`
    - _… e mais 3_

- `client/src/components/Messages/ContentRender.tsx` — **11** perdida(s), permitidas 0 (bloco 9, costura 2)
    - `const authorHeader = useMemo(`
    - `() =>`
    - `msg?.isCreatedByUser === true ? undefined : (`
    - `<AuthorHeader`
    - `icon={<MessageIcon iconData={iconData} assistant={assistant} agent={agent} />}`
    - `label={messageLabel ?? ''}`
    - `icon={<MessageIcon iconData={iconData} assistant={assistant} agent={agent} />}`
    - `label={messageLabel ?? ''}`
    - _… e mais 3_

- `packages/api/src/agents/discovery.ts` — **11** perdida(s), permitidas 0 (bloco 11, costura 0)
    - `* Discovery computes structural reachability before compiling the SDK`
    - `* graph. A multi-source direct edge is an all-source runtime barrier, but`
    - `* discovery deliberately advances when any surviving source is reachable:`
    - `* inaccessible/orphaned sources are removed below, reducing the barrier to`
    - `* the branches the caller can actually run.`
    - `*   co-sources. The SDK represents a multi-source direct edge as a`
    - `*   synchronization barrier, so retaining a source that was pruned`
    - `*   would leave the destination waiting forever. Removing dead sources`
    - _… e mais 3_

- `packages/api/src/agents/initialize.ts` — **11** perdida(s), permitidas 0 (bloco 9, costura 2)
    - `const needsThreadWalk =`
    - `toolResourceSet.has(EToolResources.execute_code) &&`
    - `threadAnchor != null &&`
    - `getThreadMessages != null;`
    - `const [toolFiles, codeGeneratedFiles, userCodeFiles] = await Promise.all([`
    - `requestFileOwnerScope`
    - `? (db.getToolFilesByIds(fileIds, toolResourceSet, requestFileOwnerScope) as Promise<`
    - `IMongoFile[]`
    - _… e mais 3_

- `packages/api/src/tools/classification.ts` — **11** perdida(s), permitidas 0 (bloco 10, costura 1)
    - `const profileParams = codeExecutionContext`
    - `? {`
    - `baseUrl: codeExecutionContext.baseUrl,`
    - `executionProfile: codeExecutionContext.executionProfile,`
    - `runtimeSessionHint: codeExecutionContext.runtimeSessionHint,`
    - `: {};`
    - `const ptcTool = createBashProgrammaticToolCallingTool({`
    - `...profileParams,`
    - _… e mais 3_

- `.github/workflows/frontend-review.yml` — **10** perdida(s), permitidas 0 (bloco 0, costura 10)
    - `key: node-modules-frontend-${{ runner.os }}-20.19-${{ hashFiles('package-lock.json') }}`
    - `key: build-data-provider-${{ runner.os }}-${{ hashFiles('packages/data-provider/src/**', 'packages/data-provider/tsconfi…`
    - `key: build-client-package-${{ runner.os }}-${{ hashFiles('packages/client/src/**', 'packages/client/tsconfig*.json', 'pa…`
    - `name: 'Tests: Ubuntu'`
    - `key: node-modules-frontend-${{ runner.os }}-20.19-${{ hashFiles('package-lock.json') }}`
    - `run: npm run test:ci --verbose`
    - `name: 'Tests: Windows'`
    - `key: node-modules-frontend-${{ runner.os }}-20.19-${{ hashFiles('package-lock.json') }}`
    - _… e mais 2_

- `api/app/clients/BaseClient.js` — **10** perdida(s), permitidas 0 (bloco 9, costura 1)
    - `const files = await getOwnerHistoricalFiles(`
    - `historicalFileState.fileIds,`
    - `this.options.req?.user,`
    - `isTemporary:`
    - `options?.req?._agentEventBindingRetention?.isTemporary ?? options?.req?.body?.isTemporary,`
    - `expiredAt: options?.req?._agentEventBindingRetention?.expiredAt,`
    - `const files = await getOwnerHistoricalFiles(`
    - `historicalFileState.fileIds,`
    - _… e mais 2_

- `api/server/routes/memories.test.js` — **10** perdida(s), permitidas 0 (bloco 10, costura 0)
    - `jest.mock('librechat-data-provider', () => ({`
    - `PermissionTypes: { MEMORIES: 'MEMORIES' },`
    - `Permissions: {`
    - `USE: 'USE',`
    - `READ: 'READ',`
    - `CREATE: 'CREATE',`
    - `UPDATE: 'UPDATE',`
    - `OPT_OUT: 'OPT_OUT',`
    - _… e mais 2_

- `api/server/services/Config/loadCustomConfig.js` — **10** perdida(s), permitidas 0 (bloco 7, costura 3)
    - `// Applied before parsing so specs validated in the same pass (whose subagent`
    - `// presets share the cap) check against the configured limit. Invalid values`
    - `// are ignored here and rejected by the schema parse below.`
    - `setMaxSubagents(customConfig?.endpoints?.[EModelEndpoint.agents]?.maxSubagents);`
    - `// Masks map-valued secrets (e.g. `langfuse.headers`) so literal gateway`
    - `// credentials are not copied into application logs on every startup.`
    - `const loggableConfig = redactConfigSecretMaps(customConfig);`
    - `const { loadYaml, redactConfigSecretMaps } = require('@librechat/api');`
    - _… e mais 2_

- `client/src/components/Chat/Input/SteerMenu.tsx` — **10** perdida(s), permitidas 0 (bloco 9, costura 1)
    - `icon:`
    - `next === 'queue' ? (`
    - `<Clock className="h-4 w-4 text-cyan-500" aria-hidden="true" />`
    - `) : (`
    - `<Zap className="h-4 w-4 text-amber-500" aria-hidden="true" />`
    - `icon: interruptsByDefault ? (`
    - `<Zap className="h-4 w-4 text-amber-500" aria-hidden="true" />`
    - `) : (`
    - _… e mais 2_

- `client/src/components/Chat/Messages/Content/WebSearch.tsx` — **10** perdida(s), permitidas 0 (bloco 10, costura 0)
    - `const error =`
    - `(typeof output === 'string' && output.toLowerCase().includes('error processing')) ||`
    - `runStepStatus === 'failed';`
    - `/**`
    - `* `error` folds into this branch deliberately: an errored search has always`
    - `* rendered as nothing (the `cancelled` early-return below), so a step closed`
    - `* as `failed` lands in the same place rather than inventing a failure UI`
    - `* this component has never had — or worse, falling through to the streaming`
    - _… e mais 2_

- `client/src/components/Chat/Messages/Content/__tests__/ActivityPhaseGroup.test.tsx` — **10** perdida(s), permitidas 0 (bloco 9, costura 1)
    - `import { ContentTypes } from 'librechat-data-provider';`
    - `import { act, fireEvent, render, screen } from '@testing-library/react';`
    - `import type { TMessageContentParts } from 'librechat-data-provider';`
    - `expect(trigger).toHaveClass('justify-start', 'text-left');`
    - `expect(screen.getByText(LABEL)).toHaveClass('flex-1', 'text-left');`
    - `expect(trigger.querySelectorAll('svg')).toHaveLength(1);`
    - `*  replaced: no chrome, no header height, activity still open. */`
    - `expect(card).toHaveClass('border-transparent');`
    - _… e mais 2_

- `client/src/components/Chat/Messages/Content/__tests__/ContentParts.test.tsx` — **10** perdida(s), permitidas 0 (bloco 3, costura 7)
    - `children: React.ReactElement<{ idx?: number }>;`
    - `value: { partIndex: number };`
    - `}) => react.cloneElement(children, { idx: value.partIndex }),`
    - `Provider: ({`
    - `value,`
    - `idx,`
    - `idx: number;`
    - `text: 'column',`
    - _… e mais 2_

- `client/src/components/SidePanel/Agents/Tools/ItemDialog/sections/McpSection.tsx` — **10** perdida(s), permitidas 0 (bloco 10, costura 0)
    - `/** Request-scoped servers have no per-tool catalog outside a chat turn. Their`
    - `*  sole meaningful selection is the runtime wildcard, so clearing it detaches`
    - `*  the whole server instead of leaving behind an unusable server-only pin. */`
    - `* Request-scoped servers (runtime `{{LIBRECHAT_BODY_*}}` placeholders) defer`
    - `* their connection to the next chat turn, so no tool list will ever arrive —`
    - `* attach the whole server via the `mcp_all` wildcard instead; the backend`
    - `* resolves it into the server's full tool set at turn time. Keying on the`
    - `* manager's init state (not the awaited response) also covers connects that`
    - _… e mais 2_

- `client/src/data-provider/SSE/queries.ts` — **10** perdida(s), permitidas 0 (bloco 8, costura 2)
    - `* A successor the server admits for itself — a queued turn handed to the`
    - `* backend, a background-tool continuation — starts as part of terminalizing`
    - `* the run before it. But finishing a run also empties this list, partly`
    - `* because the client removes its own job optimistically the moment `FINAL``
    - `* lands. Stopping the poll on an empty list therefore goes quiet at exactly`
    - `* the moment a successor appears, and with the tab already focused there is no`
    - `* focus refetch to recover: the pane waits for a reload. Keep asking across`
    - `* that handover instead.`
    - _… e mais 2_

- `packages/api/src/agents/fading.spec.ts` — **10** perdida(s), permitidas 0 (bloco 7, costura 3)
    - `expect(isAgentFadingTier({ v: 2, budgetTokens: 20_000, masked: true })).toBe(false);`
    - `expect(isAgentFadingTier({ v: 1, budgetTokens: 0, masked: true })).toBe(false);`
    - `expect(isAgentFadingTier({ v: 1, budgetTokens: 20_000, masked: 'yes' })).toBe(false);`
    - `expect(isAgentFadingTier({ v: 1, budgetTokens: Number.NaN, masked: false })).toBe(false);`
    - `['agent-a', { v: 1, budgetTokens: 20_000, masked: true, latched: true }],`
    - `['agent-b', { v: 1, budgetTokens: 0, masked: false }],`
    - `['__proto__', { v: 1, budgetTokens: 10_000, masked: false, latched: true }],`
    - `import { createPruneMessages, resolveFadingCaps, seedFadingTier } from '@librechat/agents';`
    - _… e mais 2_

- `packages/api/src/agents/triggers/actor.spec.ts` — **10** perdida(s), permitidas 0 (bloco 0, costura 10)
    - `deleteAgentCheckpoint,`
    - `deleteAgentCheckpoint: jest.fn(),`
    - `checkpoint: { checkpointId: 'checkpoint-1' },`
    - `throwOnError: true,`
    - `checkpointNamespace: paused.execution.suspension.checkpoint.checkpointNs,`
    - `resume: async () => {`
    - `throwOnError: true,`
    - `checkpointNamespace: repaused.execution.suspension.checkpoint.checkpointNs,`
    - _… e mais 2_

- `packages/api/src/utils/code.ts` — **10** perdida(s), permitidas 0 (bloco 9, costura 1)
    - `*  Sized to cover a single limiter window without stalling a chat turn. */`
    - `export const MAX_CODE_API_RATE_LIMIT_WAIT_MS = 20_000;`
    - `/** Remaining wait allowance, shared by every request of one operation. */`
    - `throw new Error(`Code API rate limit reached while ${label}.`);`
    - `/* A zero delay would spin; charge at least a second so the budget`
    - `* always drains and the loop terminates. */`
    - `if (budget == null || waitMs > budget.remainingMs) {`
    - `throw new Error(`
    - _… e mais 2_

- `packages/data-provider/src/bedrock.ts` — **10** perdida(s), permitidas 0 (bloco 10, costura 0)
    - `* effort 'high' or below, or enable thinking." Opus 4.7/4.8, Sonnet 5, and`
    - `* Sonnet 4.6 accept every effort level they otherwise support with thinking`
    - `* off, so the cap is Opus 5+ only.`
    - `thinking !== null &&`
    - `(thinking as { type?: string }).type === 'disabled';`
    - `obj.thinking = isDisabled ? false : !!thinking;`
    - `additionalFields.thinking === undefined &&`
    - `typeof persistedThinking === 'object' &&`
    - _… e mais 2_

- `client/src/components/Chat/Input/ChatForm.tsx` — **9** perdida(s), permitidas 0 (bloco 9, costura 0)
    - `// Answer mode: composer text answers the paused run instead of`
    - `// starting a new turn (submitText resets the composer itself).`
    - `// Dismissing the popover — or collapsing a batch, which answers in its`
    - `// own card — restores normal sends.`
    - `if (answerMode.active && answerMode.submitText(data.text)) {`
    - `// During a run, a submit steers or queues per the effective action`
    - `// instead of starting a new turn (which would be dropped anyway).`
    - `if (steering.duringRunActive) {`
    - _… e mais 1_

- `client/src/components/Chat/Messages/Content/__tests__/ParallelContent.test.ts` — **9** perdida(s), permitidas 0 (bloco 7, costura 2)
    - `const grouped = groupParallelContent([sequential, parallel], 4);`
    - `expect(grouped.sequentialParts).toEqual([{ part: sequential, idx: 4 }]);`
    - `expect(grouped.parallelSections[0]?.columns[0]?.parts).toEqual([{ part: parallel, idx: 5 }]);`
    - `const grouped = groupParallelContent([sequential, parallel], 0, [2, 10_000]);`
    - `expect(grouped.sequentialParts).toEqual([{ part: sequential, idx: 2 }]);`
    - `expect(grouped.parallelSections[0]?.columns[0]?.parts).toEqual([`
    - `{ part: parallel, idx: 10_000 },`
    - `text: 'lane result',`
    - _… e mais 1_

- `client/src/locales/en/translation.json` — **9** perdida(s), permitidas 0 (bloco 9, costura 0)
    - `"com_ui_interrupt_steer": "Interrupt & steer",`
    - `"com_ui_interrupt_steer_button": "Interrupt and steer the response",`
    - `"com_ui_interrupt_steer_desc": "Stops writing now and keeps what's written",`
    - `"com_ui_interrupt_steer_now": "Interrupt & steer now",`
    - `"com_ui_steer_in_flight_preempt": "Interrupting",`
    - `"com_ui_steer_interrupting_info": "Interrupt requested. The response will stop at the next safe point, then your message…`
    - `"com_ui_steer_interrupts_default": "Steering interrupts generation",`
    - `"com_ui_steer_interrupts_default_info": "When on, Enter stops the response at the next safe point instead of waiting for…`
    - _… e mais 1_

- `client/src/utils/steer.ts` — **9** perdida(s), permitidas 0 (bloco 8, costura 1)
    - `* Resolves the assistant response message a steer event targets. Exact-id`
    - `* assistant match when `responseMessageId` is present (a miss returns -1 so`
    - `* the caller retries next frame — same rationale as`
    - `* `findPendingActionMessageIndex`); best-effort last assistant otherwise.`
    - `const { responseMessageId } = event;`
    - `if (responseMessageId) {`
    - `return messages.findIndex(`
    - `(message) => message.messageId === responseMessageId && isAssistant(message),`
    - _… e mais 1_

- `e2e/specs/mock/stateful-code-bridge.spec.ts` — **9** perdida(s), permitidas 0 (bloco 8, costura 1)
    - `await sendMessageAndWaitForCompletion(page, 'E2E_STATEFUL_CODE:write');`
    - `await expect(`
    - `messagesView(page).getByText(`E2E stateful code write observed ${CODE_VALUE}`),`
    - `).toBeVisible({ timeout: 30000 });`
    - `await sendMessageAndWaitForCompletion(page, 'E2E_STATEFUL_CODE:read');`
    - `await expect(`
    - `messagesView(page).getByText(`E2E stateful code read observed ${CODE_VALUE}`),`
    - `).toBeVisible({ timeout: 30000 });`
    - _… e mais 1_

- `packages/api/src/schedules/engine.ts` — **9** perdida(s), permitidas 0 (bloco 9, costura 0)
    - `const jobState = run.conversationId`
    - `? await deps.getJobStatus(run.conversationId)`
    - `: null;`
    - `// Cap on ACTIVE scheduled runs, not just per-tick starts: the loopback chat`
    - `// endpoint returns as soon as the generation starts and scheduled fires`
    - `// bypass the interactive limiter, so without this the in-flight count would`
    - `// grow by fireConcurrency every tick. Only claim up to the free headroom.`
    - `const active = await runAsSystem(() => deps.methods.countActiveRuns());`
    - _… e mais 1_

- `client/src/components/Insights/InsightsView.tsx` — **8** perdida(s), permitidas 0 (bloco 3, costura 5)
    - `const shouldCheckAccess = user?.role === SystemRoles.ADMIN && insightsFeatureEnabled;`
    - `const access = useInsightsAccessQuery(user?.id, {`
    - `enabled: shouldCheckAccess,`
    - `import { Navigate } from 'react-router-dom';`
    - `import { AlertCircle, Info, Search } from 'lucide-react';`
    - `import { Button, Input, Spinner, TooltipAnchor, useMediaQuery } from '@librechat/client';`
    - `SystemRoles,`
    - `import { useGetStartupConfig, useInsightsAccessQuery, useInsightsQuery } from '~/data-provider';`

- `client/src/components/Messages/Content/Mermaid/MermaidDialog.tsx` — **8** perdida(s), permitidas 0 (bloco 8, costura 0)
    - `{showCode ? (`
    - `<ChevronUp className="h-4 w-4" aria-hidden="true" />`
    - `) : (`
    - `<ChevronDown className="h-4 w-4" aria-hidden="true" />`
    - `{isCopied ? (`
    - `<CheckMark className="h-[18px] w-[18px]" aria-hidden="true" />`
    - `) : (`
    - `<Clipboard className="size-4" aria-hidden="true" />`

- `client/src/components/UnifiedSidebar/ConversationsSection.tsx` — **8** perdida(s), permitidas 0 (bloco 8, costura 0)
    - `* The bookmark filter still applies, matching the chats list beside it. */`
    - `const { data: pinnedData } = usePinnedConversationsQuery(`
    - `{ tags: tags.length === 0 ? undefined : tags },`
    - `{ enabled: isAuthenticated },`
    - `{/* On mobile the search field lives in the drawer's bottom bar, within thumb reach,`
    - `which would leave the bookmark filter alone on a row of its own — so it moves`
    - `beside the Chats heading, where the Projects heading already keeps its actions. */}`
    - `{!isSmallScreen && (`

- `client/src/data-provider/__tests__/pinnedConversations.test.tsx` — **8** perdida(s), permitidas 0 (bloco 6, costura 2)
    - `queryClient.getQueryData<ConversationListResponse>([`
    - `QueryKeys.pinnedConversations,`
    - `{ tags: undefined },`
    - `/** The chats list beside it is filtered by the selected bookmarks; the pinned section`
    - `* showed every pin regardless until the tags were threaded through. */`
    - `it('applies the active bookmark filter and keys the cache by it', async () => {`
    - `import { pinnedConversationsPageSize, usePinnedConversationsQuery } from '../queries';`
    - `tags: undefined,`

- `client/src/utils/drafts.ts` — **8** perdida(s), permitidas 0 (bloco 6, costura 2)
    - `value?: string;`
    - `persistExact?: boolean;`
    - `}) => {`
    - `const shouldPersist = persistExact`
    - `? value != null && value.length > 0`
    - `: value && value.length > 1;`
    - `export const setDraft = ({`
    - `value,`

- `packages/api/src/agents/hitl/runtime.ts` — **8** perdida(s), permitidas 0 (bloco 7, costura 1)
    - `* Kept as one object so the run seam attaches the opt-in switch and the policy`
    - `* hook together — they're meaningless apart. The checkpointer is resolved`
    - `* separately (it's an async, process-wide singleton) and merged into`
    - `* `graphConfig.compileOptions` at the call site.`
    - `* Assemble the run-level HITL wiring for a tool-approval policy, or `undefined``
    - `* when HITL is disabled (the default) — in which case the run attaches nothing`
    - `* and behaves exactly as it did before this feature.`
    - `import { HookRegistry, createToolPolicyHook } from '@librechat/agents';`

- `packages/api/src/mcp/MCPConnectionFactory.ts` — **8** perdida(s), permitidas 0 (bloco 4, costura 4)
    - `throw new Error(`
    - ``${this.logPrefix} Internal: upstreamTokenProvider not plumbed for OBO connection. ` +`
    - `'OBO requires a live upstream-token closure; the caller must construct one via ' +`
    - `'createOpenIDSessionTokenProvider() and forward it through the MCP connection options.',`
    - `import type { OboTokenResolver, OboTrustChecker, UpstreamTokenProvider } from '~/mcp/oauth/obo';`
    - `import { createDeadlineAbortSignal, isClientRejectionMessage, isOAuthServer } from './utils';`
    - `import { isOAuthAuthenticationError } from './errors';`
    - `onRefreshSuccess: async (refreshed) => {`

- `packages/api/src/stream/__tests__/RedisJobStore.spec.ts` — **8** perdida(s), permitidas 0 (bloco 6, costura 2)
    - `const expire = jest.fn(() => {`
    - `started.push('user_expiry');`
    - `return userExpiry.promise;`
    - `expect(expire).not.toHaveBeenCalled();`
    - `userMembership.resolve(1);`
    - `await waitFor(() => expire.mock.calls.length === 1);`
    - `expire,`
    - `eval: jest.fn(async () => {`

- `.github/workflows/build.yml` — **7** perdida(s), permitidas 0 (bloco 3, costura 4)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`
    - `uses: actions/checkout@v5`
    - `uses: azure/login@v3`
    - `uses: docker/login-action@v4`
    - `uses: docker/login-action@v4`

- `api/server/routes/insights.js` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `const { createInsightsAccessHandler, createInsightsHandler, isEnabled } = require('@librechat/api');`
    - `const { SystemCapabilities } = require('@librechat/data-schemas');`
    - `const { requireJwtAuth, checkAdmin } = require('~/server/middleware');`
    - `const { requireCapability } = require('~/server/middleware/roles/capabilities');`
    - `router.use(requireJwtAuth, checkAdmin, requireAdminAccess, requireInsightsAccess);`
    - `router.get('/access', createInsightsAccessHandler({ isInsightsEnabled }));`
    - `router.get('/', createInsightsHandler({ isInsightsEnabled, getInsights: db.getInsights }));`

- `api/server/services/Schedules/index.js` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `{ user: userId },`
    - `...(set && Object.keys(set).length > 0 ? { $set: set } : {}),`
    - `...(setOnInsert && Object.keys(setOnInsert).length > 0`
    - `? { $setOnInsert: setOnInsert }`
    - `: {}),`
    - `{ upsert: true, new: true },`
    - `findBalance: (userId) => mongoose.models.Balance.findOne({ user: userId }).lean(),`

- `api/server/services/ToolService.js` — **7** perdida(s), permitidas 0 (bloco 4, costura 3)
    - `* Build the OBO upstream-token closure once at this request boundary and pass`
    - `* the function into MCP handling, so `reinitMCPServer` never receives the raw`
    - `* Express request. `res` is forwarded so a rotated refresh token can be`
    - `* mirrored to the `refreshToken` cookie when the response is still writable.`
    - `conversationId: requestBody?.conversationId ?? req.body?.conversationId,`
    - `executionProfile: codeExecutionContext.executionProfile,`
    - `runtimeSessionHint: codeExecutionContext.runtimeSessionHint,`

- `client/src/components/Chat/Messages/Content/FilePreviewDialog.tsx` — **7** perdida(s), permitidas 0 (bloco 5, costura 2)
    - `const { refetch: previewOwned } = useFileDownload(user?.id ?? '', fileId, {`
    - `direct: false,`
    - `purpose: 'preview',`
    - `});`
    - `const { refetch: previewShared } = useSharedFileDownload(shareId, fileId, 'preview');`
    - `import { revokeDownloadURL, useFileDownload, useSharedFileDownload } from '~/data-provider';`
    - `import { getFileExtension, getPreviewKind, shouldUseSharedFileDownload } from './preview';`

- `client/src/components/Share/ShareView.tsx` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `const getActiveTargetIndex = useRecoilCallback(`
    - `({ snapshot }) =>`
    - `() => {`
    - `snapshot`
    - `.getLoadable(store.messagesSiblingIdxFamily(parentMessageId ?? SHARED_CONVO_KEY))`
    - `.getValue() ?? 0;`
    - `import { useRecoilState, useRecoilValue, useRecoilCallback } from 'recoil';`

- `client/src/components/SidePanel/Agents/OptionToggle.tsx` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `className={cn(`
    - `'rounded-md',`
    - `size === 'sm' ? 'size-6' : 'size-7',`
    - `disabled`
    - `? 'cursor-not-allowed text-text-tertiary opacity-60 hover:bg-transparent hover:text-text-tertiary'`
    - `: 'text-text-secondary hover:bg-surface-hover hover:text-text-secondary',`
    - `)}`

- `client/src/data-provider/Subagents/queries.test.ts` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `children: [{ status: 'running' }],`
    - `} as ParentSubagentIndex),`
    - `).toBe(2_000);`
    - `children: [{ status: 'dispatched' }],`
    - `} as ParentSubagentIndex),`
    - `).toBe(10_000);`
    - `refetchInterval: parentSubagentsRefetchInterval,`

- `client/src/hooks/SSE/useResumableSSE.ts` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `// A resumed subscribe attaches to an already-adopted stream (e.g. a deduped`
    - `// start request). A 404 means the job is gone — but the conversation may be`
    - `// persisted (the original completed and was cleaned up) or may never have`
    - `// existed (the winner died before persisting). Don't guess: reconcile against`
    - `// the server so a real conversation stays and a phantom is dropped.`
    - `queryClient.invalidateQueries({ queryKey: [QueryKeys.allConversations] });`
    - `persistedConversation,`

- `client/src/utils/tokens.ts` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `/** The tail (latest) message's own `estTokens`. When a stream is live the tail`
    - `*  is the in-flight response, already covered by `liveTokens`, so the estimate`
    - `*  path excludes this to avoid double-counting a resumed/partial response. */`
    - `const totals = { input: 0, output: 0, counted: 0, total: 0, estTokens: 0, containsAnchor: false };`
    - `/** The in-flight response, when streaming, is the branch tail and is covered by`
    - `*  `liveTokens`; expose its estimate so the estimate path can drop it. */`
    - `const tailEstTokens = index.get(tailId)?.estTokens ?? 0;`

- `packages/api/src/files/documents/libreoffice.spec.ts` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `/* The CONTRACT is that no error escapes: the dispatcher pipeline is the`
    - `* authoritative renderer and takes over. Whether the garbage buffer`
    - `* fails or "converts" is the binary's business — LibreOffice, when`
    - `* present, happily converts garbage into an empty PDF, so asserting`
    - `* null here only held on machines WITHOUT the binary (the CI), i.e.`
    - `* the assertion passed by vacuity and failed on every dev box that`
    - `* had soffice installed. */`

- `packages/api/src/mcp/oauth/tokens.ts` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `await onRefreshSuccess(storedTokens);`
    - `} catch (hookError) {`
    - `logger.warn(`${logPrefix} onRefreshSuccess callback failed`, hookError);`
    - `*  when none exists, matching the prior contract. The probe result is`
    - `*  intentionally not passed to `forceRefreshTokens` — the redemption`
    - `*  re-reads storage under its single-flight lock so it never replays a`
    - `*  refresh token that a concurrent refresh already consumed. */`

- `packages/api/src/stream/GenerationJobManager.ts` — **7** perdida(s), permitidas 0 (bloco 6, costura 1)
    - `private overflowEarlyEventBuffer(streamId: string, runtime: RuntimeJobState): void {`
    - `const droppedEvents = runtime.earlyEventBuffer.length;`
    - `const droppedBytes = runtime.earlyEventBufferBytes;`
    - ``[GenerationJobManager] Early event buffer overflow for ${streamId}; ` +`
    - ``discarded ${droppedEvents} buffered events (~${droppedBytes} bytes); ` +`
    - `'late subscribers will recover from durable/resume state',`
    - `options: { persistencePending?: boolean; failedPauseActionId?: string } = {},`

- `packages/api/src/utils/tokenizer.spec.ts` — **7** perdida(s), permitidas 0 (bloco 7, costura 0)
    - `{ label: 'an uninterrupted non-whitespace run', text: '_'.repeat(4 * 1024 + 1) },`
    - `{ label: 'an oversized input', text: 'word '.repeat(1024) },`
    - `{ label: 'multibyte input', text: '界'.repeat(4 * 1024 + 1) },`
    - `])('uses a conservative estimate without tokenizing $label', ({ text }) => {`
    - `const text = '_'.repeat(4 * 1024 + 1);`
    - `expect(counter(text)).toBe(Buffer.byteLength(text, 'utf8'));`
    - `expect(count).not.toHaveBeenCalled();`

- `packages/data-schemas/src/methods/message.ts` — **7** perdida(s), permitidas 0 (bloco 0, costura 7)
    - `import { HITL_MESSAGE_FILTER_FIELDS, RetentionMode } from 'librechat-data-provider';`
    - `options: { stampModelOutputOnInsert: boolean; unsetContextMeta: boolean },`
    - `options: { upsert: boolean; stampModelOutputOnInsert?: boolean; unsetContextMeta?: boolean },`
    - `content: { $elemMatch: partScope('') },`
    - `$set: { ...partPatch, attachments: merged },`
    - `status: task.status,`
    - `unfinished: { $ne: true },`

- `.github/workflows/agents-integration-tests.yml` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `name: Agents Integration Tests`
    - `# Runs the packages/api `src/agents/**` integration specs (e.g. the durable HITL`
    - `# checkpointer and cross-replica subagent delivery against real MongoDB and Redis). These`
    - `# are `*.integration.spec.ts`, which `test:ci` deliberately excludes — without this`
    - `# job they run nowhere and their regressions guard nothing.`
    - `run: npm run test:agents-integration`

- `api/server/services/Files/process.js` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `const { text, bytes, filepath: docFileURL } = documentText;`
    - `return await createTextFile({ text, bytes, filepath: docFileURL });`
    - `return await createTextFile({`
    - `text: configuredText.text,`
    - `bytes: configuredText.bytes,`
    - `extract: () => parseText({ req, file, file_id }),`

- `client/src/components/Chat/Input/DuringRunSendButton.tsx` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - `className={cn(`
    - `'size-theme-control rounded-theme-control-round bg-text-primary p-theme-compact text-text-primary outline-offset-4 trans…`
    - `)}`
    - `import { SendActions, SendIcon } from '@librechat/client';`
    - `import { cn } from '~/utils';`
    - `label: localize('com_ui_interrupt_steer'),`

- `client/src/components/Chat/Input/__tests__/PendingSteerChips.test.tsx` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - `const list = screen.getByRole('list', { name: 'com_ui_queued_messages' });`
    - `expect(list).not.toContainElement(screen.getByTestId('queued-caption'));`
    - `expect(list).toContainElement(screen.getByTestId('queued-message-row'));`
    - `import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';`
    - `import { escalatingSteerFamily } from '~/store/steer';`
    - `jest.mock('@librechat/client', () => ({`

- `client/src/components/Chat/Messages/Content/__tests__/AskUserQuestion.test.tsx` — **6** perdida(s), permitidas 0 (bloco 0, costura 6)
    - `popoverVisible: false,`
    - `collapsed: false,`
    - `liveAsk: null,`
    - `checked: [],`
    - `submitAnswer: jest.fn(),`
    - `ChatContext: jest.requireActual('react').createContext(null),`

- `client/src/components/Chat/Messages/Content/__tests__/ContentParts.integration.test.tsx` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `it('shows exactly one streaming cursor when a placeholder trails the fold', () => {`
    - `/** Providers append an empty TEXT slot after visible output. The cursor`
    - `*  belongs to the card (the run's tail is inside its span), and that`
    - `*  trailing slot looks like the initial waiting state from inside its own`
    - `*  segment — so without the ownership signal both render one. */`
    - `import { fireEvent, render, screen, within } from '@testing-library/react';`

- `client/src/components/Chat/Subagents/SubagentThreadPanel.tsx` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `/* The main chat form's own bottom rhythm: its composer clears the`
    - `viewport floor by the height of the disclaimer beneath it, and this`
    - `one clears it by the same, so the two surfaces end on one line when`
    - `the panel is open beside the thread. */`
    - `<div className="shrink-0 px-3 pb-10 pt-2">`
    - `import { renderAgentAvatar } from '~/utils';`

- `client/src/components/Messages/__tests__/ScrollToBottom.spec.tsx` — **6** perdida(s), permitidas 0 (bloco 4, costura 2)
    - `<RecoilRoot`
    - `initializeState={({ set }) => {`
    - `set(store.maximizeChatSpace, maximizeChatSpace);`
    - `>`
    - `import { RecoilRoot } from 'recoil';`
    - `import store from '~/store';`

- `client/src/components/Nav/Bookmarks/BookmarkNav.tsx` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - `buttonVariants({ variant: 'section-action', size: 'icon-xs' }),`
    - `'shrink-0',`
    - `isMenuOpen && 'bg-surface-active-alt text-text-primary',`
    - `import { useState, useId, useMemo, useCallback, memo } from 'react';`
    - `import { DropdownPopup, TooltipAnchor, buttonVariants } from '@librechat/client';`
    - `export default memo(BookmarkNav);`

- `client/src/components/SidePanel/Agents/Search/Action.tsx` — **6** perdida(s), permitidas 0 (bloco 4, costura 2)
    - `{isToolAuthenticated ? (`
    - `<CircleCheck className="h-4 w-4 text-green-500" aria-hidden="true" />`
    - `) : (`
    - `<KeyRound className="h-4 w-4" aria-hidden="true" />`
    - `import { Button } from '@librechat/client';`
    - `import { KeyRound, CircleCheck } from 'lucide-react';`

- `client/src/data-provider/__tests__/archiveAllMutation.test.tsx` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `await queryClient.fetchQuery(`
    - `[QueryKeys.archivedConversations, { isArchived: true }],`
    - `archivedQuery,`
    - `await queryClient.fetchQuery(`
    - `[QueryKeys.archivedConversations, { isArchived: true }],`
    - `archivedQuery,`

- `client/src/hooks/SSE/useResumeOnLoad.ts` — **6** perdida(s), permitidas 0 (bloco 4, costura 2)
    - `!resumableEnabled ||`
    - `!hasActiveJobForThisConvo ||`
    - `!conversationId ||`
    - `hasLiveSubmissionForThisConvo`
    - `import { useEffect, useRef, useState } from 'react';`
    - `import { useStreamStatus, useActiveJobs, streamStatusQueryKey } from '~/data-provider';`

- `client/src/utils/__tests__/groupToolCalls.test.ts` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `* empty label is the NORMAL state while generation is in flight. It must`
    - `* render exactly as the feature-off path does: a lone tool call stays a`
    - `* single (no group wrapper) and THINK parts stay standalone.`
    - `expect(grouped[1]).toMatchObject({ type: 'single' });`
    - `/** No labelPart anywhere, and crucially no 'tool-group' wrapper. */`
    - `expect(grouped.some((entry) => entry.type === 'tool-group')).toBe(false);`

- `client/src/utils/drafts.spec.ts` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `it('keeps a one-character snapshot when persistExact is set', () => {`
    - `setDraft({ id: 'convo-1', value: 'x', persistExact: true });`
    - `expect(getDraft('convo-1')).toBe('x');`
    - `expect(() =>`
    - `setDraft({ id: 'convo-1', value: 'draft text', persistExact: true }),`
    - `).not.toThrow();`

- `e2e/specs/mock/mermaid-artifacts.spec.ts` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `const artifactCard = messages.locator('[data-artifact-trigger^="mermaid-artifact-"]');`
    - `await expect(artifactCard).toHaveAttribute('aria-expanded', 'true');`
    - `await expect(artifactCard).toHaveClass(/\bw-fit\b/);`
    - `await expect(artifactCard.locator('.lucide-workflow').locator('..')).toHaveClass(`
    - `/\bbg-status-info-subtle\b/,`
    - `name: 'E2E HTML Artifact Click to open',`

- `fork-audit/travessia.json` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `"tag": "0.8.8-rc2",`
    - `"target": "8d463f44f",`
    - `"preMerge": "a9994b049",`
    - `"preMergeDescricao": "topo de release-060 antes do merge 9c9c7cad2 (16/09 19:39)",`
    - `"allowlist": "fork-audit/allowlist-0.8.8.json",`
    - `"targetDescricao": "upstream v0.8.8-rc2 = 2o pai de 8692f56ab. SHA, nao a tag: `librechat-v0.8.8-rc2` aponta para f9f1b2…`

- `otel/langfuse-fanout/go.sum` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `golang.org/x/net v0.56.0 h1:Rw8j/hFzGvJUZwNBXnAtf5sVDVt+65SK2C7IxCxZt5o=`
    - `golang.org/x/net v0.56.0/go.mod h1:D3Ku6r+V6JROoZK144D2XfMHFcMq/0zSfLelVTCFKec=`
    - `golang.org/x/sys v0.46.0 h1:noSf2Fq6F8DBgS+LysIkx7rIExoNHJsxOAtPp4rthXw=`
    - `golang.org/x/sys v0.46.0/go.mod h1:4GL1E5IUh+htKOUEOaiffhrAeqysfVGipDYzABqnCmw=`
    - `golang.org/x/text v0.39.0 h1:UbZz4pLOvn600D6Oh6GGEI6VAmndrEBLv8/6BEXzyus=`
    - `golang.org/x/text v0.39.0/go.mod h1:3UwRclnC2g0TU9x8PZiyfOajCd1zaUNHF9cvqcQZ+ZM=`

- `packages/api/src/admin/secrets.integration.spec.ts` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `path: 'langfuse.secretKey',`
    - `previewPath: 'langfuse.secretKeyPreview',`
    - `section: 'langfuse',`
    - `object: { publicKey: 'pk-lf-1', secretKey: SECRET },`
    - `siblingPath: 'langfuse.publicKey',`
    - `siblingValue: 'pk-lf-2',`

- `packages/api/src/agents/__tests__/run-summarization.test.ts` — **6** perdida(s), permitidas 0 (bloco 4, costura 2)
    - `// The tool-approval wiring (humanInTheLoop switch + PreToolUse hook) must engage ONLY for`
    - `// callers that implement the pause/resume lifecycle. AgentClient passes hitlCapable: true;`
    - `// the OpenAI-compatible + Responses controllers don't, so an approval-gated tool can't`
    - `// pause on a route with no approval surface or resume endpoint.`
    - `import type { CompactionSemanticIndex, SubagentTaskConfig } from '@librechat/agents';`
    - `import { Run, Providers, buildChildInputs, InMemorySubagentTaskStore } from '@librechat/agents';`

- `packages/api/src/agents/__tests__/skills.test.ts` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `.filter((msg) => msg.includes('truncated to'));`
    - `expect(truncWarns).toHaveLength(1);`
    - `expect(truncWarns[0]).toContain('"long-skill"');`
    - `expect(truncWarns[0]).toContain('was 400');`
    - `/* Short description is not flagged. */`
    - `description: longDesc,`

- `packages/api/src/agents/fading.ts` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `export { isAgentFadingTier, isAgentFadingTierEntries };`
    - `/** Latched tiers keyed by agent ID, the shape `RunConfig.fadingTiers` takes. */`
    - `export type RunFadingTiers = Record<string, IAgentFadingTier>;`
    - `* Rebuilds `RunConfig.fadingTiers` from persisted entries on a null-prototype`
    - `* record, so an agent ID such as `__proto__` stays an own key and can never`
    - `* touch the prototype chain.`

- `packages/api/src/agents/handlers.spec.ts` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - `const getSkillByName: ToolExecuteOptions['getSkillByName'] = jest.fn(async () => ({`
    - `_id: `${skillName}-id` as unknown as never,`
    - `name: skillName,`
    - `import type { PtcToolCallEvent } from 'librechat-data-provider';`
    - `req: { user: { id: 'user-1' } },`
    - `codeExecutionContext: params.codeExecutionContext,`

- `packages/api/src/agents/memory.ts` — **6** perdida(s), permitidas 0 (bloco 6, costura 0)
    - `return memories.withKeys`
    - `? `${memoryInstructions}\n\n# Existing memory about the user:\n${memories.withKeys}``
    - `: '';`
    - `const [{ withKeys, withoutKeys, totalTokens, tokenCountsByKey }, memoryEntries] =`
    - `await Promise.all([`
    - `memoryMethods.getFormattedMemories({`

- `packages/api/src/mcp/MCPManager.ts` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - ``${logPrefix} Internal: upstreamTokenProvider not plumbed for OBO tool call. ` +`
    - `'OBO requires a live upstream-token closure; the caller must construct one via ' +`
    - `'createOpenIDSessionTokenProvider() and forward it through callTool().',`
    - `import type { OboTokenResolver, OboTrustChecker, UpstreamTokenProvider } from '~/mcp/oauth/obo';`
    - `import { isAbortError } from '~/utils/errors';`
    - `callbacks: OAuthLifecycleRelay;`

- `packages/api/src/mcp/__tests__/MCPConnectionFactory.test.ts` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `const scopeA = mockMCPTokenStorage.forceRefreshTokens.mock.calls[0][0].singleFlightScope;`
    - `const scopeB = mockMCPTokenStorage.forceRefreshTokens.mock.calls[1][0].singleFlightScope;`
    - `expect(scopeA).toEqual(expect.any(String));`
    - `expect(scopeB).toEqual(expect.any(String));`
    - `expect(scopeA).not.toBe(scopeB);`
    - `import { MCPOAuthHandler, MCPTokenStorage, OboTokenResolutionError } from '~/mcp/oauth';`

- `packages/api/src/schedules/fire.ts` — **6** perdida(s), permitidas 0 (bloco 5, costura 1)
    - `// The GLOBAL fireConcurrency cap is enforced by claiming a unique capacity slot in`
    - `// the SAME insert that reserves the run, so it is decided by the DB rather than by`
    - `// a count read before the write. The allocator advances to the next free slot when`
    - `// another admission wins one, and reports 'capacity' only when genuinely saturated.`
    - `// Occupancy is read system-scoped so the cap stays global across tenants.`
    - `capacitySlot,`

- `packages/api/src/schedules/handlers.ts` — **6** perdida(s), permitidas 0 (bloco 3, costura 3)
    - `const [schedules, limits] = await Promise.all([`
    - `deps.methods.getSchedulesByUser(requestUser(req).id),`
    - `deps.getLimits(requestUser(req)),`
    - `import type { ScheduleMethods, ISchedule } from '@librechat/data-schemas';`
    - `fireNow: (schedule: FireableSchedule, limits: ScheduleLimits) => Promise<FireResult | null>;`
    - `schedules: schedules.map((schedule) => toWireSchedule(schedule, limits)),`

- `packages/api/src/stream/__tests__/GenerationJobManager.stream_integration.spec.ts` — **6** perdida(s), permitidas 0 (bloco 0, costura 6)
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: 'detached-redis' } } },`
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: ' live' } } },`
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: bigText } } },`
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: 'after-overflow' } } },`
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: bigText } } },`
    - `data: { id: 'step-1', delta: { content: { type: 'text', text: bigText } } },`

- `.github/workflows/deploy.yml` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`
    - `uses: actions/checkout@v5`
    - `uses: azure/login@v3`

- `.github/workflows/docker-publish.yml` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `cache-from: type=registry,ref=ghcr.io/${{ github.repository_owner }}/${{ matrix.image.image_name }}:buildcache-${{ matri…`
    - `cache-to: type=registry,ref=ghcr.io/${{ github.repository_owner }}/${{ matrix.image.image_name }}:buildcache-${{ matrix.…`
    - `outputs: type=image,"name=ghcr.io/${{ github.repository_owner }}/${{ matrix.image.image_name }},docker.io/${{ secrets.DO…`
    - `GHCR_IMAGE: ghcr.io/${{ github.repository_owner }}/${{ matrix.image.image_name }}`
    - `GHCR_IMAGE: ghcr.io/${{ github.repository_owner }}/${{ matrix.image.image_name }}`

- `api/server/middleware/abortMiddleware.spec.js` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `expect(mockSpendTokens).toHaveBeenCalledTimes(1);`
    - `expect(mockSpendTokens).toHaveBeenCalledWith(`
    - `expect.objectContaining({ context: 'incomplete', transactions: { enabled: false } }),`
    - `const { handleAbort, handleAbortError, spendCollectedUsage } = require('./abortMiddleware');`
    - `transactions: { enabled: false },`

- `api/server/routes/__tests__/convos.spec.js` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `expect(deleteAgentCheckpoints.mock.calls.map((call) => call[0])).toEqual([`
    - `['original'],`
    - `['gap-conversation'],`
    - `deleteAgentCheckpoints,`
    - `terminalPersistencePending: relatedReads === 1,`

- `api/server/services/Endpoints/agents/initialize.spec.js` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `isFatalAgentInitializationError: (error) =>`
    - `'AGENT_EXPECTED_MCP_TOOLS_UNAVAILABLE',`
    - `'resource_recovery_required',`
    - `'stateful_code_environment_not_allowed',`
    - `].includes(error?.code),`

- `client/src/components/Agents/tests/AgentDetailContent.spec.tsx` — **5** perdida(s), permitidas 0 (bloco 0, costura 5)
    - `jest.mock('@librechat/client', () => ({`
    - `isFavoriteAgent: jest.fn(() => false),`
    - `conversation: undefined,`
    - `newConversation: jest.fn(),`
    - `model_parameters: {},`

- `client/src/components/Artifacts/ArtifactCodeEditor.test.tsx` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `const utils = render(<ArtifactCodeEditor artifact={initial} monacoRef={monacoRef} />);`
    - `const rerenderWith = (next: Artifact) =>`
    - `utils.rerender(<ArtifactCodeEditor artifact={next} monacoRef={monacoRef} />);`
    - `return { ...utils, rerenderWith };`
    - `default: (props: { onChange?: (value: string | undefined) => void }) => {`

- `client/src/components/Chat/Input/accents.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `amber: 'border-amber-600/40 bg-amber-500/10 hover:bg-amber-700/10',`
    - `blue: 'border-blue-600/40 bg-blue-500/10 hover:bg-blue-700/10',`
    - `cyan: 'border-cyan-600/40 bg-cyan-500/10 hover:bg-cyan-700/10',`
    - `green: 'border-green-600/40 bg-green-500/10 hover:bg-green-700/10',`
    - `purple: 'border-purple-600/40 bg-purple-500/10 hover:bg-purple-700/10',`

- `client/src/components/Chat/Messages/Content/Parts/SteerPart.tsx` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `const imageFiles = useMemo(`
    - `() => files?.filter((file) => file.type?.startsWith('image/')) ?? [],`
    - `[files],`
    - `import { useShareContext } from '~/Providers';`
    - `import { cn } from '~/utils';`

- `client/src/components/Chat/Messages/Content/ToolApproval.tsx` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `className={cn(`
    - `'w-full resize-none rounded-md border bg-surface-primary p-2 font-mono text-xs',`
    - `editIsValid ? 'border-border-light' : 'border-red-500',`
    - `import { useEffect, useMemo, useState } from 'react';`
    - `import { Check, X, Pencil, MessageSquare, TriangleAlert } from 'lucide-react';`

- `client/src/components/Messages/Content/Mermaid/MermaidHeader.tsx` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `{showCode ? (`
    - `<Eye className="h-4 w-4" aria-hidden="true" />`
    - `) : (`
    - `<Code2 className="h-4 w-4" aria-hidden="true" />`
    - `import { Code2, Expand, Eye } from 'lucide-react';`

- `client/src/components/SidePanel/Agents/ActionsTable/Columns.tsx` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `get: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',`
    - `post: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',`
    - `put: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',`
    - `patch: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',`
    - `delete: 'bg-red-500/10 text-red-600 dark:text-red-400',`

- `client/src/components/SidePanel/Agents/Tools/ItemDialog/__tests__/McpSection.spec.tsx` — **5** perdida(s), permitidas 0 (bloco 0, costura 5)
    - `useAgentPanelContext: () => ({ mcpServersMap: mockMcpServersMap() }),`
    - `areAllToolsBackground: () => false,`
    - `requestScoped: true,`
    - `requestScoped: true,`
    - `requestScoped: true,`

- `client/src/data-provider/Subagents/queries.ts` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `export const parentSubagentsRefetchInterval = (index: ParentSubagentIndex | undefined): number =>`
    - `index?.children.some((child) => child.status === 'running') === true`
    - `? ACTIVE_THREAD_REFRESH_MS`
    - `: IDLE_PARENT_REFRESH_MS;`
    - `refetchInterval: parentSubagentsRefetchInterval,`

- `client/src/data-provider/mutations.ts` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `/* A conversation can hold several links (one per target message), so clearing the`
    - `badge optimistically is only a guess. Let the server, which derives `isShared``
    - `from the links that are actually left, settle it. Every cached page refetches:`
    - `the affected conversation is as likely to sit on page three as on page one. */`
    - `refetchType: 'all',`

- `client/src/store/sandbox.ts` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `export const sandboxStartingByToolCallId = atomFamily<boolean, string>({`
    - `key: 'sandboxStartingByToolCallId',`
    - `default: false,`
    - `});`
    - `import { atomFamily } from 'recoil';`

- `packages/api/src/agents/hitl/inspection.ts` — **5** perdida(s), permitidas 0 (bloco 0, costura 5)
    - `resolveCanonicalFileReferences,`
    - `fileReferenceInputs: input.fileReferenceInputs ?? [],`
    - `input: originalInput,`
    - `storedMessages: fileInspection.sanitizedInput.storedMessages,`
    - `submittedMessages: fileInspection.sanitizedInput.submittedMessages,`

- `packages/api/src/agents/steering/request.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `/** DELIBERATELY quote-independent: this exact 3-field hash is what EVERY`
    - `*  deployed replica version computes, so a lost-ACK retry can replay its`
    - `*  receipt no matter which replica wrote it or reads it. Quote identity is`
    - `*  enforced separately via `SteerReceipt.requestedQuotesFingerprint`, which`
    - `*  only quote-aware readers consult. */`

- `packages/api/src/endpoints/anthropic/llm.ts` — **5** perdida(s), permitidas 0 (bloco 4, costura 1)
    - `* Opus 5 rejects `xhigh`/`max` effort while thinking is disabled (400).`
    - `* `configureReasoning` returns before setting effort on the disabled path, so`
    - `* the value applied just above is the one that would ship — clamp it to the`
    - `* highest level the model accepts in that combination.`
    - `isThinkingDisabled,`

- `packages/api/src/insights/handlers.spec.ts` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `it('loads a bounded page for the authenticated tenant', async () => {`
    - `const getInsights = jest.fn().mockResolvedValue(emptyInsights);`
    - `const handler = createInsightsHandler({ isInsightsEnabled: insightsEnabled, getInsights });`
    - `import type { TInsightsResponse } from 'librechat-data-provider';`
    - `user: { id: 'admin-id', role: 'ADMIN', tenantId: 'tenant-a' },`

- `packages/api/src/mcp/registry/db/ServerConfigsDB.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `/** Normalizes legacy values that predate the current runtime config schemas. */`
    - `function normalizePersistedConfig(config: ParsedServerConfig): ParsedServerConfig {`
    - `const persistedConfig = config as ParsedServerConfig & {`
    - `headers?: Record<string, string> | null;`
    - `if (persistedConfig.headers !== null) {`

- `packages/api/src/protection/detectors/pattern.ts` — **5** perdida(s), permitidas 0 (bloco 3, costura 2)
    - `{ id: 'sk_prefix', label: 'sk- prefix token', pattern: /\b(sk-)[a-zA-Z0-9_-]+/ },`
    - `{ id: 'bearer_header', label: 'Bearer token', pattern: /\b(Bearer )[^\s"']+/i },`
    - `{ id: 'api_key_header', label: 'api-key header', pattern: /\b(api-key:?\s+)[^\s"']+/i },`
    - `import { RE2Set } from 're2js';`
    - `import type { MessageFilterPiiConfig, FilterPiiCustomPatternConfig } from 'librechat-data-provider';`

- `packages/api/src/schedules/erasure.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `* This is deliberately NOT the engine: it never claims, leases, fires, advances, or`
    - `* reconciles a run, so running it in every replica of a clustered deployment is safe and`
    - `* changes nothing about v1's single-process scheduling. It only re-drives`
    - `* `eraseScheduleIfDrained`, which re-checks drained-ness itself (no active run, no live`
    - `* lease) and is idempotent — concurrent sweepers race harmlessly.`

- `packages/data-schemas/src/methods/documentdb.spec.ts` — **5** perdida(s), permitidas 0 (bloco 5, costura 0)
    - `/** Names of variables initialized with array literals, so an indirect`
    - `* `const update = [...]; Model.updateOne(filter, update)` is still caught.`
    - `* Scope-naive by design: a false positive here names a variable that holds an`
    - `* array and is passed as an update, which deserves a look regardless. */`
    - `function collectArrayVariableNames(sourceFile: ts.SourceFile): Set<string> {`

- `packages/data-schemas/src/models/plugins/mongoMeili.spec.ts` — **5** perdida(s), permitidas 0 (bloco 0, costura 5)
    - `import mongoMeili, { MEILI_INDEX_SCHEMA_VERSION } from '~/models/plugins/mongoMeili';`
    - `name: 'meili_excluded_legacy_cleanup_v3',`
    - `_meiliCleanupVersion: { $exists: false },`
    - `name: 'meili_excluded_legacy_cleanup_v3',`
    - `_meiliCleanupVersion: { $exists: false },`

- `.github/workflows/helmcharts.yml` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `contents: write`
    - `GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}'`
    - `repository: ${{ github.actor }}/librechat-chart`
    - `repository: ${{ github.actor }}/librechat-chart`

- `api/app/clients/tools/util/fileSearch.js` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `logAxiosError({`
    - `message: 'Error encountered in `file_search` while querying file',`
    - `error,`
    - `const { generateShortLivedToken, logAxiosError } = require('@librechat/api');`

- `api/server/controllers/assistants/chat.contentFilter.spec.js` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `createAutoRefillTransaction: jest.fn(),`
    - `findBalanceByUser: jest.fn(),`
    - `upsertBalanceFields: jest.fn(),`
    - `encodeAndFormat: jest.fn(),`

- `api/server/middleware/abortMiddleware.js` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `getTransactionsConfig,`
    - `transactions,`
    - `transactions,`
    - `transactions,`

- `api/server/middleware/limiters/messageLimiters.js` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `const resetAt = limitedReq.rateLimit?.resetTime?.getTime?.();`
    - `const retryAfterSeconds = Number.isFinite(resetAt)`
    - `? Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))`
    - `: Math.max(1, Math.ceil(windowInMinutes * 60));`

- `api/server/routes/__tests__/mcp.spec.js` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `isMCPOAuthSecretReentryRequiredError: (error) =>`
    - `OAUTH_SECRET_REENTRY_REQUIRED: 'MCP_OAUTH_SECRET_REENTRY_REQUIRED',`
    - `code: 'MCP_OAUTH_SECRET_REENTRY_REQUIRED',`
    - `statusCode: 400,`

- `api/server/routes/code-environments.test.js` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `createCodeEnvironmentHttpHandlers: jest.fn(() => mockHandlers),`
    - `startCodeEnvironmentLifecycleReconciler: jest.fn(),`
    - `jest.mock('~/server/middleware/limiters/code', () => ({`
    - `jest.mock('~/models', () => ({ isAgentTriggerPrincipalActive: jest.fn() }));`

- `client/src/components/Artifacts/__tests__/DownloadArtifact.test.tsx` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `import { TOOL_ARTIFACT_TYPES } from '~/utils/artifacts';`
    - `default: () => ({ fileKey: 'index.html', files: {}, template: 'static', sharedProps: {} }),`
    - `useCodeState: () => ({ currentCode: undefined }),`
    - `useAttachmentLink: () => ({ handleDownload: mockFileDownload }),`

- `client/src/components/Chat/Input/InFlightSteers.tsx` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `import { useToastContext } from '@librechat/client';`
    - `import { X, Zap, ZapOff, Clock, Pencil, ChevronUp, ChevronDown } from 'lucide-react';`
    - `import { carriedSteerContext, cn } from '~/utils';`
    - `icon: <Clock className="h-4 w-4 text-cyan-500" aria-hidden="true" />,`

- `client/src/components/Chat/Input/InterruptSteerButton.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* Always-visible composer control with one fixed meaning: stop writing now,`
    - `* keep what is written, and steer from here. Distinct from the send button's`
    - `* hovercard, whose primary action follows the user's during-run preference —`
    - `* this one never changes what it does.`

- `client/src/components/Chat/Input/__tests__/ChatForm.attachments.spec.tsx` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `import { render, screen, waitFor } from '@testing-library/react';`
    - `import type { ChatFormValues } from '~/common';`
    - `import ChatForm from '../ChatForm';`
    - `ask: () => undefined,`

- `client/src/components/Chat/Input/__tests__/appearanceTokens.spec.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `['SendButton.tsx', ['size-theme-control', 'rounded-theme-control-round', 'p-theme-compact']],`
    - `['StopButton.tsx', ['size-theme-control', 'rounded-theme-control-round', 'p-theme-compact']],`
    - `'DuringRunSendButton.tsx',`
    - `['size-theme-control', 'rounded-theme-control-round', 'p-theme-compact'],`

- `client/src/components/Chat/Messages/Content/__tests__/MemoryInfo.test.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `const errorContainer = errorMessage.closest('[role="alert"]');`
    - `expect(errorContainer).toHaveClass('bg-status-error-subtle');`
    - `expect(errorContainer).toHaveClass('text-status-error');`
    - `expect(errorContainer).toHaveClass('border-status-error-border');`

- `client/src/components/Chat/Messages/Content/__tests__/ToolCallGroup.test.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `expect(screen.getByRole('button', { name: 'Used 2 tools' })).toHaveAttribute(`
    - `'aria-expanded',`
    - `'true',`
    - `useMCPServerNames: () => mcpServerNames,`

- `client/src/components/Chat/Steering/Receipt.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `/** Amber-500 is the steering identity (the in-flight Zap), but it reads weak`
    - `*  on white; 600 carries the same identity at legible contrast in light. */`
    - `const AMBER_ICON = 'text-amber-600 dark:text-amber-500';`
    - `const AMBER_DOT = 'bg-amber-600 dark:bg-amber-500';`

- `client/src/components/Conversations/PinnedSection.tsx` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `import { memo, useMemo } from 'react';`
    - `import type { TConversation } from 'librechat-data-provider';`
    - `import { useActiveJobs } from '~/data-provider';`
    - `import { cn } from '~/utils';`

- `client/src/components/Files/DeleteIconButton.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `<Button`
    - `className="bg-surface-destructive p-3 hover:bg-surface-destructive-hover"`
    - `onClick={onClick}`
    - `>`

- `client/src/components/Messages/Content/Mermaid/Export.test.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `expect(`
    - `within(screen.getByRole('menu')).getByText('com_ui_mermaid_exporting_png'),`
    - `).toBeVisible();`
    - `import { act, render, screen, waitFor, within } from '@testing-library/react';`

- `client/src/components/Plugins/Store/PluginAuthForm.tsx` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `<span`
    - `id={`${authField}-hint`}`
    - `aria-live="polite"`
    - `className="text-amber-600 dark:text-amber-500"`

- `client/src/components/SidePanel/Agents/Tools/ToolCard.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `<BadgeCheck`
    - `className="size-4 shrink-0 fill-emerald-500 text-white dark:text-surface-primary"`
    - `strokeWidth={2}`
    - `import { BadgeCheck, Check, Globe, Info, Settings, Star, User } from 'lucide-react';`

- `client/src/components/SidePanel/Agents/Tools/ToolsMarketplaceDialog.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `/** An unselected, toolless MCP server normally needs its setup dialog.`
    - `*  An authorized request-scoped server is already ready and attaches via`
    - `*  its runtime wildcard; a selected toolless server must remain removable. */`
    - `import MarketplaceSidebar from './MarketplaceSidebar';`

- `client/src/components/SidePanel/Agents/Tools/__tests__/ToolsMarketplaceDialog.spec.tsx` — **4** perdida(s), permitidas 0 (bloco 0, costura 4)
    - `permissions: { mcp: true, skills: false },`
    - `isConnected: false,`
    - `requestScoped: true,`
    - `requestScoped: true,`

- `client/src/hooks/Chat/useNewChat.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `/** `newConversation` empties the composer, but the unsaved-chat draft key outlives it and`
    - `* `useAutoSave` restores from that key on the way in, so an unsent paste came back on every`
    - `* later new chat. Dropping the key first makes an explicit new chat an actual clean slate,`
    - `* for the text draft and its attachments alike. Per-conversation drafts are untouched.`

- `client/src/hooks/Messages/useLatestMessage.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `return useRecoilCallback(`
    - `({ snapshot }) =>`
    - `(): TMessage | null => {`
    - `import { selectorFamily, useRecoilValue, useRecoilCallback } from 'recoil';`

- `client/src/utils/__tests__/activityLabels.spec.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `const parallel = {`
    - `...(toolPart('t2') as object),`
    - `groupId: 'g1',`
    - `parallel,`

- `e2e/specs/mock/schedules-execution.spec.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `const existing = list.data?.[0];`
    - `if (existing?.id) {`
    - `return existing;`
    - `body: { name: uniqueName('E2E Agent'), provider: 'Mock Provider A', model: 'mock-model-a' },`

- `packages/api/src/agents/hitl/hooks.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* Inert unless tool approval is enabled AND the caller is HITL-capable — hooks only run inside`
    - `* the `PreToolUse` fold of an HITL run (see {@link buildToolApprovalHooks} /`
    - `* `buildHITLRunWiring`). They compose with, and can only tighten, the static`
    - `* `endpoints.agents.toolApproval` policy.`

- `packages/api/src/agents/hitl/policy.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* The BYOM activation adds only `enabled: true, mode: 'bypass'`; an agent-scoped`
    - `* hook supplies the risky coding decisions. This avoids prompting managed sibling`
    - `* agents in the same graph. An explicit endpoint `enabled: false` remains the`
    - `* administrator emergency override. `agent`/`skills` are accepted but not yet merged.`

- `packages/api/src/agents/hitl/protection.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `if (!hasResumeContentProtection(input.appConfig)) {`
    - `return { resolvedFiles: [] };`
    - `const resolvedFiles = await assertResumeModelBoundContentAllowed(`
    - `filter: { agent_id: { $in: string[] } },`

- `packages/api/src/agents/skills.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* Per-entry description cap applied by `formatSkillCatalog` before the`
    - `* catalog is injected into agent context. `@librechat/agents` truncates`
    - `* silently, so this mirrors the default so we can warn when authors' skill`
    - `* descriptions will not reach the model verbatim.`

- `packages/api/src/agents/steering/media.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `const fileDocs = ids`
    - `.map((id) => docsById.get(id))`
    - `.filter((doc): doc is IMongoFile => doc != null);`
    - `import type { TFile } from 'librechat-data-provider';`

- `packages/api/src/auth/openid/recovery.ts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `if (typeof req?.session?.reload === 'function') {`
    - `const reload = req.session.reload.bind(req.session);`
    - `await new Promise<void>((resolve, reject) => {`
    - `reload((error?: Error | null) => (error ? reject(error) : resolve()));`

- `packages/api/src/endpoints/anthropic/helpers.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `* sending an explicit disabled config rather than leaving the field unset.`
    - `* This returns before effort is applied, which is why the Opus 5 effort cap`
    - `* is enforced by the caller.`
    - `requiresExplicitThinkingDisabled,`

- `packages/api/src/protection/runtime.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `logger.info(`
    - ``[content-filter] Audit-only finding ${JSON.stringify(auditMetadata)}`,`
    - `auditMetadata,`
    - `import { logger } from '@librechat/data-schemas';`

- `packages/api/src/stream/implementations/InMemoryJobStore.ts` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `sourceProtocol !== 2 ||`
    - `candidate == null ||`
    - `!recoveredSteerPayloadMatches(candidate, recoveredSteerPayload)`
    - `checkpointNamespace: String(createdAt),`

- `packages/client/src/components/Radio.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `// height rather than stretching between the container's insets. INDICATOR_INSET`
    - `// reproduces the `inset-y-1` of the single-row default exactly, so switching a`
    - `// group to `wrap` does not change how it looks on a row that still fits.`
    - `height: `${selectedButton.offsetHeight - INDICATOR_INSET * 2}px`,`

- `packages/client/src/theme/context/ThemeProvider.tsx` — **4** perdida(s), permitidas 0 (bloco 3, costura 1)
    - `if (legacyThemeRGB) {`
    - `applyTheme(legacyThemeRGB, root);`
    - `root.dataset.theme = themeDefinition.name;`
    - `import { fromLegacyTheme, resolveTheme, validateThemeDefinition } from '../registry';`

- `packages/client/src/theme/utils/createTailwindColors.js` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* `--x-alpha` variable that is multiplied by Tailwind's opacity modifier.`
    - `* shadcn-compatible tokens still hold HSL triplets, so they are wrapped in`
    - `* `hsl(...)`; any direct `var(--token)` usage in plain CSS must wrap the channel`
    - `* triplet itself, e.g. `color: rgb(var(--text-primary))`.`

- `scripts/static-checks.mts` — **4** perdida(s), permitidas 0 (bloco 4, costura 0)
    - `* Executado via `tsx`, não por `node` direto: o type-stripping nativo exige`
    - `* Node com o amaro compilado, e um binário sem ele recusa `.mts` com`
    - `* ERR_NO_TYPESCRIPT mesmo sob --experimental-strip-types. O hook de`
    - `* pre-commit e os scripts npm chamam o mesmo runner, pela mesma razão (`.mts` keeps ESM semantics under`

- `.github/workflows/deploy-dev.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/eslint-ci.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/generate_embeddings.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/gitnexus-cleanup-pr.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/gitnexus-pr-command.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/i18n-unused-keys.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `.github/workflows/unused-packages.yml` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `# labschat: upstream workflow NEUTERED (manual-dispatch only).`
    - `# Kept in-tree so `merge=ours` engages on upstream-tag merges (see docs/labschat-merge-tiers.md).`
    - `# Do not auto-run on labschat; build labschat's own CI separately.`

- `api/server/controllers/agents/client.test.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `modelCallbacks: [`
    - `fadingTier: { v: 1, budgetTokens: 20_000, masked: true },`
    - `modelCallbacks: [expect.objectContaining({ name: 'librechat-model-bound-content-filter' })],`

- `api/server/controllers/agents/responses.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `handleExecutionError: (error) => handleExecutionError({ error, res, appConfig }),`
    - `loadTools: async (toolNames, agentId, _configurable, callerCapabilityProjection) => {`
    - `loadTools: async (toolNames, agentId, _configurable, callerCapabilityProjection) => {`

- `api/server/routes/code-environments.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `const mongoose = require('mongoose');`
    - `startCodeEnvironmentLifecycleReconciler,`
    - `const { codeEnvironmentPairingLimiter } = require('~/server/middleware/limiters/code');`

- `api/server/routes/mcp.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `const { invalidateCachedTools } = require('~/server/services/Config');`
    - `tokens: storedTokens,`
    - `tokens: storedTokens,`

- `api/server/services/Tools/mcp.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `UNREACHABLE: 'unreachable',`
    - `failureReason: MCP_REINITIALIZE_FAILURE_REASONS.UNREACHABLE,`
    - `failureReason: MCP_REINITIALIZE_FAILURE_REASONS.UNREACHABLE,`

- `client/src/components/Chat/Input/__tests__/QuoteButton.test.tsx` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { RecoilRoot } from 'recoil';`
    - `import { render, screen, fireEvent } from '@testing-library/react';`
    - `visibility: 'visible',`

- `client/src/components/Chat/Messages/Content/Parts/LogLink.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `const handleDownload = async (`
    - `event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>,`
    - `): Promise<boolean> => {`

- `client/src/components/Chat/Messages/Content/Parts/__tests__/PtcToolTrace.test.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `expect(screen.getByText('write_file')).toBeInTheDocument();`
    - `/* Twice by design: the visible cell plus the screen-reader status. */`
    - `expect(screen.getAllByText('running')).toHaveLength(2);`

- `client/src/components/Chat/Messages/Content/Parts/__tests__/SubagentCall.test.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `jest.mock('~/Providers', () => ({ useAgentsMapContext: () => ({}) }));`
    - `jest.mock('~/components/Share/MessageIcon', () => ({ __esModule: true, default: () => null }));`
    - `jest.mock('~/hooks/MCP', () => ({ useMCPServerNames: () => [] }));`

- `client/src/components/Chat/Messages/Content/ToolCall.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `className="relative my-1.5 flex h-5 shrink-0 items-center gap-2.5"`
    - `data-testid="tool-call"`
    - `data-tool-call-id={toolCallId}`

- `client/src/components/Chat/Messages/Content/__tests__/AskUserQuestionCollapse.test.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `expect(screen.getByLabelText('Expand')).toBeInTheDocument();`
    - `fireEvent.click(screen.getByLabelText('Close'));`
    - `/** Dismiss exits answer mode entirely, exactly as the popover’s × did. */`

- `client/src/components/Chat/Messages/Content/__tests__/Wakeup.test.tsx` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { fireEvent, render, screen } from '@testing-library/react';`
    - `useMCPIconMap: () => ({}),`
    - `useMCPServerNames: () => ({}),`

- `client/src/components/Chat/Messages/Content/animate.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `wordSegmenter =`
    - `typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'`
    - `? new Intl.Segmenter(undefined, { granularity: 'word' })`

- `client/src/components/Chat/Messages/ui/MessageRow.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `/** Full-width block without the author header or user bubble — for rows`
    - `*  whose body carries its own header (e.g. wake-up task cards). */`
    - `plain?: boolean;`

- `client/src/components/Nav/Settings/CodeEnvironments.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `// prettier-ignore`
    - `const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;`
    - `const command = `librechat-code pair ${shellQuote(pairing.endpoint)} ${shellQuote(pairing.code)} --worker-id ${shellQuot…`

- `client/src/components/SidePanel/Agents/ModelPanel.test.tsx` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { Providers } from 'librechat-data-provider';`
    - `import { fireEvent, render } from '@testing-library/react';`
    - `model_parameters: {},`

- `client/src/components/SidePanel/Agents/Tools/items/selectors.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `* request-scoped servers (runtime `{{LIBRECHAT_BODY_*}}` placeholders) whose`
    - `* tools cannot be enumerated outside a chat turn, so per-tool selection is`
    - `* impossible and the server must be attached as a whole.`

- `client/src/components/SidePanel/Schedules/ScheduleDialog.tsx` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { useMemo, useRef } from 'react';`
    - `onError: () => {`
    - `message: localize(status === 409 ? 'com_ui_schedule_conflict' : 'com_ui_error'),`

- `client/src/data-provider/Agents/mutations.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `predicate: (query) =>`
    - `query.queryKey[2] === 'expanded' &&`
    - `hasEdgeWithAgent(query.state.data, variables.agent_id),`

- `client/src/hooks/Input/useAutoSave.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `// Move the pending text draft to the new conversationId, falling back to the current`
    - `// text area value when there was no pending draft to carry over`
    - `if (!migrateTextDraft(pendingDraftId, conversationId) && textAreaRef?.current?.value) {`

- `e2e/setup/fake-model.js` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `toolNames: collectToolNames(agentContext ? [agentContext] : []),`
    - `write: `printf ${STATEFUL_CODE_VALUE} > /mnt/data/librechat-bridge-state.txt && cat /mnt/data/librechat-bridge-state.txt…`
    - `read: 'cat /mnt/data/librechat-bridge-state.txt',`

- `e2e/specs/mock/quotes.spec.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `return { node, index: (node.nodeValue ?? '').indexOf(text) };`
    - `const start = findText(from);`
    - `const end = findText(to);`

- `e2e/specs/mock/steering-escalation.spec.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `// Relabelled IN PLACE: still exactly one bubble with the same text, and`
    - `// an interrupting steer no longer offers its escalation control.`
    - `await expect(inFlightSteers(page)).toHaveCount(1);`

- `otel/langfuse-fanout/cmd/langfuse-fanout/main.go` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `return mediaType == "application/octet-stream" ||`
    - `mediaType == "application/pdf" ||`
    - `strings.HasPrefix(mediaType, "image/") ||`

- `otel/langfuse-fanout/go.mod` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `golang.org/x/net v0.56.0 // indirect`
    - `golang.org/x/sys v0.46.0 // indirect`
    - `golang.org/x/text v0.39.0 // indirect`

- `packages/api/src/agents/backgroundCompletionWakeup.spec.ts` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { AGENT_TRIGGER_WORKER_CAPABILITY_BACKGROUND_COMPLETION_V1 } from '@librechat/data-schemas';`
    - `getConvo: jest.fn(async () => ({ tenantId: 'tenant-1' })),`
    - `requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_BACKGROUND_COMPLETION_V1,`

- `packages/api/src/agents/steering/__tests__/media.spec.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `expect(client.processAttachments).toHaveBeenCalledWith(expect.anything(), [`
    - `secondDoc,`
    - `imageDoc,`

- `packages/api/src/auth/openid/session.ts` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `waitForOpenIDRefreshFlight: (args: { key?: string | null }) => Promise<TokenResult | null>;`
    - `assertLeaseOwned: () => assertOpenIDRefreshFlightAvailable(publicationGeneration),`
    - `error: error instanceof Error ? error : new Error('OpenID session refresh failed'),`

- `packages/api/src/stream/__tests__/deltaCoalescing.stream_integration.spec.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `const batchFrames = rawFrames.filter((frame) => frame.type === 'chunk_batch');`
    - `expect(batchFrames).toHaveLength(1);`
    - `expect(batchFrames[0].count).toBe(5);`

- `packages/client/src/components/CheckboxButton.tsx` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `'group relative inline-flex items-center justify-center gap-theme-compact',`
    - `'rounded-theme-control-round border border-border-medium text-sm font-medium',`
    - `'size-theme-control max-w-fit p-theme-compact transition-all md:w-full md:px-theme-normal',`

- `packages/client/src/components/DataTable/DataTable.tsx` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import { ArrowUp, ArrowDown, ArrowDownUp, Inbox, SearchX } from 'lucide-react';`
    - `asc: <ArrowUp className="size-3.5" />,`
    - `desc: <ArrowDown className="size-3.5" />,`

- `packages/data-schemas/src/methods/userGroup.spec.ts` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `get: jest.fn(async (key: string) => store.get(key)),`
    - `get: jest.fn(async () => {`
    - `get: jest.fn(async () => {`

- `packages/data-schemas/src/migrations/mcpAuthorityIndexes.ts` — **3** perdida(s), permitidas 0 (bloco 3, costura 0)
    - `const name = await connection`
    - `.db!.collection(definition.collection)`
    - `.createIndex(definition.keys, { name: definition.name });`

- `packages/data-schemas/src/types/convo.ts` — **3** perdida(s), permitidas 0 (bloco 0, costura 3)
    - `import type { TSubagentThreadLineage } from 'librechat-data-provider';`
    - `v: 1;`
    - `status: 'pending' | 'claimed' | 'closed';`

- `.github/workflows/sync-helm-chart-tags.yml` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `workflow_dispatch: {}`
    - `PUSH_TAGS: 'true'`

- `api/app/clients/specs/BaseClient.test.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `const { Constants, ContentTypes } = require('librechat-data-provider');`
    - `const { ContentFilterError } = require('@librechat/api');`

- `api/server/controllers/agents/__tests__/openai.spec.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `createMCPRuntimeRequestBody: ({ messageId, conversationId, parentMessageId }) => ({`
    - `isFatalAgentInitializationError: (error) =>`

- `api/server/controllers/agents/__tests__/request.resumeMetadata.spec.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `createMCPRuntimeRequestBody: ({ messageId, conversationId, parentMessageId }) => ({`
    - `res,`

- `api/server/controllers/agents/__tests__/responses.unit.spec.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `createMCPRuntimeRequestBody: ({ messageId, conversationId, parentMessageId }) => ({`
    - `isFatalAgentInitializationError: (error) =>`

- `api/server/controllers/agents/openai.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `handleExecutionError: (error) => handleExecutionError({ error, res, context, appConfig }),`
    - `loadTools: async (toolNames, agentId, _configurable, callerCapabilityProjection) => {`

- `api/server/controllers/mcp.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `isMCPOAuthSecretReentryRequiredError,`
    - `error: MCPErrorCodes.OAUTH_SECRET_REENTRY_REQUIRED,`

- `api/server/routes/__test-utils__/convos-route-mocks.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `getJob: jest.fn().mockResolvedValue(null),`
    - `deleteAgentCheckpoints: jest.fn(),`

- `api/server/routes/settings.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `const { createToolFavoritesHandlers } = require('@librechat/api');`
    - `const { getToolFavorites, addToolFavorite, removeToolFavorite } = require('~/models');`

- `api/server/routes/skills.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `blockFilteredSkillFile,`
    - `originalName: file.originalname,`

- `api/server/services/Files/Code/crud.spec.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `url: 'https://code-stateful.example.com/sessions/session-1/objects/file-1?kind=agent&id=agent-abc',`
    - `url: expect.stringContaining('/sessions/stateful-session/objects/stateful-file'),`

- `api/server/services/__tests__/ToolService.spec.js` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `isFatalAgentInitializationError: (error) =>`
    - `toolNames: [AgentConstants.READ_FILE],`

- `client/src/components/Chat/Input/__tests__/InFlightSteers.test.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `jest.mock('@librechat/client', () => ({`
    - `default: ({ open, fileName }: { open: boolean; fileName: string }) =>`

- `client/src/components/Chat/Messages/Content/__tests__/EditContentParts.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { ContentTypes } from 'librechat-data-provider';`
    - `getMessages: () => [parentMessage, message],`

- `client/src/components/Chat/Messages/MinimalHoverButtons.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { Button, Clipboard, CheckMark, TooltipAnchor } from '@librechat/client';`
    - `import { useLocalize, useCopyToClipboard, hasCopyableText } from '~/hooks';`

- `client/src/components/Chat/Messages/__tests__/HoverActions.streaming.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `jest.mock('~/components/Chat/Messages/Content/ContentParts', () => ({`
    - `default: ({ content }: { content?: TMessage['content'] }) => {`

- `client/src/components/Chat/Presentation.test.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `useParentSubagentsQuery: (conversationId: string, config?: unknown) =>`
    - `enabled: true,`

- `client/src/components/Chat/Subagents/ParentSubagentsProvider.test.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { act, render } from '@testing-library/react';`
    - `enabled: true,`

- `client/src/components/Chat/Subagents/ParentSubagentsProvider.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { createContext, useCallback, useContext, useMemo } from 'react';`
    - `import type { ParentSubagentIndex, ParentSubagentSummary } from 'librechat-data-provider';`

- `client/src/components/Conversations/Conversations.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { Spinner, useMediaQuery } from '@librechat/client';`
    - `import { groupConversationsByDate, cn } from '~/utils';`

- `client/src/components/Conversations/Convo.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { Link2, Pin } from 'lucide-react';`
    - `import { useGetStartupConfig, useUpdateConversationMutation } from '~/data-provider';`

- `client/src/components/Sharing/GenericGrantAccessDialog.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { Share2Icon, Users, Link, CopyCheck, UserCheck, AlertCircle } from 'lucide-react';`
    - `import { computeShareChanges, dedupeNewShares } from './shareChanges';`

- `client/src/components/SidePanel/Agents/Advanced/AdvancedPanel.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { useMemo, useState } from 'react';`
    - `import StatefulSessions from './StatefulSessions';`

- `client/src/components/SidePanel/Agents/Tools/ItemDialog/__tests__/BuiltinSection.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `useGetAgentsConfig: () => ({ agentsConfig: undefined }),`
    - `jest.mock('~/data-provider', () => ({ useVerifyAgentToolAuth: () => ({ data: undefined }) }));`

- `client/src/components/SidePanel/Agents/Tools/hooks.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `permissions: { mcp: hasMcpAccess, skills: skillsPermission },`
    - `export function useResolvedSkills(pageSkills?: TSkillSummary[]): TSkillSummary[] | undefined {`

- `client/src/components/SidePanel/Agents/Tools/items/__tests__/catalog.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `permissions: { mcp: true, skills: true },`
    - `permissions: { mcp: false, skills: true },`

- `client/src/components/SidePanel/Schedules/__tests__/ScheduleDialog.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { render, screen, waitFor, within } from '@testing-library/react';`
    - `useCreateScheduleMutation: () => ({ mutate: mockMutate, isLoading: false }),`

- `client/src/data-provider/CodeEnvironments.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';`
    - `import { MutationKeys, QueryKeys, dataService } from 'librechat-data-provider';`

- `client/src/data-provider/Skills/__tests__/mutations.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { useCreateSkillMutation } from '../mutations';`
    - `import { useSkillsInfiniteQuery } from '../queries';`

- `client/src/hooks/Chat/__tests__/useSteering.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { TConversation, TMessage } from 'librechat-data-provider';`
    - `import useSteering from '../useSteering';`

- `client/src/hooks/Chat/useSteerConvert.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { useCallback } from 'react';`
    - `import { appendAppliedSteerIds, carriedSteerContext, insertQueuedOrigin } from '~/utils';`

- `client/src/hooks/Messages/index.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `export { hasCopyableText } from './useCopyToClipboard';`
    - `export { default as useScrollbarGutter } from './useScrollbarGutter';`

- `helm/librechat/Chart.yaml` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `version: 2.0.9`
    - `appVersion: "v0.8.8-rc2"`

- `packages/api/src/admin/code.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `user: { id: 'admin-1', role: 'ADMIN' },`
    - `body: JSON.stringify({ workerId: 'vm-1' }),`

- `packages/api/src/agents/hitl/runtime.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { HookRegistry } from '@librechat/agents';`
    - `import { buildHITLRunWiring } from './runtime';`

- `packages/api/src/agents/subagentCompletionWakeup.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `retryAfter: '1',`
    - `retryAfter: '1',`

- `packages/api/src/agents/subagentThreads.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `leaseTtlMs: 60,`
    - `ownerDrainTimeoutMs: 1_000,`

- `packages/api/src/agents/tools.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { AgentToolOptions, GraphEdge } from 'librechat-data-provider';`
    - `description: buildBashExecutionToolDescription(descriptionOpts),`

- `packages/api/src/app/service.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `overrides: { endpoints: ['untrusted-override'] },`
    - `endpoints: ['untrusted-override'],`

- `packages/api/src/code/config.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { mergeAccessibleCodeEnvironments } from './config';`
    - `true,`

- `packages/api/src/code/http.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { CodeBridgeFetch } from './bridge';`
    - `controlPlanes: principalAuthEnabled() ? principalControlPlanes(appConfig) : [],`

- `packages/api/src/files/filter.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { RegexLike } from 'librechat-data-provider';`
    - `export function filterFilesByEndpointRuntimeConfig(`

- `packages/api/src/images/authorization.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { IAgent, IAssistant, SystemCapability } from '@librechat/data-schemas';`
    - `query: FilterQuery<IAssistant>,`

- `packages/api/src/insights/handlers.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `export function createInsightsAccessHandler({ isInsightsEnabled }: InsightsAccessHandlerDeps) {`
    - `export function createInsightsHandler({ isInsightsEnabled, getInsights }: InsightsHandlerDeps) {`

- `packages/api/src/mcp/__tests__/MCPConnectionFetchTools.test.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `toolListRefreshPromise: Promise<void> | null;`
    - `toolListRefreshPromise: Promise<void> | null;`

- `packages/api/src/mcp/registry/MCPServersRegistry.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { canBackfillSharedServerInstructions } from '~/mcp/utils';`
    - `decode: async (raw) => JSON.parse(await decryptV2(raw)),`

- `packages/api/src/skills/sync/github.spec.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `errorMessage: 'Stale mirror deletion failed: skill file deletion unavailable',`
    - `deleteSkill: jest.fn(async () => {`

- `packages/api/src/stream/implementations/RedisJobStore.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { ContentTypes, getRunStepDurationMs } from 'librechat-data-provider';`
    - `settlers: Array<{ resolve: (appended: boolean) => void; reject: (err: unknown) => void }>;`

- `packages/client/src/components/DataTable/DataTable.spec.tsx` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `Inbox: ({ className }: { className?: string }) => (`
    - `SearchX: ({ className }: { className?: string }) => (`

- `packages/data-provider/src/api-endpoints.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `export const agentQueuedTurns = () => agentQueuedTurnsRoot;`
    - `export const insights = () => `${BASE_URL}/api/admin/insights`;`

- `packages/data-provider/src/config.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import { MAX_SUBAGENTS, MAX_SUBAGENTS_CEILING } from './limits';`
    - `import { isActionTool } from './types/assistants';`

- `packages/data-provider/src/data-service.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `export const getAgentVersions = ({ agent_id }: { agent_id: string }): Promise<a.Agent[]> => {`
    - `export function enqueueAgentQueuedTurn(`

- `packages/data-provider/src/schemas.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { TMessageContentParts, AgentSubagentGraph, FunctionTool } from './types/assistants';`
    - `v: z.literal(1),`

- `packages/data-provider/src/types.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `import type { CodeEnvironmentUserConfigSchema, CodeEnvironmentUserSettings } from './config';`
    - `import type { Agent, EToolResources, StatefulCodeEnvironment } from './types/assistants';`

- `packages/data-schemas/src/methods/conversation.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `suspension: conversation.agentEventActorSuspension ?? null,`
    - `status: 'pending' as const,`

- `packages/data-schemas/src/methods/queuedTurn.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `findQueuedTurnsNeedingDelivery: (limit?: number) => Promise<AgentQueuedTurnRecord[]>;`
    - `deliveryState: 'pending',`

- `packages/data-schemas/src/models/plugins/mongoMeili.ts` — **2** perdida(s), permitidas 0 (bloco 0, costura 2)
    - `name: 'meili_excluded_legacy_cleanup_v3',`
    - `_meiliCleanupVersion: { $exists: false },`

- `.github/workflows/codegraph-e2e-votes.yml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `key: build-client-app-e2e-${{ runner.os }}-${{ hashFiles('package.json', 'package-lock.json', 'client/src/**', 'client/p…`

- `.github/workflows/config-review.yml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `workflow_dispatch: {}`

- `.github/workflows/playwright-bombadil.yml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `key: build-client-app-e2e-${{ runner.os }}-${{ hashFiles('package.json', 'package-lock.json', 'client/src/**', 'client/p…`

- `.github/workflows/playwright-mock.yml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `workflow_dispatch: {}`

- `.github/workflows/retry-docker-builds.yml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `workflow_dispatch: {}`

- `api/app/clients/prompts/createContextHandlers.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { isEnabled, generateShortLivedToken, logAxiosError } = require('@librechat/api');`

- `api/server/controllers/AuthController.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { deleteAllUserSessions, getUserById, findSession, updateUser } = require('~/models');`

- `api/server/controllers/AuthController.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { deleteSession, getUserById, findSession, updateUser } = require('~/models');`

- `api/server/controllers/UserController.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `getCleanupBlockingJobIdsForUser: (...args) => mockGetActiveJobIdsForUser(...args),`

- `api/server/controllers/__tests__/deleteUser.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `getCleanupBlockingJobIdsForUser: (...args) => mockGetCleanupBlockingJobIdsForUser(...args),`

- `api/server/controllers/__tests__/tools.callTool.contentFilter.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `getMessage: jest.fn(async () => ({ messageId: 'message-id' })),`

- `api/server/controllers/agents/__tests__/resume.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `suspension: null,`

- `api/server/controllers/agents/queuedTurns.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `handleAgentQueuedTurnEnqueue,`

- `api/server/controllers/agents/v1.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { agentSchema, aclEntrySchema, fileSchema, userSchema } = require('@librechat/data-schemas');`

- `api/server/controllers/assistants/logging.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `jest.mock('@librechat/api', () => ({}));`

- `api/server/experimental.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `app.use('/api/admin/insights', routes.insights);`

- `api/server/index.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `app.use('/api/admin/insights', routes.insights);`

- `api/server/routes/agents/tools.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createContentFilter, extractToolArgumentContent } = require('@librechat/api');`

- `api/server/routes/assistants/chatV1.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createMessageFilterPii } = require('@librechat/api');`

- `api/server/routes/assistants/chatV2.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createMessageFilterPii } = require('@librechat/api');`

- `api/server/routes/assistants/v1.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createContentFilter, extractAssistantContent } = require('@librechat/api');`

- `api/server/routes/assistants/v2.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createContentFilter, extractAssistantContent } = require('@librechat/api');`

- `api/server/routes/files/images.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `fileConfig: mergeFileConfig(req.config?.fileConfig),`

- `api/server/routes/share.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { createForkLimiters } = require('~/server/middleware/limiters');`

- `api/server/services/Agents/triggers.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `createBackgroundToolCompletionWakeupResolver: jest.fn(() => jest.fn()),`

- `api/server/services/Endpoints/agents/addedConvo.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `getAgent: db.getAgent,`

- `api/server/services/Endpoints/agents/addedConvo.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `isFatalAgentInitializationError: (error) =>`

- `api/server/services/Endpoints/agents/build.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `getAgent: db.getAgent,`

- `api/server/services/Endpoints/agents/subagentThreadStore.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { enqueueAgentTrigger } = require('../../Agents/triggers');`

- `api/server/services/Files/Code/preflight.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `onInspectionUnavailable: (index) => {`

- `api/server/services/Files/images/encode.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { logAxiosError, validateImage, runGuardedEncode } = require('@librechat/api');`

- `api/server/services/Files/process.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `source: FileSources.text,`

- `api/server/services/Files/retention.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `createTempChatExpirationDate: jest.fn(),`

- `api/server/services/Threads/manage.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `recordMessage: jest.fn(),`

- `api/server/services/initializeMCPs.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { syncStaticTools, mergeAppTools, getAppConfig } = require('./Config');`

- `api/server/utils/import/importBatchBuilder.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { bulkIncrementTagCounts, bulkSaveConvos, bulkSaveMessages, getFiles } = require('~/models');`

- `api/server/utils/import/importBatchBuilder.spec.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `const { bulkIncrementTagCounts, bulkSaveConvos, bulkSaveMessages, getFiles } = require('~/models');`

- `client/src/components/Agents/AgentDetailContent.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { OGDialogContent, Button, TooltipAnchor, useToastContext } from '@librechat/client';`

- `client/src/components/Appearance/ThemeSelector.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { render, waitFor } from '@testing-library/react';`

- `client/src/components/Artifacts/SandboxArtifactTabs.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useEffect, useRef } from 'react';`

- `client/src/components/Bookmarks/DeleteBookmarkButton.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-destructive hover:bg-surface-destructive-hover text-white',`

- `client/src/components/Chat/ChatView.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `data: messagesTree = null,`

- `client/src/components/Chat/Input/Files/__tests__/AttachFileMenu.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `com_a11y_attach_file_options: 'Attach File Options',`

- `client/src/components/Chat/Input/MCPConfigDialog.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-submit text-white hover:bg-surface-submit-hover',`

- `client/src/components/Chat/Input/SendButton.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { cn, isSubmittableMessage } from '~/utils';`

- `client/src/components/Chat/Landing.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { MessageCircleDashed } from 'lucide-react';`

- `client/src/components/Chat/Menus/Endpoints/components/SearchResults.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `agentsMap,`

- `client/src/components/Chat/Menus/Endpoints/components/VirtualizedModelList.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { List } from 'react-virtualized';`

- `client/src/components/Chat/Menus/HeaderMenu.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Ellipsis, PlusCircle, MessageCircleDashed, Check } from 'lucide-react';`

- `client/src/components/Chat/Messages/Content/EditMessage.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useMessagesOperations } from '~/Providers';`

- `client/src/components/Chat/Messages/Content/MarkdownBlocks.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import React, { memo, useMemo, useLayoutEffect } from 'react';`

- `client/src/components/Chat/Messages/Content/Part.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getCachedPreview, getActivityLabelPart, getActivityLabelText } from '~/utils';`

- `client/src/components/Chat/Messages/Content/Parts/BashCall.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useRecoilValue } from 'recoil';`

- `client/src/components/Chat/Messages/Content/Parts/ExecuteCode.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useRecoilValue } from 'recoil';`

- `client/src/components/Chat/Messages/Content/Parts/Reasoning.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ThinkingContent, ThinkingButton, ThinkingLabel, FloatingThinkingBar } from './Thinking';`

- `client/src/components/Chat/Messages/Content/Parts/SkillCall.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `hasInput: !!skillName,`

- `client/src/components/Chat/Messages/Content/Parts/Summary.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Button, Clipboard, CheckMark, TooltipAnchor } from '@librechat/client';`

- `client/src/components/Chat/Messages/Content/Parts/Thinking.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Button, Clipboard, CheckMark, TooltipAnchor } from '@librechat/client';`

- `client/src/components/Chat/Messages/Content/Parts/ToolMermaidArtifact.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { memo, useId, useLayoutEffect, useMemo } from 'react';`

- `client/src/components/Chat/Messages/Content/Parts/__tests__/SteerPart.test.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `default: ({ open, fileName }: { open: boolean; fileName: string }) =>`

- `client/src/components/Chat/Messages/Content/Parts/index.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export { default as Reasoning, ReasoningMarker } from './Reasoning';`

- `client/src/components/Chat/Messages/Content/ToolCallLimitNotice.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Button } from '@librechat/client';`

- `client/src/components/Chat/Messages/Content/__tests__/FilePreviewDialog.test.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getPreviewKind, shouldUseSharedFileDownload } from '../preview';`

- `client/src/components/Chat/Messages/Content/__tests__/ProgressText.test.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { render, screen } from '@testing-library/react';`

- `client/src/components/Chat/Messages/Content/__tests__/ToolApproval.test.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { fireEvent, render, screen } from '@testing-library/react';`

- `client/src/components/Chat/Messages/Content/__tests__/ToolCallLimitNotice.test.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `com_ui_dismiss: 'Dismiss',`

- `client/src/components/Chat/Messages/__tests__/MultiMessage.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `content: [{ type: 'text', text: 'answer', groupId: 'parallel-group' }],`

- `client/src/components/Chat/Messages/ui/MessageRender.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getHeaderModelName } from '~/components/Chat/Messages/ui/HeaderLabel';`

- `client/src/components/Chat/Messages/ui/__tests__/HeaderLabel.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import HeaderLabel, { getHeaderModelName } from '../HeaderLabel';`

- `client/src/components/Chat/Subagents/SubagentThreadPanel.test.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `useLocalize: () => (key: string) => key,`

- `client/src/components/Chat/__tests__/ChatView.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `jest.mock('../Footer', () => ({ __esModule: true, default: () => <div /> }));`

- `client/src/components/Chat/__tests__/ChatView.subagent.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `jest.mock('../Footer', () => () => <div data-testid="footer" />);`

- `client/src/components/Conversations/ConvoOptions/ConvoOptions.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { DropdownPopup, Spinner, useToastContext, useMediaQuery } from '@librechat/client';`

- `client/src/components/Conversations/ProjectsSection.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { memo, useCallback, useId, useMemo, useState } from 'react';`

- `client/src/components/MCP/McpOAuthDialog.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { cn } from '~/utils';`

- `client/src/components/MCP/ServerInitializationSection.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `useMCPConnectionStatus: () => ({`

- `client/src/components/Messages/Content/CopyButton.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Copy } from 'lucide-react';`

- `client/src/components/Messages/Content/DownloadButton.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Download } from 'lucide-react';`

- `client/src/components/Messages/Content/Mermaid/Mermaid.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import MermaidArtifactCard from './MermaidArtifactCard';`

- `client/src/components/Nav/SettingsTabs/Data/SharedLinks.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: `bg-surface-destructive hover:bg-surface-destructive-hover text-white ${`

- `client/src/components/Projects/ProjectChatList.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { cn, groupConversationsByDate } from '~/utils';`

- `client/src/components/Share/Message.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getHeaderModelName } from '~/components/Chat/Messages/ui/HeaderLabel';`

- `client/src/components/SidePanel/Agents/Advanced/__tests__/AgentSubagents.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `ToggleSetting: () => null,`

- `client/src/components/SidePanel/Agents/AgentTool.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-destructive hover:bg-surface-destructive-hover text-white',`

- `client/src/components/SidePanel/Agents/DeleteButton.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-destructive hover:bg-surface-destructive-hover text-white',`

- `client/src/components/SidePanel/Agents/ModelPanel.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import React, { useMemo } from 'react';`

- `client/src/components/SidePanel/Agents/Search/ApiKeyDialog.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-submit hover:bg-surface-submit-hover text-white',`

- `client/src/components/SidePanel/Agents/Tools/items/catalog.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `permissions: { mcp: boolean; skills: boolean };`

- `client/src/components/SidePanel/Agents/__tests__/AgentPanel.helpers.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { AgentModelParameters } from 'librechat-data-provider';`

- `client/src/components/SidePanel/MCPBuilder/MCPServerDialog/sections/BasicInfoSection.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { MCP_SERVER_TITLE_PATTERN } from 'librechat-data-provider';`

- `client/src/components/SidePanel/Memories/MemoryCardActions.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `selectClasses: 'bg-surface-destructive text-white hover:bg-surface-destructive-hover',`

- `client/src/components/SidePanel/Parameters/__tests__/DynamicSlider.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { render, screen, act, fireEvent } from '@testing-library/react';`

- `client/src/components/SidePanel/Schedules/ScheduleCard.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `message: localize(blockedEnable ? 'com_ui_schedule_enable_blocked' : 'com_ui_error'),`

- `client/src/components/Skills/dialogs/__tests__/CreateSkillDialog.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `useCreateSkillMutation: () => ({`

- `client/src/components/Skills/display/SkillFileViewer.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ArrowLeft, Copy, Check, FileText, FileQuestion } from 'lucide-react';`

- `client/src/components/UnifiedSidebar/mobile/__tests__/BottomBar.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { render, screen, fireEvent } from '@testing-library/react';`

- `client/src/data-provider/queries.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `params: Pick<ConversationListParams, 'tags'> = {},`

- `client/src/hooks/Agents/__tests__/useSelectAgent.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `jest.mock('~/utils', () => ({ logger: { log: jest.fn() } }));`

- `client/src/hooks/AuthContext.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `SESSION_KEY,`

- `client/src/hooks/Chat/__tests__/useChatFunctions.regenerate.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Constants, EModelEndpoint } from 'librechat-data-provider';`

- `client/src/hooks/Config/useAppStartup.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `enabled: canUseMcp && mcpServersReady,`

- `client/src/hooks/Files/useDragHelpers.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `fileConfig: mergeFileConfig(cfg),`

- `client/src/hooks/Files/useUploadOptions.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getViableUploadOptions } from '~/utils';`

- `client/src/hooks/Messages/useMessageActions.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import useCopyToClipboard, { hasCopyableText } from './useCopyToClipboard';`

- `client/src/hooks/Messages/useMessageHelpers.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import useCopyToClipboard, { hasCopyableText } from './useCopyToClipboard';`

- `client/src/hooks/Messages/useScrollbarGutter.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useEffect } from 'react';`

- `client/src/hooks/SSE/__tests__/useResumeOnLoad.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `useActiveJobs: (enabled?: boolean) => mockUseActiveJobs(enabled),`

- `client/src/hooks/SSE/__tests__/useStepHandler.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { useStore } from 'jotai';`

- `client/src/hooks/__tests__/useNewConvo.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import useNewConvo from '../useNewConvo';`

- `client/src/lib/rum/bootstrap.js` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `attributes: safeAttributes(attributes),`

- `client/src/lib/rum/diagnostics.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `attributes,`

- `client/src/utils/files.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `isPermissiveMimeConfig,`

- `client/src/utils/forms.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getDefaultAgentFormValues } from './forms';`

- `librechat.example.yaml` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `version: 1.3.15`

- `packages/api/src/admin/code.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `body: JSON.stringify({ workerId: resolved.pairing.workerId }),`

- `packages/api/src/admin/langfuse.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { resolveLangfuseSessionUrl } from '~/langfuse/session';`

- `packages/api/src/agents/background.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `toolCallId: 'poll-call',`

- `packages/api/src/agents/client.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { HumanMessage } from '@librechat/agents/langchain/messages';`

- `packages/api/src/agents/config.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { resolveRecursionLimit, resolveStreamLimits, resolveSubagentMaxTurns } from './config';`

- `packages/api/src/agents/conversation.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { resolveConversationAnchor } from './conversation';`

- `packages/api/src/agents/harvest.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `params: {`

- `packages/api/src/agents/hitl/byom.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `reason: 'bash_tool can modify your attached code environment',`

- `packages/api/src/agents/hitl/byom.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { CREATE_FILE_TOOL_NAME, EDIT_FILE_TOOL_NAME } from '~/agents/tools';`

- `packages/api/src/agents/hitl/policy.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `endpoint: { enabled: true, mode: 'default', deny: ['dangerous_tool'] },`

- `packages/api/src/agents/initialize.files.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { readResolvedConversationFiles } from './initialize';`

- `packages/api/src/agents/openai/service.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ErrorTypes } from 'librechat-data-provider';`

- `packages/api/src/agents/queuedTurns.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { AGENT_QUEUED_TURN_SOURCE, createAgentQueuedTurnLifecycle } from './queuedTurns';`

- `packages/api/src/agents/resources.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `tool_resources: persistedToolResources,`

- `packages/api/src/agents/responses/__tests__/service.test.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { createResponseTracker } from '../handlers';`

- `packages/api/src/agents/testHook.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { ModelBoundChatModelCallback } from '~/middleware/modelBoundContent';`

- `packages/api/src/agents/tools.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Constants } from 'librechat-data-provider';`

- `packages/api/src/agents/triggers/host.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { TFile } from 'librechat-data-provider';`

- `packages/api/src/agents/validation.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { Agent, TModelsConfig, AgentSubagentsConfig } from 'librechat-data-provider';`

- `packages/api/src/app/service.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { PrincipalType, materializeModelSpecEndpoints } from 'librechat-data-provider';`

- `packages/api/src/auth/openid/flight.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `encryptedResult: await encrypt(JSON.stringify(serializedTokens)),`

- `packages/api/src/code/config.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { EModelEndpoint } from 'librechat-data-provider';`

- `packages/api/src/code/environments.integration.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `maxOwned: 2,`

- `packages/api/src/code/http.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `maxOwned: 5,`

- `packages/api/src/files/deletion.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { buildDeleteFilesResponse, PARTIAL_FILE_DELETION_MESSAGE } from './deletion';`

- `packages/api/src/images/authorization.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `$in: [assistantPath, `${assistantPath}?manual=false`, `${assistantPath}?manual=true`],`

- `packages/api/src/imports.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `resolveCanonicalFileReferences,`

- `packages/api/src/langfuse/session.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export async function resolveLangfuseSessionUrl({`

- `packages/api/src/mcp/__tests__/MCPConnectionDisposeRace.test.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';`

- `packages/api/src/mcp/__tests__/MCPManager.test.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `message: expect.stringContaining('upstreamTokenProvider not plumbed'),`

- `packages/api/src/mcp/catalog/recovery.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';`

- `packages/api/src/mcp/oauth/OAuthReconnectionManager.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { ParsedServerConfig } from '~/mcp/types';`

- `packages/api/src/mcp/oauth/obo.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export type UpstreamTokenProvider = () => Promise<OIDCTokens | null>;`

- `packages/api/src/mcp/registry/cache/ServerConfigsCacheRedisAggregateKey.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `operation: 'add' | 'update' | 'upsert' | 'remove',`

- `packages/api/src/mcp/types/index.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { OboTokenResolver, OboTrustChecker, UpstreamTokenProvider } from '~/mcp/oauth/obo';`

- `packages/api/src/mcp/utils.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { AgentToolOptions } from 'librechat-data-provider';`

- `packages/api/src/memory/handlers.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { hasActivePiiPatterns, type FiltersConfig } from 'librechat-data-provider';`

- `packages/api/src/protection/messageMutations.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `dependencies: { readonly getFiles: GetCanonicalFilesForInspection },`

- `packages/api/src/schedules/handlers.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { ISchedule } from '@librechat/data-schemas';`

- `packages/api/src/schedules/service.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { createSchedulesService } from './service';`

- `packages/api/src/skills/import.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { isSafeSkillFilePath } from './path';`

- `packages/api/src/stream/SteerRecovery.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getReferencedQuotes } from '~/utils';`

- `packages/api/src/stream/__tests__/startup.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `checkpointNamespace: String(job.createdAt),`

- `packages/api/src/types/http.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { TEndpointOption } from 'librechat-data-provider';`

- `packages/api/src/utils/code.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getCodeApiRetryAfterMs, withCodeApiRateLimit, createCodeApiRateLimitBudget } from './code';`

- `packages/api/src/utils/errors.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { getSafeErrorMetadata, isAbortError } from './errors';`

- `packages/api/src/utils/promises.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export function detachOnAbort<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {`

- `packages/client/src/components/Composer.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { composerSurfaceClasses, composerSurfaceShadow } from '~/utils/composer';`

- `packages/client/src/components/Radio.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { render, screen } from '@testing-library/react';`

- `packages/client/src/theme/context/ThemeProvider.spec.tsx` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { ThemeProvider, useTheme } from './ThemeProvider';`

- `packages/client/src/theme/registry.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `brands: { ...defaultBrands, ...theme.brands },`

- `packages/client/src/theme/utils/applyTheme.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { resolveTheme } from '../registry';`

- `packages/client/src/theme/utils/applyTheme.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { themeAppearanceProperties, themeBrandTokens, themeColorTokens } from '../registry';`

- `packages/data-provider/src/agentToolOptions.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { AgentToolOptions } from './types/assistants';`

- `packages/data-provider/src/filters.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export const filterPiiActionSchema = z.enum(['block', 'audit']);`

- `packages/data-provider/src/messages.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { buildTree } from './messages';`

- `packages/data-provider/src/messages.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { TMessageContentParts } from './types/assistants';`

- `packages/data-provider/src/parameterSettings.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { supportsPromptCache } from './bedrock';`

- `packages/data-provider/src/types/agents.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { SummaryContentPart } from './assistants';`

- `packages/data-provider/src/types/queuedTurns.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `files: [{ file_id: 'file-1', filename: 'context.txt' }],`

- `packages/data-provider/src/upload.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { EToolResources } from './types/assistants';`

- `packages/data-schemas/src/methods/insights.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `messages: 4,`

- `packages/data-schemas/src/methods/message.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Constants, RetentionMode } from 'librechat-data-provider';`

- `packages/data-schemas/src/methods/share.test.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Constants, ContentTypes, Tools } from 'librechat-data-provider';`

- `packages/data-schemas/src/methods/share.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { Constants, ContentTypes, FileSources, Tools } from 'librechat-data-provider';`

- `packages/data-schemas/src/methods/userGroup.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { CacheKeys, PrincipalType } from 'librechat-data-provider';`

- `packages/data-schemas/src/schema/convo.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `status: { type: String, enum: ['pending', 'claimed', 'closed'], required: true },`

- `packages/data-schemas/src/schema/fading.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `v: { type: Number, enum: [1], required: true },`

- `packages/data-schemas/src/types/file.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import type { CodeEnvRef, CodeEnvRefMap } from 'librechat-data-provider';`

- `packages/data-schemas/src/utils/fading.spec.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `import { isAgentFadingTier, isAgentFadingTierEntries, isAgentFadingTierEntry } from './fading';`

- `packages/data-schemas/src/utils/fading.ts` — **1** perdida(s), permitidas 0 (bloco 0, costura 1)
    - `export const AGENT_FADING_TIER_VERSION = 1;`


**VERMELHO — resolver acima antes de fechar a travessia.**
