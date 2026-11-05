# Convidar usuário por tenant

Use `npm run invite-user -- <email> <tenantId>` para criar e enviar um convite para um tenant. O tenant é obrigatório mesmo quando o isolamento estrito está desativado; o comando recusa o identificador de sistema e não conecta ao banco quando o identificador é inválido ou ausente. Um email pode pertencer a usuários de outros tenants.

Dados legados sem `tenantId` precisam ser migrados antes de usar o comando.
