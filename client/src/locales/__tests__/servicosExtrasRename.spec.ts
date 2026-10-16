import ptBR from '../pt-BR/translation.json';
import ptPT from '../pt-PT/translation.json';
import en from '../en/translation.json';

/**
 * Guards the TASK-146 rename of "Servidores MCP" to "Serviços Extras" (en:
 * "Extra Services") against accidental reverts when merging upstream
 * LibreChat, which still ships the original labels.
 *
 * Scope of the rename (follow-up of #125): the strings that NAME THE FEATURE —
 * the panel chrome (title/aria, filter, empty states, add button) and the
 * tools marketplace kind/description. Strings about a SPECIFIC MCP server
 * object (create/edit dialogs, status toasts, per-server permissions and
 * roles) keep "Servidor MCP"/"MCP Server", and so does `com_nav_setting_mcp`
 * ("Configurações MCP") — a deliberate keep from #125.
 */
describe('Serviços Extras rename locale guard', () => {
  const locales: Array<[string, Record<string, string | null>]> = [
    ['en', en],
    ['pt-BR', ptBR],
  ];

  it('labels the sidepanel feature as Serviços Extras in pt-BR', () => {
    expect(ptBR.com_ui_mcp_servers).toBe('Serviços Extras');
    expect(ptBR.com_ui_mcp_servers).not.toMatch(/servidores mcp/i);
  });

  it('labels the sidepanel feature as Extra Services in en', () => {
    expect(en.com_ui_mcp_servers).toBe('Extra Services');
    expect(en.com_ui_mcp_servers).not.toMatch(/mcp servers/i);
  });

  it.each(locales)('%s keeps the tools marketplace kind under the new name', (_name, t) => {
    expect(t.com_ui_tools_kind_mcp).toBe(_name === 'pt-BR' ? 'Serviços Extras' : 'Extra Services');
  });

  it.each(locales)('%s renames the panel chrome (filter, empty states, add button)', (_name, t) => {
    expect(t.com_ui_filter_mcp_servers).toBe(
      _name === 'pt-BR' ? 'Filtrar serviços extras por nome' : 'Filter extra services by name',
    );
    expect(t.com_ui_filter_mcp_servers).not.toMatch(
      _name === 'pt-BR' ? /servidores mcp/i : /mcp servers/i,
    );

    expect(t.com_ui_no_mcp_servers).not.toMatch(/servidores? mcp|mcp servers?/i);
    expect(t.com_ui_no_mcp_servers_match).not.toMatch(/servidores? mcp|mcp servers?/i);

    expect(t.com_ui_add_mcp).toBe(
      _name === 'pt-BR' ? 'Adicionar serviço extra' : 'Add extra service',
    );
    expect(t.com_ui_add_mcp).not.toMatch(_name === 'pt-BR' ? /^adicionar mcp$/i : /^add mcp$/i);

    expect(t.com_ui_add_first_mcp_server).not.toMatch(/servidores? mcp|mcp servers?/i);
  });

  it.each(locales)('%s renames the marketplace description to the new name', (_name, t) => {
    expect(t.com_ui_tools_marketplace_description).not.toMatch(/servidores mcp|mcp servers/i);
    expect(t.com_ui_tools_marketplace_description).toMatch(/serviços extras|extra services/i);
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
    expect(ptPT.com_ui_tools_marketplace_description).not.toMatch(/servidores mcp/i);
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
