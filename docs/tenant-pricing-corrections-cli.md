# Relatório de correções de preço por tenant

Use `node config/check-pricing-corrections.js <tenantId>` para listar as transações de correção do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
