import { expect, test } from '@playwright/test';
import { getPrimaryE2EUser } from '../../setup/users.mock';
import { NEW_CHAT_PATH } from './helpers';

/** O id vivo da gaveta do histórico no ramo mobile — o mesmo que o
 *  `aria-controls` do botão do header anuncia (HISTORY_DRAWER_ID no client).
 *  Literal aqui de propósito: o spec pode rodar contra um build deployado, e
 *  um import do código sob teste tornaria a prova cúmplice do próprio bug. */
const HISTORY_DRAWER = '#chat-history-nav';

test.describe('app loads cleanly', () => {
  test('authenticated user lands on a rendered chat view without runtime errors', async ({
    page,
  }) => {
    const user = getPrimaryE2EUser();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });

    await expect(page).toHaveURL(/\/c\/new$/);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('main')).toContainText(user.name);
    await expect(page.getByRole('textbox', { name: 'Message input' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select a model' }).first()).toBeVisible();
    await expect(page.getByTestId('nav-user')).toBeVisible();

    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
    expect(pageErrors, `Unexpected runtime errors: ${pageErrors.join(', ')}`).toHaveLength(0);
  });
});

/**
 * TASK-054, critério de aceite 1 e 2: o item dos serviços MCP junto ao chat
 * aparece no CARREGAMENTO INICIAL, sem expandir/retrair a barra lateral —
 * era o único gatilho quando o mount do useCatalogWarmup estava perdido.
 *
 * O alvo é o item do menu de ferramentas do composer, não o link do painel
 * de configurações: para o admin do e2e o link da barra nasce da permissão
 * CREATE (existiria mesmo sem catálogo); o item do menu exige
 * availableMCPServers.length > 0, que só existe com o warmup de volta — a
 * mesma condição que falhava para o usuário comum do Fiepi.
 *
 * Timeout folgado de propósito: o warmup é idle (≤2s) + stagger com jitter
 * (≤1.25s) DEPOIS do primeiro paint, e a query de servers entra em seguida.
 * Um timeout justo tornaria o teste flaky em CI lento, não mais fiel.
 */
test.describe('initial load — MCP services near the chat (TASK-054)', () => {
  test('MCP item is in the tools menu right after login, no sidebar interaction', async ({
    page,
  }) => {
    await page.goto(NEW_CHAT_PATH, { timeout: 10000 });

    await expect(page.getByRole('button', { name: 'Select a model' }).first()).toBeVisible();
    await page.locator('#tools-dropdown-button').click();
    await expect(page.getByTestId('tools-menu-mcp')).toBeVisible({ timeout: 15000 });
  });
});

/**
 * TASK-054, critério de aceite 3 e 4: no RETRATO, a gaveta do histórico
 * mostra o nome e o menu do usuário; na PAISAGEM (as mesmas telas giradas —
 * largura ≥768 devolve o ramo desktop) o rodapé segue de pé.
 *
 * Os dois tamanhos são os do critério de aceite. A abertura é pelo botão do
 * HEADER (`header-open-sidebar-button`, exclusivo do mobile — o toggle da
 * própria gaveta publica o testid genérico `open-sidebar-button` e um
 * getByTestId sem escopo acharia dois botões).
 */
const RETRATO_SIZES = [
  { name: '375x812', width: 375, height: 812 },
  { name: '390x844', width: 390, height: 844 },
];

for (const size of RETRATO_SIZES) {
  test.describe(`portrait ${size.name}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      isMobile: true,
      hasTouch: true,
    });

    test('history drawer shows the user name and menu', async ({ page }) => {
      const user = getPrimaryE2EUser();
      await page.goto(NEW_CHAT_PATH, { timeout: 10000 });

      await page.getByTestId('header-open-sidebar-button').click();
      const drawer = page.locator(HISTORY_DRAWER);
      await expect(drawer).toBeVisible();
      /** O AccountSettings é lazy: o Suspense resolve depois do microtask
       *  do import — por isso o timeout, não um toBeVisible seco. */
      const navUser = drawer.getByTestId('nav-user');
      await expect(navUser).toBeVisible({ timeout: 10000 });
      await expect(navUser).toContainText(user.name);
    });
  });

  test.describe(`landscape ${size.height}x${size.width}`, () => {
    test.use({ viewport: { width: size.height, height: size.width } });

    test('user footer still stands on the desktop rail', async ({ page }) => {
      const user = getPrimaryE2EUser();
      await page.goto(NEW_CHAT_PATH, { timeout: 10000 });

      /** Paisagem = largura ≥ 768 = ramo desktop, onde a barra nasce
       *  expandida e o rodapé sempre existiu: prende que o fix do retrato
       *  não o tirou de onde funcionava. */
      await expect(page.getByTestId('nav-user')).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId('nav-user')).toContainText(user.name);
    });
  });
}
