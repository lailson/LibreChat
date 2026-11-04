# Excluir usuários em lote por tenant

Use `node config/delete-users.js <file.json> <tenantId>` com as opções desejadas, como `--dry-run` ou `--yes`. O tenant deve ocupar o segundo argumento, mesmo quando o isolamento estrito está desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão. Confirme o tenant exibido antes de autorizar a exclusão. Um mesmo email pode existir em vários tenants.

Dados legados sem `tenantId` precisam ser migrados antes de usar o comando.
