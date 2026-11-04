# Listar saldos por tenant

Use `npm run list-balances -- <tenantId>` para listar usuários e saldos do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
