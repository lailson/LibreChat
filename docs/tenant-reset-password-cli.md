# Redefinir senha por tenant

Use `npm run reset-password -- <tenantId>` e informe o email e a senha nos prompts. O tenant é obrigatório mesmo com o isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão. O mesmo email pode pertencer a usuários de tenants diferentes.

Dados legados sem `tenantId` precisam ser migrados antes de usar o comando.
