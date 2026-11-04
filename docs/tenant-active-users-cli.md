# Listar usuários ativos por tenant

Use `node config/active-users.js <tenantId>` para listar sessões ativas do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
