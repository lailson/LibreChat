import { MOBILE_VIEWPORT } from '~/components/UnifiedSidebar/constants';

const KEY = 'unifiedSidebarExpanded';

/** The shared setup defines `matchMedia` as writable, so assign over it.
 *
 *  A query vem de `MOBILE_VIEWPORT`, não de um literal: com a string cravada
 *  aqui, mudar a fronteira do layout fazia o mock devolver `false` para a
 *  consulta real e estes casos reprovavam por desencontro de string, não por
 *  defeito. Foi o que aconteceu ao alinhar a fronteira ao `md` do Tailwind. */
const setViewport = (isSmall: boolean) => {
  window.matchMedia = ((query: string) => ({
    matches: isSmall && query === MOBILE_VIEWPORT,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
    onchange: null,
    dispatchEvent: jest.fn(),
  })) as unknown as typeof window.matchMedia;
};

/**
 * The atom reads the viewport at module load, so each case needs a fresh
 * import — and Recoil must come from the same registry as the reloaded atom.
 */
const readInitialValue = async (): Promise<boolean> => {
  const { snapshot_UNSTABLE } = await import('recoil');
  const settings = await import('../settings');
  return snapshot_UNSTABLE().getLoadable(settings.default.sidebarExpanded).valueOrThrow();
};

/**
 * A barra de FERRAMENTAS ganhou o mesmo normalizador, e pelo mesmo motivo — mas
 * ele nasceu sem teste: trocá-lo por `(saved) => saved` deixava a suíte inteira
 * verde. A regressão que isso libera é concreta: abrir o painel no celular,
 * fechar o app, e a próxima carga nascer com a gaveta cobrindo a conversa e os
 * controles do header já fora do tab order.
 *
 * Enquanto o átomo não tinha escritor no celular, o furo era latente; com o
 * botão do header, virou caminho comum.
 */
const TOOLS_KEY = 'labschatToolsSidebarExpanded';

const readToolsInitialValue = async (): Promise<boolean> => {
  const { snapshot_UNSTABLE } = await import('recoil');
  const settings = await import('../settings');
  return snapshot_UNSTABLE().getLoadable(settings.default.toolsSidebarExpanded).valueOrThrow();
};

describe('toolsSidebarExpanded', () => {
  beforeEach(() => {
    jest.resetModules();
    localStorage.clear();
  });

  it('ignores a persisted open panel on a small viewport', async () => {
    setViewport(true);
    localStorage.setItem(TOOLS_KEY, JSON.stringify(true));

    expect(await readToolsInitialValue()).toBe(false);
  });

  it('honours a persisted open panel on a wide viewport', async () => {
    setViewport(false);
    localStorage.setItem(TOOLS_KEY, JSON.stringify(true));

    expect(await readToolsInitialValue()).toBe(true);
  });

  /** Ao contrário da barra do histórico, esta nasce FECHADA por padrão: é a
   *  barra secundária, e o upstream nem a tem.
   *
   *  Uma viewport só, e a larga: sem valor persistido o normalizador recebe o
   *  default `false` e devolve `false` nos dois regimes, então um `it.each`
   *  nas duas afirmaria a mesma coisa duas vezes e não poderia falhar por
   *  mutação nenhuma do normalizador. Quem prende o regime pequeno são os dois
   *  casos com valor persistido, acima. */
  it('starts closed with nothing persisted', async () => {
    setViewport(false);
    expect(await readToolsInitialValue()).toBe(false);
  });
});

describe('sidebarExpanded', () => {
  beforeEach(() => {
    jest.resetModules();
    localStorage.clear();
  });

  it('ignores a persisted open drawer on a small viewport', async () => {
    setViewport(true);
    localStorage.setItem(KEY, JSON.stringify(true));

    /**
     * Normalized during initialization rather than corrected by an effect, so
     * the closed state reaches the first paint — otherwise the nav covers the
     * app and animates shut afterwards.
     */
    expect(await readInitialValue()).toBe(false);
  });

  it('honours a persisted collapsed sidebar on a wide viewport', async () => {
    setViewport(false);
    localStorage.setItem(KEY, JSON.stringify(false));

    expect(await readInitialValue()).toBe(false);
  });

  it('honours a persisted open sidebar on a wide viewport', async () => {
    setViewport(false);
    localStorage.setItem(KEY, JSON.stringify(true));

    expect(await readInitialValue()).toBe(true);
  });

  it('starts closed on a small viewport with nothing persisted', async () => {
    setViewport(true);

    expect(await readInitialValue()).toBe(false);
  });

  /**
   * The default is captured when the module is evaluated, which on a login
   * screen can be long before the app mounts. Without a persisted key there is
   * no saved value to normalize, so a viewport that narrows in between would
   * otherwise leave the drawer covering the first authenticated screen.
   */
  it('rechecks the viewport when no value was ever persisted', async () => {
    setViewport(false);
    const { snapshot_UNSTABLE } = await import('recoil');
    const settings = await import('../settings');

    setViewport(true);

    expect(snapshot_UNSTABLE().getLoadable(settings.default.sidebarExpanded).valueOrThrow()).toBe(
      false,
    );
  });

  it('starts open on a wide viewport with nothing persisted', async () => {
    setViewport(false);

    expect(await readInitialValue()).toBe(true);
  });
});
