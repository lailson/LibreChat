import ptBR from '../pt-BR/translation.json';
import ptPT from '../pt-PT/translation.json';
import en from '../en/translation.json';

/**
 * Guards the TASK-146 rename of "Servidores MCP" to "Serviços Extras" (en:
 * "Extra Services") against accidental reverts when merging upstream
 * LibreChat, which still ships the original labels.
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

  it('pt-PT follows the rename where the key exists', () => {
    /* Non-owned locale: only the keys it already carries are updated. */
    expect(ptPT.com_ui_mcp_servers).toBe('Serviços Extras');
  });
});
