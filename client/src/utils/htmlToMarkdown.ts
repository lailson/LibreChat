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

/** Sheets/Docs exportam TODAS as células como `<td>` — e o plugin GFM só
 *  converte tabela cuja primeira linha é cabeçalho (`<th>`/`<thead>`); as
 *  demais ele mantém como HTML cru (`keep`), que a bolha exibe literal. A
 *  primeira linha vira `<th>` quando a tabela não tem cabeçalho nenhum: é a
 *  convenção do colar-do-Excel e produz a tabela GFM que o remark-gfm
 *  renderiza. Tabela que já tem cabeçalho entra intocada. */
const promoteHeaderlessTables = (html: string): string => {
  if (typeof DOMParser === 'undefined') {
    return html;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let promoted = false;
  for (const table of Array.from(doc.body.querySelectorAll('table'))) {
    /** Tabela sem nenhuma linha derruba o plugin (`rows[0].parentNode` em
     *  undefined vira TypeError no filtro de `keep`). Sem linha não há o
     *  que converter: fora. */
    if (!table.rows || table.rows.length === 0) {
      table.remove();
      promoted = true;
      continue;
    }
    const firstRow = table.rows[0];
    const cells = Array.from(firstRow.children);
    if (cells.length === 0 || cells.every((cell) => cell.nodeName === 'TH')) {
      continue;
    }
    for (const cell of cells) {
      if (cell.nodeName !== 'TD') {
        continue;
      }
      const th = doc.createElement('th');
      /** Move os filhos VIVOS em vez de re-atribuir innerHTML: o re-parse
       *  criaria nós novos (uma tabela aninhada viraria outra árvore), e a
       *  promoção dela no snapshot do querySelectorAll editaria a árvore
       *  antiga, já destacada — o inner seguiria cru. */
      while (cell.firstChild) {
        th.appendChild(cell.firstChild);
      }
      cell.replaceWith(th);
    }
    promoted = true;
  }
  return promoted ? doc.body.innerHTML : html;
};

/** `|` e quebra de linha dentro da célula quebram a sintaxe da tabela GFM
 *  (a linha da célula vira linha nova da tabela). Sobrepõe a `tableCell` do
 *  plugin com o mesmo formato, escapando o pipe e achatando o conteúdo. */
turndown.addRule('tableCell', {
  filter: ['th', 'td'],
  replacement: function (content, node) {
    const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
    const prefix = index === 0 ? '| ' : ' ';
    const cell = content
      .replace(/\|/g, '\\|')
      .replace(/\s*\n+\s*/g, ' ')
      .trim();
    return prefix + cell + ' |';
  },
});

export function htmlToMarkdown(html: string): string {
  const limpo = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<o:p>|<\/o:p>/gi, '')
    .replace(/<(span|div|font)(\s[^>]*)?>\s*<\/\1>/gi, '')
    /** O Docs/Sheets precede o `<tbody>` de um `<colgroup>` (larguras de
     *  coluna). O plugin GFM só aceita a tbody como "primeira" se ela for o
     *  primeiro filho da tabela — com colgroup na frente, até tabela COM
     *  cabeçalho é mantida como HTML cru. Colgroup é só layout: fora. */
    .replace(/<colgroup[\s\S]*?<\/colgroup>/gi, '');
  /** Vazio = "não converti": o paste cai no comportamento padrão do browser
   *  (cola o text/plain) e a renderização mantém o trecho original — nunca
   *  estoura o handler de paste nem o render. */
  let convertido: string;
  try {
    convertido = turndown.turndown(promoteHeaderlessTables(limpo));
  } catch {
    return '';
  }
  return convertido
    .replace(/^- {2,}/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Mensagens gravadas antes do fix do paste carregam a `<table>` crua no
 *  texto. Na renderização, cada trecho com tabela HTML vira tabela GFM —
 *  sem migrar banco. Blocos de código cercado e código inline (ex.: um
 *  exemplo de HTML que o assistente mostrou) são intocados: são conteúdo
 *  literal, não tabela a converter. */
export function convertHtmlTablesToMarkdown(text: string): string {
  if (!/<table[\s>]/i.test(text)) {
    return text;
  }
  const parts = text.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        return part;
      }
      /** Ganancioso até o ÚLTIMO `</table>` do trecho: no não-ganancioso, uma
       *  tabela aninhada corta no `</table>` interno e a cauda vaza como
       *  texto na mensagem. Tabelas irmãs (com texto entre elas) também
       *  atravessam juntas o turndown, que preserva o texto do meio. */
      return part.replace(/<table[\s\S]*<\/table>/i, (match) => {
        const markdown = htmlToMarkdown(match);
        if (!markdown) {
          return match;
        }
        /** A tabela GFM precisa de linha própria: sem o colchão de linhas
         *  vazias, o texto vizinho gruda na linha do pipe e quebra a
         *  delimitação da tabela no remark-gfm. */
        return `\n\n${markdown}\n\n`;
      });
    })
    .join('');
}
