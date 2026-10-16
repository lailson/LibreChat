import ptBR from '../pt-BR/translation.json';
import ptPT from '../pt-PT/translation.json';
import en from '../en/translation.json';

/**
 * Guards the TASK-146 rename of "Servidores MCP" to "Serviços Extras" (en:
 * "Extra Services") against accidental reverts when merging upstream
 * LibreChat, which still ships the original labels.
 *
 * Scope: the strings that name the FEATURE — the panel chrome (title/aria,
 * filter, empty states, add button) and the tools marketplace
 * kind/description. Strings about a SPECIFIC MCP server object (create/edit
 * dialogs, status toasts, per-server permissions and roles) keep "Servidor
 * MCP"/"MCP Server", and so does `com_nav_setting_mcp` ("Configurações MCP")
 * — a deliberate keep from #125. The scope is anchored on the word-boundary
 * `\bMCP\b` sweep of the remaining en/pt-BR values, with every key classified
 * (feature / object / permission), recorded in the rename PR's description.
 */
describe('Serviços Extras rename locale guard', () => {
  const locales: Array<[string, Record<string, string | null>]> = [
    ['en', en],
    ['pt-BR', ptBR],
  ];

  it('labels the sidepanel feature as Serviços Extras in pt-BR', () => {
    expect(ptBR.com_ui_mcp_servers).toBe('Serviços Extras');
  });

  it('labels the sidepanel feature as Extra Services in en', () => {
    expect(en.com_ui_mcp_servers).toBe('Extra Services');
  });

  it.each(locales)('%s keeps the tools marketplace kind under the new name', (_name, t) => {
    expect(t.com_ui_tools_kind_mcp).toBe(_name === 'pt-BR' ? 'Serviços Extras' : 'Extra Services');
  });

  it.each(locales)('%s renames the panel chrome (filter, empty states, add button)', (_name, t) => {
    const pt = _name === 'pt-BR';
    expect(t.com_ui_filter_mcp_servers).toBe(
      pt ? 'Filtrar serviços extras por nome' : 'Filter extra services by name',
    );
    expect(t.com_ui_no_mcp_servers).toBe(
      pt ? 'Nenhum serviço extra ainda' : 'No extra services yet',
    );
    expect(t.com_ui_no_mcp_servers_match).toBe(
      pt ? 'Nenhum serviço extra corresponde ao seu filtro' : 'No extra services match your filter',
    );
    expect(t.com_ui_add_mcp).toBe(pt ? 'Adicionar serviço extra' : 'Add extra service');
    expect(t.com_ui_add_first_mcp_server).toBe(
      pt
        ? 'Crie seu primeiro serviço extra para começar'
        : 'Create your first extra service to get started',
    );
  });

  it.each(locales)('%s renames the marketplace description to the new name', (_name, t) => {
    expect(t.com_ui_tools_marketplace_description).toBe(
      _name === 'pt-BR'
        ? 'Navegue e adicione ferramentas, serviços extras e ações ao seu agente.'
        : 'Browse and add tools, extra services, and actions to your agent.',
    );
  });

  it('pt-PT follows the rename where the key exists', () => {
    /* Non-owned locale: only the keys it already carries are updated.
     * com_ui_tools_kind_mcp, com_ui_filter_mcp_servers and
     * com_ui_no_mcp_servers_match were never in pt-PT — they fall back to
     * the renamed en values, the same way com_ui_tools_kind_actions/_tools
     * already do. */
    expect(ptPT.com_ui_mcp_servers).toBe('Serviços Extras');
    expect(ptPT.com_ui_add_mcp).toBe('Adicionar serviço extra');
    expect(ptPT.com_ui_no_mcp_servers).toBe('Ainda não há serviços extras');
    expect(ptPT.com_ui_add_first_mcp_server).toBe('Crie o seu primeiro serviço extra para começar');
    expect(ptPT.com_ui_tools_marketplace_description).toBe(
      'Explore e adicione ferramentas, serviços extras e ações ao seu agente.',
    );
  });

  it('keeps the deliberately non-renamed strings (settings entry, single server object)', () => {
    /* #125 decision: com_nav_setting_mcp ("Configurações MCP") is the admin
     * settings entry, not the feature label — it does not rename. The same
     * line keeps every string about ONE MCP server (dialog to create one,
     * status toasts, per-server permissions/roles) on "Servidor MCP". */
    expect(ptBR.com_nav_setting_mcp).toBe('Configurações MCP');
    expect(en.com_nav_setting_mcp).toBe('MCP Settings');
    expect(ptBR.com_ui_add_mcp_server).toBe('Adicionar Servidor MCP');
    expect(en.com_ui_add_mcp_server).toBe('Add MCP Server');
  });
});
