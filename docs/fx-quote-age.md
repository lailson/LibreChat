# Sensor de câmbio (`scripts/fx-quote-age.cjs`)

O sensor lê `meta.fx` de `pricing/provider-costs.yaml` e vigia duas coisas:

- a **idade** da cotação (`checked_at` + `staleness_days`, com 1 dia de folga);
- a **margem** da tabela BRL (`per_usd / image_divisor - 1`), contra zero e
  contra `margin_floor_pct`.

Ele roda pelo cron semanal e no push da `main` que muda o yaml
(`.github/workflows/labschat-fx-quote-age.yml`), sem `npm install`. Por isso o
yaml é lido pelo js-yaml 4.3.2 vendorizado em `scripts/vendor/js-yaml`.

## Issues e códigos de saída

| Situação                                  | Issue                                             | Saída |
| ----------------------------------------- | ------------------------------------------------- | ----- |
| cotação vencida ou `checked_at` no futuro | `fx-quote-stale` aberta ou comentada              | 1     |
| cotação <= divisor                        | `fx-margin-negative`                              | 1     |
| margem abaixo do piso                     | `fx-margin-low`                                   | 0     |
| yaml fora do esquema ou do domínio        | `fx-sensor-unreadable`; as outras não são mexidas | 2     |

Uma leitura boa fecha as issues que deixaram de valer, inclusive a
`fx-sensor-unreadable`.

## Esquema estrito de `meta.fx`

- **Moedas:** cada moeda é `XXX`, em três maiúsculas, e traz um mapa. A moeda
  `BRL` é obrigatória e precisa de `image_divisor` e `margin_floor_pct`.
- **Campos obrigatórios:** `per_usd`, `checked_at` (texto `'AAAA-MM-DD'` entre
  aspas) e `staleness_days` (inteiro > 0).
- **Outras chaves:** só texto de apoio (`source`, `note`, `*_note`). Qualquer
  outra chave é recusada, para que um campo vigiado escrito errado não vire
  "campo ausente".

## Domínio dos números da margem

A margem é decidida com frações decimais exatas (BigInt), sem arredondar. Essa
conta só é exata se o número que chega ao sensor for o decimal escrito no yaml.
Por isso o domínio é conferido no **texto** do yaml, e não no double:

| Campo              | Forma                        | Faixa         |
| ------------------ | ---------------------------- | ------------- |
| `per_usd`          | decimal simples, até 8 casas | 0.01 a 100000 |
| `image_divisor`    | decimal simples, até 8 casas | 0.5 a 50      |
| `margin_floor_pct` | decimal simples, até 8 casas | > 0 e < 100   |

"Decimal simples" quer dizer sem sinal, sem expoente, sem base (`0x`), sem `_`
e sem zero à esquerda: `5.5593`, `6` e `0.00000001` passam; `+5.49`, `5.5e0`,
`.5` e `05.5` não passam.

Com no máximo 6 dígitos inteiros e 8 casas, o número tem no máximo 14 dígitos
significativos. Assim o double o guarda sem perda, e `String(n)` devolve o
mesmo decimal.

As faixas têm estas razões:

- `per_usd` vale para qualquer moeda contra o dólar (JPY ~150, IDR ~16000);
- `image_divisor` é o divisor da tabela BRL (5,5 hoje);
- o piso é uma porcentagem.

Fora do domínio o sensor recusa com o motivo (`tem de ser decimal simples...`
ou `fora da faixa...`) e sai 2. Exemplos que a revisão da #387 mostrou dando
falso verde antes da recusa:

- `per_usd: 1000000000000000256`: o double escreve-se `...300`;
- `margin_floor_pct: 2.8e-14`: uma margem abaixo do piso fechava
  `fx-margin-low`;
- `per_usd: 5.52749999999999999`: o js-yaml devolve o double de `5.5275`, e uma
  margem 2e-16 abaixo do piso fechava `fx-margin-low`.

Para aceitar uma moeda ou um divisor fora dessas faixas, mude `DOMINIO_FX` no
sensor, este documento e as fronteiras do selftest juntos.

## Provas

- `node --test scripts/fx-quote-age.selftest.cjs`, no job `changes` do
  `labschat-ci.yml`: esquema, domínio, fronteiras exatas da margem, transições
  de issue com fetch falso e o processo real (exit 2 na recusa).
- `packages/data-schemas/src/methods/tx.provider-cost.spec.ts`: o sensor lê o
  mesmo valor que o js-yaml instalado, ou recusa. O veredito por issue é
  comparado com uma referência independente em inteiros de 10^-8.
- Os controles usam o fixture congelado `scripts/fx-quote-age.fixture.yaml`.
  Do arquivo de preços real a prova só exige que esteja legível e dentro do
  domínio, nunca que a cotação de hoje esteja saudável.
