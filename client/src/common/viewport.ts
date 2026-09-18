/**
 * A fronteira entre o layout de gaveta e o de trilho, alinhada ao Tailwind.
 *
 * Mora em `~/common` e não no `constants.ts` da barra porque `~/store` precisa
 * dela para normalizar os átomos na inicialização: com a constante dentro de
 * `~/components/UnifiedSidebar/`, a camada de estado passava a depender da de
 * componentes. Funcionava só enquanto aquele arquivo não importasse nada — e o
 * dia em que alguém lhe desse um import de volta para `~/store` fecharia um
 * ciclo que quebra a avaliação do módulo, a classe de falha mais difícil de
 * diagnosticar justamente ali.
 *
 * O valor: o `md` do Tailwind (sem override de `screens`) é `min-width: 768px`.
 * Enquanto isto foi `(max-width: 768px)`, os dois valiam ao mesmo tempo em
 * 768px — a largura do iPad em retrato —, e ali a gaveta montava com os
 * controles que a abrem já escondidos por `md:hidden`: o painel existia sem
 * caminho até ele.
 *
 * Em 767.98px eles não se sobrepõem. Sobra uma fresta de 0.02px — larguras
 * fracionárias existem sob zoom — em que NENHUM dos dois casa: ali o trilho de
 * desktop renderiza e os controles de celular também ficam visíveis. É o lado
 * inofensivo do erro (o painel continua alcançável, só há um controle a mais),
 * ao contrário da sobreposição anterior, que o tornava inalcançável.
 */
export const MOBILE_VIEWPORT = '(max-width: 767.98px)';
