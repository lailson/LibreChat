import { htmlToMarkdown } from '~/utils/htmlToMarkdown';

describe('htmlToMarkdown — colar do Word/Docs no composer', () => {
  it('converte negrito e itálico para ** e _', () => {
    const md = htmlToMarkdown('<p>Texto com <b>negrito</b> e <i>itálico</i>.</p>');
    expect(md).toContain('**negrito**');
    expect(md).toContain('_itálico_');
    expect(md).not.toContain('<b>');
  });

  it('converte título para ATX (#)', () => {
    const md = htmlToMarkdown('<h2>Relatório Semanal</h2>');
    expect(md).toMatch(/^## Relatório Semanal|^## Relatório Semanal/m);
  });

  it('converte lista não ordenada com marcador -', () => {
    const md = htmlToMarkdown('<ul><li>item um</li><li>item dois</li></ul>');
    expect(md).toContain('- item um');
    expect(md).toContain('- item dois');
  });

  it('converte tabela GFM preservando colunas', () => {
    const md = htmlToMarkdown(
      '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
    );
    expect(md).toContain('| A |');
    expect(md).toContain('| 1 |');
  });

  it('limpa o lixo do Word (o:p, comentários, spans vazios)', () => {
    const md = htmlToMarkdown(
      '<!--[if gte mso 9]><xml>lixo</xml><![endif]--><p><o:p>Clean</o:p></p><span></span><span></span>',
    );
    expect(md).toBe('Clean');
    expect(md).not.toContain('<o:p>');
  });

  it('não injeta HTML bruto que a mensagem interpretaria', () => {
    const md = htmlToMarkdown('<p>texto com <script>alert(1)</script>tag</p>');
    expect(md).not.toContain('<script>');
  });

  it('não escapa a FONTE markdown colada (guia de sintaxe vira renderização, medido 22/09)', () => {
    const md = htmlToMarkdown(
      '<p># Markdown syntax guide</p><p>**This text will be bold**</p><p>*This text will be italic*</p>',
    );
    expect(md).toContain('# Markdown syntax guide');
    expect(md).toContain('**This text will be bold**');
    expect(md).toContain('*This text will be italic*');
    expect(md).not.toContain('\\#');
    expect(md).not.toContain('\\*');
  });
});
