# Relatório de custo individual por tenant

Defina `LIBRECHAT_CLI_TENANT_ID` antes de chamar `node config/user-cost-report.js <email>` com as opções existentes. O usuário, as transações e os títulos são lidos somente no tenant selecionado.

O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. Dados legados sem `tenantId` precisam ser migrados antes do uso.
