# Estatísticas de usuários por tenant

Use `npm run user-stats -- <tenantId>` para listar usuários e contagens do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
