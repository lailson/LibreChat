import ptBR from '../pt-BR/translation.json';
import ptPT from '../pt-PT/translation.json';
import en from '../en/translation.json';

/**
 * Guards the TASK-146 rename of "Servidores MCP" to "Serviços Extras" (en:
 * "Extra Services") against accidental reverts when merging upstream
 * LibreChat, which still ships the original labels.
 *
 * Scope: the strings that name the FEATURE — the panel chrome (title/aria,
 * filter, empty states, add button), the tools marketplace
 * kind/description, and the token-breakdown row for tools that come from
 * the feature. Everything else that still mentions MCP is one of six
 * classes, mirrored by the inventory test at the bottom of this file:
 *
 * 1. feature keep — deliberate: `com_nav_setting_mcp` ("Configurações MCP",
 *    #125's decision) and `com_shortcut_open_mcp` (this PR's decision: the
 *    shortcut is role-gated to ADMIN, so its label is an admin surface);
 * 2. object — a SPECIFIC MCP server (create/edit dialogs, status toasts,
 *    OAuth/connection errors, URL fields);
 * 3. object inside another feature — schedules strings that point at "este
 *    servidor MCP";
 * 4. role-global capabilities and per-server role labels (`allow_*`,
 *    `role_*`) — they name the resource the grant controls;
 * 5. technical OBO description;
 * 6. dead keys — no consumer in the repo; the dynamic-prefix grep
 *    (`com_nav_tool_dialog_${…}`, `com_assistants_add_${…}`) only ever
 *    builds fixed literals, never the MCP-suffixed names.
 */
describe('Serviços Extras rename locale guard', () => {
  const locales: Array<[string, Record<string, string | null>]> = [
    ['en', en],
    ['pt-BR', ptBR],
  ];

  /** Exact per-locale expectation — fails loudly on an unexpected locale. */
  function perLocale<T>(name: string, ptBRValue: T, enValue: T): T {
    if (name === 'pt-BR') {
      return ptBRValue;
    }
    if (name === 'en') {
      return enValue;
    }
    throw new Error(`Unhandled locale in rename guard: ${name}`);
  }

  it('labels the sidepanel feature as Serviços Extras in pt-BR', () => {
    expect(ptBR.com_ui_mcp_servers).toBe('Serviços Extras');
  });

  it('labels the sidepanel feature as Extra Services in en', () => {
    expect(en.com_ui_mcp_servers).toBe('Extra Services');
  });

  it.each(locales)('%s keeps the tools marketplace kind under the new name', (name, t) => {
    expect(t.com_ui_tools_kind_mcp).toBe(
      perLocale(name, 'Serviços Extras' as const, 'Extra Services' as const),
    );
  });

  it.each(locales)('%s renames the panel chrome (filter, empty states, add button)', (name, t) => {
    expect(t.com_ui_filter_mcp_servers).toBe(
      perLocale(name, 'Filtrar serviços extras por nome', 'Filter extra services by name'),
    );
    expect(t.com_ui_no_mcp_servers).toBe(
      perLocale(name, 'Nenhum serviço extra ainda', 'No extra services yet'),
    );
    expect(t.com_ui_no_mcp_servers_match).toBe(
      perLocale(
        name,
        'Nenhum serviço extra corresponde ao seu filtro',
        'No extra services match your filter',
      ),
    );
    expect(t.com_ui_add_mcp).toBe(perLocale(name, 'Adicionar serviço extra', 'Add extra service'));
    expect(t.com_ui_add_first_mcp_server).toBe(
      perLocale(
        name,
        'Crie seu primeiro serviço extra para começar',
        'Create your first extra service to get started',
      ),
    );
  });

  it.each(locales)('%s renames the marketplace description to the new name', (name, t) => {
    expect(t.com_ui_tools_marketplace_description).toBe(
      perLocale(
        name,
        'Navegue e adicione ferramentas, serviços extras e ações ao seu agente.',
        'Browse and add tools, extra services, and actions to your agent.',
      ),
    );
  });

  it.each(locales)('%s renames the token-breakdown row to the new name', (name, t) => {
    expect(t.com_ui_context_tools_mcp).toBe(
      perLocale(name, 'Ferramentas de serviços extras', 'Extra service tools'),
    );
    expect(t.com_ui_context_tools_mcp_deferred).toBe(
      perLocale(name, 'Ferramentas de serviços extras (adiadas)', 'Extra service tools (deferred)'),
    );
  });

  it('pt-PT follows the rename where the key exists', () => {
    /* Non-owned locale: only the keys it already carries are updated.
     * com_ui_tools_kind_mcp, com_ui_filter_mcp_servers,
     * com_ui_no_mcp_servers_match and the com_ui_context_tools_mcp(_deferred)
     * pair were never in pt-PT — they fall back to the renamed en values,
     * the same way com_ui_tools_kind_actions/_tools already do. */
    expect(ptPT.com_ui_mcp_servers).toBe('Serviços Extras');
    expect(ptPT.com_ui_add_mcp).toBe('Adicionar serviço extra');
    expect(ptPT.com_ui_no_mcp_servers).toBe('Ainda não há serviços extras');
    expect(ptPT.com_ui_add_first_mcp_server).toBe('Crie o seu primeiro serviço extra para começar');
    expect(ptPT.com_ui_tools_marketplace_description).toBe(
      'Explore e adicione ferramentas, serviços extras e ações ao seu agente.',
    );
  });

  it('keeps the deliberately non-renamed strings (settings entry, shortcut, server object)', () => {
    /* #125 decision: com_nav_setting_mcp ("Configurações MCP") is the admin
     * settings entry, not the feature label — it does not rename. This PR
     * keeps com_shortcut_open_mcp for the same reason, now that the shortcut
     * is role-gated to ADMIN (an admin surface). The same line keeps every
     * string about ONE MCP server (dialog to create one, status toasts) on
     * "Servidor MCP". */
    expect(ptBR.com_nav_setting_mcp).toBe('Configurações MCP');
    expect(en.com_nav_setting_mcp).toBe('MCP Settings');
    expect(ptBR.com_shortcut_open_mcp).toBe('Abrir configurações de MCP');
    expect(en.com_shortcut_open_mcp).toBe('Open MCP settings');
    expect(ptBR.com_ui_add_mcp_server).toBe('Adicionar Servidor MCP');
    expect(en.com_ui_add_mcp_server).toBe('Add MCP Server');
  });
});

/**
 * The inventory behind the scope claim above: every en value that still
 * mentions MCP (word-boundary, case-insensitive) must be in this list, and
 * this list must not drift from the locale files. A key arriving from an
 * upstream merge fails the test and forces a classification decision here
 * before it can ship — rename it, or place it in one of the six classes.
 */
const CLASSIFIED_MCP_KEYS = [
  // 1. feature keep — deliberate (see the header)
  'com_nav_setting_mcp',
  'com_shortcut_open_mcp',
  // 2. object — a specific MCP server
  'com_nav_mcp_access_revoked',
  'com_nav_mcp_vars_update_error',
  'com_nav_mcp_vars_updated',
  'com_ui_add_mcp_server',
  'com_ui_create_mcp_server',
  'com_ui_delete_mcp_server',
  'com_ui_delete_mcp_server_name',
  'com_ui_edit_mcp_server',
  'com_ui_mcp_api_key_reentry_required',
  'com_ui_mcp_authenticated_success',
  'com_ui_mcp_domain_not_allowed',
  'com_ui_mcp_init_failed',
  'com_ui_mcp_initialized_success',
  'com_ui_mcp_missing_custom_user_vars',
  'com_ui_mcp_oauth_secret_reentry_required',
  'com_ui_mcp_programmatic_requires_code',
  'com_ui_mcp_reauthentication_required',
  'com_ui_mcp_server',
  'com_ui_mcp_server_connection_failed',
  'com_ui_mcp_server_created',
  'com_ui_mcp_server_delete_confirm',
  'com_ui_mcp_server_deleted',
  'com_ui_mcp_server_updated',
  'com_ui_mcp_server_url_placeholder',
  'com_ui_mcp_url',
  'com_ui_update_mcp_server',
  // 3. object inside another feature — schedules pointing at a specific server
  'com_ui_schedule_disabled_mcp_configuration',
  'com_ui_schedule_disabled_mcp_permission',
  'com_ui_schedule_disabled_mcp_reauth',
  'com_ui_schedule_disabled_mcp_unattended_auth',
  'com_ui_schedule_mcp_configuration',
  'com_ui_schedule_mcp_permission',
  'com_ui_schedule_mcp_reauth',
  'com_ui_schedule_mcp_unattended_auth',
  'com_ui_schedule_mcp_unavailable',
  // 4. role-global capabilities and per-server role labels
  'com_ui_mcp_server_role_editor',
  'com_ui_mcp_server_role_editor_desc',
  'com_ui_mcp_server_role_owner',
  'com_ui_mcp_server_role_owner_desc',
  'com_ui_mcp_server_role_viewer',
  'com_ui_mcp_server_role_viewer_desc',
  'com_ui_mcp_servers_allow_configure_obo',
  'com_ui_mcp_servers_allow_create',
  'com_ui_mcp_servers_allow_share',
  'com_ui_mcp_servers_allow_share_public',
  'com_ui_mcp_servers_allow_use',
  // 5. technical OBO description
  'com_ui_obo_scopes_description',
  // 6. dead keys — no consumer in the repo (dynamic-prefix grep proved it)
  'com_assistants_add_mcp_server_tools',
  'com_nav_tool_dialog_mcp_server_tools',
];

describe('\\bMCP\\b inventory of en values', () => {
  it('every remaining MCP mention is classified, and the classification has no drift', () => {
    const found = Object.entries(en)
      .filter(([, value]) => typeof value === 'string' && /\bmcp\b/i.test(value))
      .map(([key]) => key)
      .sort();
    expect(found).toEqual([...CLASSIFIED_MCP_KEYS].sort());
  });

  it('pt-BR carries the same MCP-mentioning key set as en', () => {
    const ptKeys = Object.entries(ptBR)
      .filter(([, value]) => typeof value === 'string' && /\bmcp\b/i.test(value))
      .map(([key]) => key)
      .sort();
    expect(ptKeys).toEqual([...CLASSIFIED_MCP_KEYS].sort());
  });
});
