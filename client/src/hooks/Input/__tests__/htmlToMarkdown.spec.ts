import { htmlToMarkdown, convertHtmlTablesToMarkdown } from '~/utils/htmlToMarkdown';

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

  /** Sheets/Docs exportam só `<td>` — sem `<th>`, o plugin GFM mantém a tabela
   *  como HTML cru (`keep`), que a bolha exibe literal (conversa 6557c09d).
   *  O HTML real ainda traz colgroup e attrs de layout — cópia fiel do clipboard. */
  it('converte tabela SEM cabeçalho (Sheets/Docs) promovendo a primeira linha a header', () => {
    const md = htmlToMarkdown(
      '<table xmlns="http://www.w3.org/1999/xhtml" border="1" style="table-layout:fixed" data-sheets-root="1"><colgroup><col width="280"></colgroup><tbody><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-decoration:underline;color:#1155cc;"><a class="in-cell-link" href="mailto:a@b.c" target="_blank">a@b.c</a></td></tr><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-decoration:underline;color:#1155cc;"><a class="in-cell-link" href="mailto:d@e.f" target="_blank"><span style="font-size:10pt;font-family:Arial;color:#1155cc;">d@e.f</span></a></td></tr></tbody></table>',
    );
    expect(md).not.toContain('<table');
    expect(md.split('\n')[0]).toBe('| [a@b.c](mailto:a@b.c) |');
    expect(md).toContain('| --- |');
    expect(md).toContain('| [d@e.f](mailto:d@e.f) |');
  });

  it('converte a tabela 2x2 do Google Docs (sem th, com colgroup) em tabela GFM completa', () => {
    const md = htmlToMarkdown(
      '<table style="border:none;border-collapse:collapse;"><colgroup><col width="333"><col width="333"></colgroup><tbody><tr style="height:0pt"><td style="border:solid #000000 1pt;vertical-align:top;padding:5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;">coluna 1</span></p></td><td style="border:solid #000000 1pt;vertical-align:top;padding:5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;">coluna 2</span></p></td></tr><tr style="height:0pt"><td style="border:solid #000000 1pt;vertical-align:top;padding:5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;">valor 1&nbsp;</span></p></td><td style="border:solid #000000 1pt;vertical-align:top;padding:5pt;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;">valor 2</span></p></td></tr></tbody></table>',
    );
    expect(md).not.toContain('<table');
    expect(md).toContain('| coluna 1 | coluna 2 |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| valor 1 | valor 2 |');
  });

  it('escapa | e acha quebra de linha dentro da célula (não quebra a linha da tabela GFM)', () => {
    const md = htmlToMarkdown(
      '<table><tr><td>a | b</td></tr><tr><td>linha1<br>linha2</td></tr></table>',
    );
    expect(md.split('\n')[0]).toBe('| a \\| b |');
    expect(md).toContain('| linha1 linha2 |');
  });

  it('não promove header em tabela que já tem th (comportamento do plugin segue intacto)', () => {
    const md = htmlToMarkdown(
      '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>',
    );
    expect(md).toContain('| A |');
    expect(md).toContain('| 1 |');
  });

  it('tabela vazia no meio do conteúdo não derruba a conversão (plugin lança em rows[0] undefined)', () => {
    const md = htmlToMarkdown('<table><tr><td>a</td></tr></table> texto <table></table>');
    expect(md).toContain('| a |');
    expect(md).toContain('texto');
    expect(md).not.toContain('<table');
  });
});

describe('convertHtmlTablesToMarkdown — mensagens legadas na renderização', () => {
  it('converte a tabela crua no meio do texto, mantendo o texto ao redor', () => {
    const out = convertHtmlTablesToMarkdown(
      'segue a lista:\n<table><tr><td>email</td></tr><tr><td>a@b.c</td></tr></table>\npronto',
    );
    expect(out).not.toContain('<table');
    expect(out).toContain('segue a lista:');
    expect(out).toContain('| email |');
    expect(out).toContain('| a@b.c |');
    expect(out).toContain('pronto');
  });

  it('não toca tabela dentro de bloco de código cercado nem em código inline', () => {
    const text =
      'exemplo:\n```html\n<table><tr><td>x</td></tr></table>\n```\ne inline `<table>` mesmo.';
    expect(convertHtmlTablesToMarkdown(text)).toBe(text);
  });

  it('é no-op para texto sem tabela (não paga o custo fora do gate)', () => {
    expect(convertHtmlTablesToMarkdown('# título\n\nparágrafo com | pipe')).toBe(
      '# título\n\nparágrafo com | pipe',
    );
  });

  it('tabela vazia não quebra a renderização nem perde o texto ao redor', () => {
    const out = convertHtmlTablesToMarkdown('antes <table></table> depois');
    expect(out).toContain('antes');
    expect(out).toContain('depois');
  });

  it('tabelas aninhadas não vazam cauda de tags na mensagem', () => {
    const out = convertHtmlTablesToMarkdown(
      '<table><tr><td>fora <table><tr><td>dentro</td></tr></table></td></tr></table>',
    );
    expect(out).not.toMatch(/<\/?(td|tr|tbody)\b/i);
  });

  it('tabelas irmãs viram tabelas GFM em linhas próprias (texto do meio não gruda no pipe)', () => {
    const out = convertHtmlTablesToMarkdown(
      'intro <table><tr><td>a1</td></tr></table> meio <table><tr><td>b1</td></tr></table> fim',
    );
    expect(out).not.toContain('<table');
    const lines = out.split('\n').map((line) => line.trim());
    expect(lines).toContain('| a1 |');
    expect(lines).toContain('| b1 |');
    expect(lines).toContain('meio');
    expect(lines).toContain('intro');
    expect(lines).toContain('fim');
  });
});
