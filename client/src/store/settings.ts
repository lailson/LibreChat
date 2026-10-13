import { atom } from 'recoil';
import { SettingsViews, LocalStorageKeys, ArtifactModes } from 'librechat-data-provider';
import type { TOptionSettings } from '~/common';
import { CHAT_TITLE_IN_TAB_KEY } from '~/utils/documentTitle';
import { atomWithLocalStorage } from '~/store/utils';
import { STTEndpoints } from '~/common';
import { MOBILE_VIEWPORT } from '~/common/viewport';

const VALID_SPEECH_ENGINES = new Set<string>(Object.values(STTEndpoints));
const LEGACY_EXTERNAL_STT_ENGINES = new Set<string>(['openai', 'azureOpenAI']);
const LEGACY_EXTERNAL_TTS_ENGINES = new Set<string>([
  'openai',
  'azureOpenAI',
  'elevenlabs',
  'localai',
]);

const normalizeSavedSpeechEngine = (
  engine: string,
  legacyExternalEngines: ReadonlySet<string>,
): string => {
  if (VALID_SPEECH_ENGINES.has(engine)) return engine;
  return legacyExternalEngines.has(engine) ? STTEndpoints.external : STTEndpoints.browser;
};

// Static atoms without localStorage
const staticAtoms = {
  abortScroll: atom<boolean>({ key: 'abortScroll', default: false }),
  optionSettings: atom<TOptionSettings>({ key: 'optionSettings', default: {} }),
  currentSettingsView: atom<SettingsViews>({
    key: 'currentSettingsView',
    default: SettingsViews.default,
  }),
  showPopover: atom<boolean>({ key: 'showPopover', default: false }),
  speechSettingsInitialized: atom<boolean>({ key: 'speechSettingsInitialized', default: false }),
};

/** Read synchronously: `useMediaQuery` only resolves after the first paint.
 *  A mesma `MOBILE_VIEWPORT` que decide o layout: com duas fronteiras, um
 *  átomo podia nascer normalizado para um regime e o componente montar no
 *  outro. */
function isSmallViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_VIEWPORT).matches;
}

const localStorageAtoms = {
  // General settings
  sidebarExpanded: atomWithLocalStorage(
    'unifiedSidebarExpanded',
    !isSmallViewport(),
    /**
     * The mobile drawer covers the viewport, so a persisted open state would
     * launch the app into the navigation instead of the conversation.
     * Normalized during atom initialization so the closed state reaches the
     * first paint rather than animating shut after it.
     */
    (saved) => (isSmallViewport() ? false : saved),
  ),
  /**
   * LabsChat: a barra de FERRAMENTAS, à direita. O upstream unificou as duas
   * barras numa só à esquerda; nós mantemos a divisão de sempre — histórico à
   * esquerda, ferramentas à direita, porque a base de usuários é sensível a
   * mudança de layout. Estado próprio para que as duas abram e fechem
   * independentemente.
   *
   * A razão longa vive em `UnifiedSidebar.tsx`, onde sobreviveu à travessia;
   * repetida aqui só para ficar ao lado do átomo.
   */
  toolsSidebarExpanded: atomWithLocalStorage(
    'labschatToolsSidebarExpanded',
    false,
    /**
     * Mesma normalização do irmão, e pela mesma razão: no celular a gaveta
     * cobre a viewport, então um estado aberto persistido abriria o app dentro
     * do painel em vez da conversa.
     *
     * Enquanto o átomo não tinha escritor no celular isto era inofensivo —
     * ninguém conseguia gravar `true` com a viewport pequena. Com o botão do
     * header, passa a ser o caminho comum: abriu as ferramentas no celular,
     * fechou o app, e a próxima carga nasceria com o painel por cima da
     * conversa e os controles do header já fora do tab order.
     */
    (saved) => (isSmallViewport() ? false : saved),
  ),
  artifactsMode: atomWithLocalStorage('artifactsMode', ArtifactModes.DEFAULT as string),
  enableUserMsgMarkdown: atomWithLocalStorage<boolean>(
    LocalStorageKeys.ENABLE_USER_MSG_MARKDOWN,
    true,
  ),
  keepScreenAwake: atomWithLocalStorage('keepScreenAwake', true),
  newChatSwitchToHistory: atomWithLocalStorage('newChatSwitchToHistory', true),
  chatTitleInTab: atomWithLocalStorage(CHAT_TITLE_IN_TAB_KEY, true),

  // Chat settings
  enterToSend: atomWithLocalStorage('enterToSend', true),
  /** What Enter does while a run is generating: steer (inject mid-run) or queue (send after). */
  duringRunDefaultAction: atomWithLocalStorage<'steer' | 'queue'>(
    'duringRunDefaultAction',
    'steer',
  ),
  /**
   * Whether a steer interrupts generation at the next safe boundary instead of
   * waiting for the run's next tool step. Orthogonal to
   * `duringRunDefaultAction`: that chooses steer-vs-queue, this chooses how
   * soon a steer lands. The composer's interrupt button always interrupts
   * regardless — this only governs the default Enter/steer route.
   */
  steerInterruptsByDefault: atomWithLocalStorage('steerInterruptsByDefault', false),
  maximizeChatSpace: atomWithLocalStorage('maximizeChatSpace', false),
  chatDirection: atomWithLocalStorage('chatDirection', 'LTR'),
  autoExpandTools: atomWithLocalStorage(LocalStorageKeys.AUTO_EXPAND_TOOLS, false),
  saveDrafts: atomWithLocalStorage('saveDrafts', true),
  /**
   * Whether long user messages render collapsed to a preview with a
   * "Show more" toggle. The clamp is visual only; the full text stays in
   * the DOM, copyable and searchable.
   */
  collapseLongUserMessages: atomWithLocalStorage('collapseLongUserMessages', false),
  /**
   * Whether pasting a large block of text attaches it as a `.txt` file instead of
   * flooding the composer. The text still reaches the model in full.
   */
  pasteLongTextAsFile: atomWithLocalStorage('pasteLongTextAsFile', true),
  showScrollButton: atomWithLocalStorage('showScrollButton', true),
  forkSetting: atomWithLocalStorage('forkSetting', ''),
  splitAtTarget: atomWithLocalStorage('splitAtTarget', false),
  rememberDefaultFork: atomWithLocalStorage(LocalStorageKeys.REMEMBER_FORK_OPTION, false),
  saveBadgesState: atomWithLocalStorage('saveBadgesState', false),
  /** User preference for downscaling images before upload; ignored when the admin config sets it */
  clientImageResize: atomWithLocalStorage('clientImageResize', false),
  /**
   * Whether copying a message also puts a rendered HTML version on the
   * clipboard, so apps that ignore Markdown (Teams, Outlook, Word) paste the
   * formatting instead of the raw syntax.
   */
  copyRichText: atomWithLocalStorage('copyRichText', false),

  // Beta features settings
  modularChat: atomWithLocalStorage('modularChat', true),
  /**
   * LabsChat: DESLIGADO por padrão, ao contrário do upstream.
   *
   * Decisão do fork refeita três vezes — `7b9c27c00` e `0a2e0abb3` (28/05, o
   * mesmo patch de uma linha no mesmo dia) e `838715dcd` (25/06) —, ou seja,
   * duas travessias a reverteram e alguém a repôs nas duas. A 0.8.8 devolveu o `true`
   * do upstream e a reversão quase foi anistiada na allowlist do fork-audit.
   *
   * O que o flag REALMENTE faz: gateia só `remarkSingleDollarMath`, isto é,
   * apenas `$…$`. O `remarkMath` com `singleDollarTextMath: false` é fixo em
   * `getRemarkPlugins`, então `$$…$$` e `\(…\)` são processados nos dois
   * estados — ver `latex.spec.ts`, "the toggle gates only single-dollar
   * syntax".
   *
   * E a causa original perdeu força NESTA travessia: o upstream trouxe o
   * tokenizer currency-safe (`883fe1b29`, #15181), que não existia no
   * pré-merge, e `latex.spec.ts` prova que `from $2bn to at least $4bn`
   * renderiza literalmente com o parsing LIGADO. Mantido `false` por ser
   * decisão do dono, não por inércia: restaurar é conservador, e reavaliar
   * com esse dado novo é uma escolha de produto, não de merge.
   */
  LaTeXParsing: atomWithLocalStorage('LaTeXParsing', false),
  centerFormOnLanding: atomWithLocalStorage('centerFormOnLanding', true),
  /**
   * Whether the mobile drawer stops short of the edge, leaving a strip of the
   * conversation visible that also closes it when tapped. Off by default: the
   * drawer covers the screen and the swipe closes it.
   */
  mobileDrawerStrip: atomWithLocalStorage('mobileDrawerStrip', false),
  showFooter: atomWithLocalStorage('showFooter', true),

  // Commands settings
  atCommand: atomWithLocalStorage('atCommand', true),
  plusCommand: atomWithLocalStorage('plusCommand', true),
  slashCommand: atomWithLocalStorage('slashCommand', true),
  dollarCommand: atomWithLocalStorage('dollarCommand', true),

  // Speech settings
  conversationMode: atomWithLocalStorage('conversationMode', false),
  advancedMode: atomWithLocalStorage('advancedMode', false),

  speechToText: atomWithLocalStorage('speechToText', true),
  engineSTT: atomWithLocalStorage('engineSTT', 'browser', (engine) =>
    normalizeSavedSpeechEngine(engine, LEGACY_EXTERNAL_STT_ENGINES),
  ),
  languageSTT: atomWithLocalStorage('languageSTT', ''),
  autoTranscribeAudio: atomWithLocalStorage('autoTranscribeAudio', false),
  decibelValue: atomWithLocalStorage('decibelValue', -45),
  autoSendText: atomWithLocalStorage('autoSendText', -1),

  textToSpeech: atomWithLocalStorage('textToSpeech', true),
  engineTTS: atomWithLocalStorage('engineTTS', 'browser', (engine) =>
    normalizeSavedSpeechEngine(engine, LEGACY_EXTERNAL_TTS_ENGINES),
  ),
  voice: atomWithLocalStorage<string | undefined>('voice', undefined),
  cloudBrowserVoices: atomWithLocalStorage('cloudBrowserVoices', false),
  languageTTS: atomWithLocalStorage('languageTTS', ''),
  automaticPlayback: atomWithLocalStorage('automaticPlayback', false),
  playbackRate: atomWithLocalStorage<number | null>('playbackRate', null),
  cacheTTS: atomWithLocalStorage('cacheTTS', true),

  // Account settings
  UsernameDisplay: atomWithLocalStorage('UsernameDisplay', true),
};

export default { ...staticAtoms, ...localStorageAtoms };
