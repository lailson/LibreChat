import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

/**
 * LabsChat: colar do Word/Docs no composer. A textarea é texto puro — o
 * clipboard do Office traz `text/html` (que a textarea ignora) e o resultado
 * era texto sem formatação nenhuma (relato de 21/09). Este conversor pega o
 * `text/html` e vira Markdown limpo: **negrito**, títulos, listas e tabelas
 * (GFM) — o formato que o composer fala e a mensagem renderiza.
 */
const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});
turndown.use(gfm);

/** O turndown escapa os caracteres markdown do texto de origem (`\#`,
 *  `\*\*`) para preservá-los literais — proteção que aqui vira o contrário:
 *  o destino é um composer que fala Markdown e a mensagem renderiza, e colar
 *  uma FONTE markdown (tutorial, bloco de sintaxe) saía com os caracteres
 *  crus na bolha (medido 22/09: guia de sintaxe colada gravou `\#`/`\*\*`).
 *  Escape de identidade: o que o usuário colou entra como veio. O `_`
 *  intra-palavra (nome_de_arquivo) não enfatiza no CommonMark, e `|` nem
 *  está na lista de escapes do turndown — sem regressão nos dois casos. */
turndown.escape = (string: string) => string;

/** O Word/Docs encharcam o HTML de tags de layout que virariam lixo no
 *  Markdown: comentários condicionais, spans vazios e as folhas de estilo
 *  inline de cada parágrafo. Removidos antes do turndown, que já ignora o que
 *  não mapeia (DIV, CLASS, STYLE), mas os vazios ele transforma em `\n\n` em
 *  cadeia — daí a compressão de linhas vazias no fim. */
export function htmlToMarkdown(html: string): string {
  const limpo = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<o:p>|<\/o:p>/gi, '')
    .replace(/<(span|div|font)(\s[^>]*)?>\s*<\/\1>/gi, '');
  return turndown
    .turndown(limpo)
    .replace(/^- {2,}/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
