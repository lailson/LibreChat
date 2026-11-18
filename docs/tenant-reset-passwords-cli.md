# Redefinir senhas em lote por tenant

Defina `LIBRECHAT_CLI_TENANT_ID` com o tenant antes de chamar `node config/reset-passwords.js` e informe as opções existentes. Por exemplo, `LIBRECHAT_CLI_TENANT_ID=tenant-a node config/reset-passwords.js --all` seleciona apenas usuários do tenant A e mantém as confirmações do comando.

O tenant é obrigatório também com isolamento estrito desativado; identificadores ausentes, inválidos ou de sistema são recusados antes da conexão ao MongoDB. Dados legados sem `tenantId` precisam ser migrados antes do uso. Prefira informar senhas nos prompts, sem colocá-las na linha de comando.
