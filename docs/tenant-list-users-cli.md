# Listar usuários por tenant

Use `npm run list-users -- <tenantId>` para listar os usuários do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
