# Definir saldo por tenant

Use `npm run set-balance -- <email> <amount> <tenantId>` para definir o saldo de um usuário. O tenant é obrigatório, inclusive quando o isolamento estrito está desativado; o comando recusa o identificador de sistema e não conecta ao banco quando o identificador é inválido ou ausente. O mesmo email pode existir em mais de um tenant, portanto confirme o tenant antes de executar.

Este comando exige que o usuário e seu saldo pertençam ao tenant informado. Dados legados sem `tenantId` precisam ser migrados antes de usar o comando.
