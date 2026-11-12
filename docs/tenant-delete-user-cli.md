# Excluir usuário por tenant

Use `npm run delete-user -- <email> <tenantId>` para selecionar o usuário. O tenant é obrigatório também com o isolamento estrito desativado; o comando recusa o identificador de sistema e não conecta ao banco se o identificador for inválido ou ausente. Confira o tenant e o identificador exibidos na confirmação antes de autorizar a exclusão.

Dados legados sem `tenantId` precisam ser migrados antes de usar o comando. As confirmações de exclusão, histórico de transações e coordenação de processos continuam sendo exigidas.
