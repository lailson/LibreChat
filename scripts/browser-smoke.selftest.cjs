#!/usr/bin/env node
/**
 * Prova da abertura do seletor de anexo do browser-smoke contra os formatos
 * que o composer tem desde a 0.8.8.
 *
 * Existe porque a passagem 4 ficou vermelha na 0.7.0 e na 0.7.1 sem que o
 * upload estivesse quebrado: o upstream #15763 ligou o modo de upload
 * unificado, o `#attach-file-menu-button` sumiu do composer e o smoke esperou
 * 30s por ele (incidente 2026-10-13). O sensor dependia de UM formato de UI.
 *
 * Cada fixture reproduz o DOM que o `AttachFileMenu.tsx` renderiza no modo
 * correspondente: os ids, o `role="menuitem"`, os rótulos pt-BR e o input de
 * arquivo escondido que o item clica. O menu abre num tick depois do clique,
 * como o popup do Ariakit. Asserção por CAMINHO: abrir "um" seletor não basta
 * se foi pelo item errado, porque o destino do arquivo muda com o item.
 *
 *   node scripts/browser-smoke.selftest.cjs
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { carregaChromium, achaExecutavel, abrirSeletorDeAnexo } = require('./lib/smoke.cjs');

/** Curto de propósito: o caso sem botão tem de PULAR, e esperar o prazo do
 *  smoke (45s) só tornaria a prova lenta, sem medir nada a mais. */
const TIMEOUT_MS = 2000;

/** Input escondido + função que monta um menu de itens; cada item registra o
 *  próprio rótulo em `window.__clicado` e clica o input, como o handler real. */
const BASE = `
<textarea id="prompt-textarea"></textarea>
<input type="file" id="arquivo" style="display:none" />
<script>
  window.__clicado = null;
  function abreArquivo(rotulo) {
    window.__clicado = rotulo;
    document.getElementById('arquivo').click();
  }
  function montaMenu(rotulos) {
    setTimeout(() => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      for (const r of rotulos) {
        const item = document.createElement('div');
        item.setAttribute('role', 'menuitem');
        item.textContent = r;
        item.onclick = () => abreArquivo(r);
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
    }, 50);
  }
</script>`;

function menu(rotulos) {
  return `${BASE}
<button id="attach-file-menu-button" aria-label="Opções de anexar arquivo"
  onclick='montaMenu(${JSON.stringify(rotulos)})'>clipe</button>`;
}

const CASOS = [
  {
    nome: 'menu legado (legacyFileUploadUX: true)',
    html: menu(['Anexar Arquivos', 'Carregar como texto', 'Pesquisa de arquivos']),
    espera: { via: 'menu: carregar como texto', clicado: 'Carregar como texto' },
  },
  {
    nome: 'botão unificado (padrão sem a chave)',
    html: `${BASE}
<button id="attach-file-button" aria-label="Anexar Arquivos"
  onclick="abreArquivo('botão')">clipe</button>`,
    espera: { via: 'botão único', clicado: 'botão' },
  },
  {
    nome: 'unificado com SharePoint',
    html: menu(['Do Computador Local', 'Do SharePoint']),
    espera: { via: 'menu: do computador local', clicado: 'Do Computador Local' },
  },
  {
    nome: 'nenhum dos dois',
    html: BASE,
    espera: { pulada: /nem #attach-file-button/ },
  },
  // Os dois abaixo não são modos do composer: fixam as regras da escolha.
  {
    // "Carregar como texto" vence mesmo vindo DEPOIS no DOM. Com um regex de
    // alternância e `.first()`, quem viesse antes ganharia.
    nome: 'menu com os dois rótulos: texto vence',
    html: menu(['Do Computador Local', 'Carregar como texto']),
    espera: { via: 'menu: carregar como texto', clicado: 'Carregar como texto' },
  },
  {
    // Legado sem OCR/contexto: "Anexar Arquivos" mandaria o .txt ao provider,
    // e o eco do marcador deixaria de provar a extração. Pula.
    nome: 'menu legado sem "Carregar como texto"',
    html: menu(['Anexar Arquivos', 'Pesquisa de arquivos']),
    espera: { pulada: /não oferece "Carregar como texto"/ },
  },
];

const falhas = [];
function checa(rotulo, ok, detalhe) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${rotulo}${ok ? '' : ` — ${detalhe}`}`);
  if (!ok) {
    falhas.push(rotulo);
  }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-selftest-'));
  const arquivo = path.join(dir, 'anexo.txt');
  fs.writeFileSync(arquivo, 'conteúdo de prova\n', 'utf8');

  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });

  try {
    for (const caso of CASOS) {
      console.log(`\n[${caso.nome}]`);
      const page = await browser.newPage();
      try {
        await page.setContent(caso.html);
        const inicio = Date.now();
        let r;
        try {
          r = await abrirSeletorDeAnexo(page, { timeoutMs: TIMEOUT_MS });
        } catch (e) {
          checa('não lança', false, e.message.split('\n')[0]);
          continue;
        }

        if (caso.espera.pulada) {
          checa('pula', Boolean(r.pulada), `abriu por ${r.via}`);
          checa(
            'com o motivo certo',
            caso.espera.pulada.test(r.pulada || ''),
            `motivo: ${r.pulada}`,
          );
          // Pular dentro do prazo do próprio lib, não depois de um timeout
          // de outra camada (o do playwright é 30s).
          checa(
            'sem esperar além do prazo',
            Date.now() - inicio < TIMEOUT_MS * 2,
            `${Date.now() - inicio}ms`,
          );
          continue;
        }

        checa('abre o seletor', Boolean(r.chooser), `pulou: ${r.pulada}`);
        if (!r.chooser) {
          continue;
        }
        checa('pelo caminho certo', r.via === caso.espera.via, `via "${r.via}"`);
        const clicado = await page.evaluate(() => window.__clicado);
        checa('clicando o item certo', clicado === caso.espera.clicado, `clicou "${clicado}"`);
        await r.chooser.setFiles(arquivo);
        const n = await page.evaluate(() => document.getElementById('arquivo').files.length);
        checa('o arquivo chega ao input', n === 1, `${n} arquivo(s)`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('');
  if (falhas.length) {
    console.error(`browser-smoke.selftest: ${falhas.length} FALHA(S) — ${falhas.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  console.log('browser-smoke.selftest: todas as provas passaram.');
})().catch((e) => {
  console.error(`browser-smoke.selftest: erro de execução — ${e.message}`);
  process.exitCode = 2;
});
