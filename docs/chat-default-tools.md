# Ferramentas padrão do chat sem agente

Cards #600 e #614. Vale para conversas **sem agente** (o agente efêmero que o
chat monta a partir do modelSpec selecionado).

## Calculadora

O modelSpec ganhou o campo `calculator`. Com `calculator: true`, toda conversa
nova naquele spec já vem com a ferramenta `calculator` equipada: o selo
"Calculadora" aparece ativo no compositor, e o modelo recebe a ferramenta sem
que o usuário precise marcar nada.

```yaml
modelSpecs:
  list:
    - name: "gpt-5.4-mini"
      calculator: true   # padrão: ausente = desligada (comportamento anterior)
      preset: { endpoint: "openAI", model: "gpt-5.4-mini" }
```

Regras:

- **Padrão sem o campo é desligado.** Imagem nova sem mudança no inventário
  não muda nada.
- **O usuário pode desligar.** O selo e o item "Calculadora" do menu de
  ferramentas mandam `ephemeralAgent.calculator: false`, e essa escolha vence o
  padrão do spec (`packages/api/src/agents/calculator.ts`). É diferente das
  outras flags (`executeCode`, `webSearch`…), em que o spec força a ferramenta.
- A escolha do usuário fica por conversa (`LAST_CALCULATOR_TOGGLE_<convo>`), e o
  pin do selo em `LAST_CALCULATOR_TOGGLE_pinned`.
- Agentes persistidos não mudam: neles a calculadora continua sendo escolhida
  no painel do agente.
- **Ligar o padrão alcança conversas novas.** Numa conversa já aberta, vale o
  último estado salvo no navegador (expira em 2 dias), então ela pode seguir
  sem calculadora até lá.
- **O item "Calculadora" aparece no menu de ferramentas de todo tenant** numa
  imagem com este campo, mesmo com o padrão desligado. Ele só equipa a
  ferramenta se o usuário marcar (ferramenta interna, sem credencial nem custo
  externo).

### Como mudar o padrão

Configuração vem do inventário: o `labschat-ansible` monta `modelSpecs` a
partir do catálogo, então o padrão se liga ali (por spec no catálogo ou em
todos os specs no `assemble-catalog.yml`). **Só depois que o tenant estiver
numa imagem com este campo** — imagem anterior descarta o campo em silêncio.

## Executor de código

Já é configurável sem mudança no fork: `executeCode: true` no modelSpec equipa
`execute_code` em toda conversa daquele spec. Exige o sandbox de código
configurado no tenant e, diferente da calculadora, o usuário não consegue
desligá-lo naquele spec.
