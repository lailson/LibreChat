# Relatório de custos por tenant

Use `node config/generate-cost-report.js <tenantId>` para gerar o relatório de custos, créditos e saldo do tenant escolhido. O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. A opção existente `DAYS` continua controlando o período.

Dados legados sem `tenantId` precisam ser migrados antes do uso.
