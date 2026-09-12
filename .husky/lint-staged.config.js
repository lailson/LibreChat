// O hook espelha o que o gate cobra, nas MESMAS versões: `labschat-ci`, job
// "Lint & format", roda `oxlint@1.67.0` e `oxfmt@0.52.0 --check`. Um hook que
// conserta para um estilo que o gate reprova é pior que hook nenhum.
//
// Era `prettier --write` + `eslint --fix` + `eslint`, herdado do upstream junto
// com o `eslint-ci.yml` que cobra prettier no CI. Aquele workflow está
// neutralizado (dispatch manual) e estes elos ficaram para trás, formando um
// laço fechado — medido em 12/09/2026 sobre client/vite.config.ts:
//
//   1. arquivo no estilo do oxfmt (= main = gate)
//   2. commit: prettier --write converte para o estilo do prettier
//   3. push: oxfmt --check reprova
//   4. oxfmt --write corrige; no commit seguinte o passo 2 desfaz
//
// Trocar só o formatador não bastava: `eslint.config.mjs` traz
// `'prettier/prettier': 'error'` via eslint-plugin-prettier, então o
// `eslint --fix` reimpunha o prettier logo depois do oxfmt. Por isso o eslint
// sai daqui junto — enquanto aquela regra existir, qualquer eslint nesta cadeia
// (com --fix ou sem, porque ela acusa como erro) contradiz o gate.
//
// JSON segue no prettier: o oxfmt não o formata e o gate não o cobra.
// `--no-error-on-unmatched-pattern` nas DUAS, e SÓ aqui, nunca no gate.
//
// O lint-staged passa os arquivos staged um a um, e as duas ferramentas têm
// listas de ignorados: `.oxlintrc.json` traz `client/vite.config.ts` — o
// arquivo no centro desta classe de defeito — e o oxfmt soma `.gitignore` e
// `.prettierignore` ao seu `.oxfmtrc.json`, então o raio dele é maior. Medido
// em 12/09/2026 com um arquivo ignorado: `oxlint` sai 1 ("No files found to
// lint"), `oxfmt` sai 2 ("All matched files may have been excluded by ignore
// rules"). Nos dois casos o commit morre por uma razão que a mensagem não
// explica — o mesmo defeito que este arquivo veio consertar, e que o
// `prettier --write` anterior não tinha, porque tolerava arquivo ignorado.
//
// No CI a flag não entra: lá o glob é a árvore inteira e nenhum arquivo casando
// é defeito de verdade.
const SEM_ERRO_SE_IGNORADO = '--no-error-on-unmatched-pattern';
const OXFMT = `npx --yes oxfmt@0.52.0 ${SEM_ERRO_SE_IGNORADO} --write`;
const OXLINT = `npx --yes oxlint@1.67.0 ${SEM_ERRO_SE_IGNORADO}`;

module.exports = {
  '*.{js,jsx,ts,tsx,cjs}': [OXFMT, OXLINT],
  '*.json': ['prettier --write'],
};
