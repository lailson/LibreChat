# Relatório de custos por usuário e tenant

Use `node config/generate-cost-report-by-user.js <tenantId>` para gerar o relatório de usuários e transações do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. A opção existente `DAYS` continua controlando o período.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
