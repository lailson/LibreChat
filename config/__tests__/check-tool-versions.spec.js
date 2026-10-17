const { versoesCitadas, invocaSemVersao } = require('../../scripts/check-tool-versions.cjs');

describe('check-tool-versions', () => {
  describe('versoesCitadas', () => {
    it('lê a versão de uma invocação', () => {
      expect(versoesCitadas('run: npx --yes oxfmt@0.52.0 --check', 'oxfmt')).toEqual(['0.52.0']);
    });

    it('devolve as duas quando o arquivo diverge de si mesmo', () => {
      const c = 'npx oxfmt@0.52.0 --write\nnpx oxfmt@0.53.0 --check';
      expect(versoesCitadas(c, 'oxfmt')).toEqual(['0.52.0', '0.53.0']);
    });

    // Um bump que edita as constantes e esquece a prosa acusava divergência
    // entre arquivos onde só havia um comentário desatualizado.
    it('ignora a versão citada em comentário de JS', () => {
      const c = '// roda oxfmt@9.9.9 no gate\nconst F = "npx oxfmt@0.52.0 --write";';
      expect(versoesCitadas(c, 'oxfmt')).toEqual(['0.52.0']);
    });

    it('ignora a versão citada em comentário de YAML/shell', () => {
      const c = '# antes era oxlint@1.0.0\n  run: npx --yes oxlint@1.67.0';
      expect(versoesCitadas(c, 'oxlint')).toEqual(['1.67.0']);
    });
  });

  describe('invocaSemVersao', () => {
    // `npx oxlint` flutua para a última publicada: nada "diverge", e sem esta
    // invariante o vigia diria "coerentes" com o hook fora de sincronia.
    it('acusa invocação sem versão fixada', () => {
      expect(invocaSemVersao('run: npx --yes oxlint --fix', 'oxlint')).toBe(true);
    });

    it('aceita invocação com versão fixada', () => {
      expect(invocaSemVersao('run: npx --yes oxlint@1.67.0', 'oxlint')).toBe(false);
    });

    // A palavra solta aparece em título de seção, nome de passo e mensagem de
    // resultado; tratá-las como invocação dava falso positivo em repositório são.
    it('não confunde menção em prosa com invocação', () => {
      expect(invocaSemVersao("titulo 'oxlint (repo inteiro, como a CI)'", 'oxlint')).toBe(false);
      expect(invocaSemVersao('      - name: oxlint', 'oxlint')).toBe(false);
      expect(invocaSemVersao("fecha ok 'oxlint + oxfmt'", 'oxlint')).toBe(false);
    });

    it('acusa a invocação solta mesmo quando outra linha fixa a versão', () => {
      const c = 'npx --yes oxlint@1.67.0\nnpx oxlint --fix';
      expect(invocaSemVersao(c, 'oxlint')).toBe(true);
    });

    // O estilo de shell daqui põe condição, invocação e mensagem numa linha só.
    // Casar `npx … <ferramenta>` com preguiça atravessava a linha inteira e
    // emparelhava o `npx` do começo com a MENÇÃO no fim. Como o vigia roda no
    // job `changes` do CI, que é always-on e sem filtro, o falso positivo travava o
    // repositório inteiro por causa de um texto de log. Os casos acima não
    // pegavam isto: todos citam a ferramenta em linha SEM `npx`.
    it('não emparelha o npx do começo com a menção no fim da mesma linha', () => {
      const c =
        "if npx --yes oxlint@1.67.0; then fecha ok 'oxlint'; else fecha fail 'oxlint/oxfmt'; fi";
      expect(invocaSemVersao(c, 'oxfmt')).toBe(false);
      expect(invocaSemVersao(c, 'oxlint')).toBe(false);
    });

    it('não confunde invocação de OUTRA ferramenta com a que se procura', () => {
      const c = '  run: npx --yes prettier --write x.json && echo pronto para oxlint';
      expect(invocaSemVersao(c, 'oxlint')).toBe(false);
    });

    it('ainda aceita flags entre o npx e a ferramenta', () => {
      expect(invocaSemVersao('npx --yes --quiet oxfmt@0.52.0 --write', 'oxfmt')).toBe(false);
      expect(invocaSemVersao('npx --yes --quiet oxfmt --write', 'oxfmt')).toBe(true);
    });
  });

  describe('continuação de linha do shell', () => {
    // Quebrar uma invocação longa com `\` é formatação normal, e a análise
    // linha a linha tirava a versão do campo de visão: o vigia acusava "não
    // invoca oxfmt@<versão>" e, rodando no job `changes` always-on, travaria
    // todo push por causa de uma quebra de linha.
    it('enxerga a versão quando a invocação é quebrada com barra', () => {
      const c = 'if npx --yes \\\n  oxfmt@0.52.0 --check "**/*.js"; then';
      expect(versoesCitadas(c, 'oxfmt')).toEqual(['0.52.0']);
      expect(invocaSemVersao(c, 'oxfmt')).toBe(false);
    });

    it('ainda acusa a invocação quebrada que não fixa versão', () => {
      const c = 'npx --yes \\\n  oxfmt --write';
      expect(invocaSemVersao(c, 'oxfmt')).toBe(true);
    });
  });

  describe('divergência dentro do mesmo arquivo', () => {
    // A dica de conserto (`falhou 'oxfmt (rode: npx oxfmt@X --write …)'`) não é
    // comentário, então escapa do semComentarios. Um bump que atualize a
    // invocação e esqueça a dica precisa ser acusado — mas como dica velha, não
    // como hook-contra-gate, que mandaria caçar divergência entre arquivos.
    it('enxerga as duas versões quando a dica de conserto envelhece', () => {
      const c = [
        'if npx --yes oxfmt@0.52.0 --check "**/*.js"; then',
        "  ok 'oxfmt'",
        'else',
        '  falhou \'oxfmt (rode: npx oxfmt@0.49.0 --write "**/*.js")\'',
        'fi',
      ].join('\n');
      expect(versoesCitadas(c, 'oxfmt')).toEqual(['0.52.0', '0.49.0']);
    });

    it('não confunde a dica com a invocação ao checar versão fixada', () => {
      const c = "falhou 'oxfmt (rode: npx oxfmt@0.52.0 --write)'";
      expect(invocaSemVersao(c, 'oxfmt')).toBe(false);
    });
  });
});
