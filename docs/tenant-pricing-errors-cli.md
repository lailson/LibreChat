# Relatório de erros de preço por tenant

Defina `LIBRECHAT_CLI_TENANT_ID` antes de chamar `node config/check-pricing-errors.js` com as opções existentes. A análise, os usuários e os totais são limitados ao tenant selecionado.

O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. Dados legados sem `tenantId` precisam ser migrados antes do uso.
