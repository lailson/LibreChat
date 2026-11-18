# Reembolso de preço por tenant

Defina `LIBRECHAT_CLI_TENANT_ID` antes de chamar `node config/refund-pricing-errors.js` com as opções existentes. A análise e os créditos usam somente o tenant selecionado; a configuração é carregada sem fallback em caso de erro. Use `--dry-run` para examinar a campanha antes de aplicá-la.

O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. Dados legados sem `tenantId` precisam ser migrados antes do uso.
