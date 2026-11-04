# Adicionar saldo por tenant

Use `npm run add-balance -- <email> <amount> <tenantId>` para creditar um usuário. O tenant é obrigatório mesmo com o isolamento estrito desativado; o comando recusa o identificador de sistema e não conecta ao banco quando o identificador é inválido ou ausente. Um mesmo email pode existir em mais de um tenant.

Dados legados sem `tenantId` precisam ser migrados antes de usar o comando.
