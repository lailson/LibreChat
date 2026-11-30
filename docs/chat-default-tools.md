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
- **Só a escolha do usuário é gravada; o padrão do spec nunca.** O cliente
  resolve "escolha do usuário, senão padrão do spec ativo" na hora de mostrar o
  selo, e o servidor resolve igual na hora de montar o agente. Por isso trocar
  de spec dentro da mesma conversa segue o spec novo (com → sem desliga, sem →
  com liga), a menos que o usuário tenha marcado ou desmarcado a calculadora
  naquela conversa — aí vale a escolha dele, em qualquer spec.
- **O opt-out é por navegador.** A escolha fica no `localStorage`, por conversa
  (`LAST_CALCULATOR_TOGGLE_<convo>`); outro navegador ou aparelho não a vê e
  usa o padrão do spec. O pin do selo fica em `LAST_CALCULATOR_TOGGLE_pinned`.
- **A escolha expira 2 dias depois da última visita à conversa**, não 2 dias
  depois do clique: cada vez que a conversa é aberta o valor é regravado e o
  prazo recomeça. Expirada, a conversa volta ao padrão do spec.
- **Rascunho de conversa nova:** desligar antes da primeira mensagem sobrevive a
  recarregar a página e a trocar de spec (`LAST_CALCULATOR_TOGGLE_new`). Quando
  a primeira mensagem sai (com ou sem spec), a escolha passa para a conversa
  criada e o rascunho é limpo, então a próxima conversa nova começa no padrão
  do spec.
- Agentes persistidos não mudam: neles a calculadora continua sendo escolhida
  no painel do agente.
- **Ligar o padrão alcança também conversas já abertas**, desde que o usuário
  não tenha escolhido nelas.
- **O item "Calculadora" aparece no menu de ferramentas de todo tenant** com a
  capability `tools` no endpoint de agentes (`endpoints.agents.capabilities`;
  está no padrão), mesmo com o padrão do spec desligado. Sem `tools`, item e
  selo somem, porque o servidor descarta a ferramenta nesse caso. Ele só equipa
  a ferramenta se o usuário marcar (ferramenta interna, sem credencial nem
  custo externo).
- **Conversa com modelo adicional** (comparação lado a lado): o modelo
  adicional decide a calculadora pelo selo da conversa (o `ephemeralAgent` da
  requisição; o cliente não manda toggle próprio do adicional) e, sem escolha
  no selo, pelo padrão do **próprio** spec — nunca herda a calculadora da
  conversa principal. Selo desligado vale também para o adicional.

### Como mudar o padrão

Configuração vem do inventário: o `labschat-ansible` monta `modelSpecs` a
partir do catálogo, então o padrão se liga ali (por spec no catálogo ou em
todos os specs no `assemble-catalog.yml`). **Só depois que o tenant estiver
numa imagem com este campo** — imagem anterior descarta o campo em silêncio.

**Ligar em todos os specs manda `tools` em toda mensagem.** Com a calculadora
equipada, cada requisição ao provedor leva a definição da ferramenta (alguns
tokens a mais de entrada por mensagem) e passa a exigir tool calling do
modelo. **Modelo sem tool calling quebra:** o provedor recusa a requisição e o
usuário vê erro em vez de resposta. Antes de ligar em lote:

- ligue só nos specs cujo modelo suporta tool calling (confira na página do
  modelo no provedor/OpenRouter o suporte a `tools`);
- teste num tenant de homologação: abra uma conversa nova em cada spec ligado,
  pergunte uma conta ("quanto é 1234 × 5678?") e confira que a resposta mostra
  a chamada da calculadora, sem erro do provedor;
- spec cujo modelo não suporta: deixe `calculator` ausente (ou `false`).

## Executor de código

Já é configurável sem mudança no fork: `executeCode: true` no modelSpec equipa
`execute_code` em toda conversa daquele spec. Exige o sandbox de código
configurado no tenant e, diferente da calculadora, o usuário não consegue
desligá-lo naquele spec.
