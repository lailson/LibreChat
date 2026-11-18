# Migração do contexto de correções de preço por tenant

Defina `LIBRECHAT_CLI_TENANT_ID` antes de chamar `node config/migrate-pricing-correction-context.js --model=<modelo>`. A leitura e a atualização afetam somente o tenant selecionado; use `--dry-run` para examinar os registros antes de aplicá-la.

O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. Dados legados sem `tenantId` precisam ser migrados antes do uso.
