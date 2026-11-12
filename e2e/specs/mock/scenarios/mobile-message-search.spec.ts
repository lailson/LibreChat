import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * On a phone the message search lives in the history drawer's bottom bar. It
 * went missing when the conversation list stopped drawing the field below `md`
 * while the drawer still did not mount that bar, so a phone had no way to
 * search at all. Submitting has to get the drawer out of the way: the message
 * hits render on `/search`, behind it.
 *
 * The mock profile runs without Meilisearch, so the search capability and its
 * results are served here; what is under test is the client shell around them.
 */

const QUERY = 'quarterly report';
const HIT_TEXT = 'E2E mobile search hit';
const CONVO_TITLE = 'E2E mobile search';
const SEARCH_INPUT = '[data-testid="nav-search-input"]';

test.use({ viewport: { width: 390, height: 844 } });

async function serveSearch(page: Page): Promise<void> {
  await page.route('**/api/search/enable', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: 'true' }),
  );
  /** The drawer's own list narrows to the conversations holding a hit. */
  await page.route(
    (url) => url.pathname === '/api/convos' && url.searchParams.has('search'),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          conversations: [
            {
              conversationId: 'e2e-mobile-search-convo',
              title: CONVO_TITLE,
              endpoint: 'openAI',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
          nextCursor: null,
        }),
      }),
  );
  await page.route(
    (url) => url.pathname === '/api/messages' && url.searchParams.has('search'),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          messages: [
            {
              messageId: 'e2e-mobile-search-hit',
              conversationId: 'e2e-mobile-search-convo',
              parentMessageId: '00000000-0000-0000-0000-000000000000',
              text: HIT_TEXT,
              sender: 'User',
              isCreatedByUser: true,
              title: CONVO_TITLE,
              createdAt: new Date().toISOString(),
            },
          ],
          nextCursor: null,
        }),
      }),
  );
}

/** The chat header carries the opener; `/search` has no header and its own. */
async function openHistoryDrawer(page: Page, opener = 'header-open-sidebar-button') {
  await page.getByTestId(opener).click();
  const drawer = page.locator('#chat-history-nav');
  await expect(drawer).not.toHaveAttribute('inert');
  return drawer;
}

test.describe('mobile message search', () => {
  test('the history drawer offers the search field and one new chat @scenario:mobile-drawer-offers-message-search', async ({
    page,
  }) => {
    await serveSearch(page);
    await page.goto('/c/new', { timeout: 15000 });

    const drawer = await openHistoryDrawer(page);
    const field = drawer.locator(SEARCH_INPUT);
    await expect(field).toBeVisible();

    /** Within thumb reach: the field sits in the lower part of the screen. */
    const box = await field.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThan(844 / 2);

    /** The drawer's new chat moved down beside the field; the top keeps none. */
    await expect(drawer.getByTestId('nav-new-chat-fab')).toBeVisible();
    await expect(drawer.getByTestId('new-chat-button')).toHaveCount(0);
  });

  test('submitting a search closes the drawer onto the results @scenario:mobile-search-submit-reveals-results', async ({
    page,
  }) => {
    await serveSearch(page);
    await page.goto('/c/new', { timeout: 15000 });

    const drawer = await openHistoryDrawer(page);
    const field = drawer.locator(SEARCH_INPUT);
    await field.fill(QUERY);
    await expect(page).toHaveURL(/\/search$/);
    await expect(drawer.getByText(CONVO_TITLE)).toBeVisible();
    await field.press('Enter');

    await expect(drawer).toHaveAttribute('inert', '');
    await expect(page.getByText(HIT_TEXT)).toBeVisible({ timeout: 15000 });

    /** The results are not a dead end: the drawer reopens from them, still
     *  holding the query, so the search can be refined. */
    await openHistoryDrawer(page, 'search-open-sidebar-button');
    await expect(drawer.locator(SEARCH_INPUT)).toHaveValue(QUERY);

    /** Back is the phone's way out of the results: entering them pushed, so it
     *  lands on the chat the search started from. */
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveAttribute('inert', '');
    await page.goBack();
    await expect(page).toHaveURL(/\/c\/new$/);
  });

  test('clearing the search returns to the chat it started from @scenario:mobile-search-clear-goes-back', async ({
    page,
  }) => {
    await serveSearch(page);
    await page.goto('/c/new', { timeout: 15000 });

    const drawer = await openHistoryDrawer(page);
    const field = drawer.locator(SEARCH_INPUT);
    await field.fill(QUERY);
    await field.press('Enter');
    await expect(page.getByText(HIT_TEXT)).toBeVisible({ timeout: 15000 });

    await openHistoryDrawer(page, 'search-open-sidebar-button');
    await drawer.getByRole('button', { name: 'Clear search' }).click();

    await expect(page).toHaveURL(/\/c\/new$/);
    await expect(drawer.locator(SEARCH_INPUT)).toHaveValue('');

    /** It went back rather than stacking a new chat on the results: one more
     *  back must not land on /search. */
    await page.goBack();
    await expect(page).not.toHaveURL(/\/search$/);
  });
});
