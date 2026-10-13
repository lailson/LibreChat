/*
 * Peças do browser-smoke que a prova dele também usa.
 *
 * O `browser-smoke.cjs` executa as passagens ao ser carregado, então não dá
 * para importá-lo. O que a prova (`scripts/browser-smoke.selftest.cjs`) precisa
 * exercitar mora aqui: achar o chromium e abrir o seletor de anexo.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function carregaChromium() {
  try {
    // runner de CI: npm i --no-save playwright-core na raiz resolve direto
    return require('playwright-core');
  } catch {
    // máquina de desenvolvimento: client/node_modules tem a versão cujos
    // browsers estão no cache local (a raiz pede build que não está)
    return require(path.join(__dirname, '..', '..', 'client', 'node_modules', 'playwright-core'));
  }
}

/** Cache local tem chromium-1228; o playwright-core resolvido pede 1194. */
function achaExecutavel() {
  if (process.env.SMOKE_CHROMIUM) {
    return process.env.SMOKE_CHROMIUM;
  }
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) {
    return undefined;
  }
  // Ordem NUMÉRICA: com `.sort()` lexicográfico, 'chromium-999' fica à frente
  // de 'chromium-1228' e a máquina com os dois no cache resolveria o build
  // errado — justamente o que esta função existe para acertar.
  const versoes = fs
    .readdirSync(cacheDir)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.slice('chromium-'.length)) - Number(a.slice('chromium-'.length)));
  for (const v of versoes) {
    for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const cand = path.join(cacheDir, v, sub, 'chrome');
      if (fs.existsSync(cand)) {
        return cand;
      }
    }
  }
  return undefined;
}

// Rótulos localizados, pt-BR e en — os dois idiomas que a frota usa.
// com_ui_upload_ocr_text: o item do menu legado que extrai o texto no upload
// (tool_resource=context).
const ROTULO_TEXTO = /^(carregar como texto|upload as text)$/i;
// com_files_upload_local_machine: a origem "computador" do menu unificado com
// SharePoint, que só escolhe a origem; o destino quem decide é o servidor.
const ROTULO_LOCAL = /^(do computador local|from local computer)$/i;

/**
 * Abre o seletor de arquivo do composer, nos três formatos que ele tem desde a
 * 0.8.8 (upstream #15763, "Route Attachments and Provision Tools Lazily"):
 *
 *   - LEGADO (`fileConfig.legacyFileUploadUX: true`): menu
 *     `#attach-file-menu-button`, um item por destino. Usa "Carregar como
 *     texto".
 *   - UNIFICADO (o padrão sem a chave): botão único `#attach-file-button`, que
 *     abre o seletor direto. O servidor roteia por MIME, e `text/plain` vai
 *     para `text`: o mesmo efeito de "Carregar como texto".
 *   - UNIFICADO COM SHAREPOINT: volta o `#attach-file-menu-button`, mas o menu
 *     escolhe a origem. Usa "Do Computador Local".
 *
 * "Carregar como texto" vence "Do Computador Local" quando os dois existem: são
 * dois locators, não uma alternância no regex, porque `.first()` pegaria o que
 * vier antes no DOM.
 *
 * O menu legado SEM "Carregar como texto" não cai para "Anexar Arquivos": ali o
 * arquivo iria nativo ao provider, e o eco do marcador deixaria de provar que o
 * texto foi extraído. Nenhum dos dois botões na tela também pula. Pular é
 * ausência de feature, não defeito, então volta `{ pulada }` em vez de lançar.
 *
 * @returns {Promise<{chooser: import('playwright-core').FileChooser, via: string} | {pulada: string}>}
 */
async function abrirSeletorDeAnexo(page, { timeoutMs }) {
  const presente = await page
    .waitForSelector('#attach-file-menu-button, #attach-file-button', { timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
  if (!presente) {
    return {
      pulada:
        `o composer não mostrou #attach-file-menu-button nem #attach-file-button em ${timeoutMs / 1000}s ` +
        '(anexo desligado neste alvo, ou o composer mudou de novo).',
    };
  }

  let gatilho;
  let via;
  if ((await page.locator('#attach-file-menu-button').count()) > 0) {
    await page.click('#attach-file-menu-button');
    const itemTexto = page.locator('[role="menuitem"]', { hasText: ROTULO_TEXTO }).first();
    const itemLocal = page.locator('[role="menuitem"]', { hasText: ROTULO_LOCAL }).first();
    // O menu é um popup do Ariakit: abre depois do clique. Espera o primeiro
    // item de qualquer tipo antes de contar, senão a contagem sai 0 no meio
    // da animação e a passagem pula num alvo saudável. Menu que não abre
    // lança: o botão existe e não responde, e isso é defeito, não feature
    // ausente.
    await page.waitForSelector('[role="menuitem"]', { timeout: timeoutMs });
    if ((await itemTexto.count()) > 0) {
      gatilho = () => itemTexto.click();
      via = 'menu: carregar como texto';
    } else if ((await itemLocal.count()) > 0) {
      gatilho = () => itemLocal.click();
      via = 'menu: do computador local';
    } else {
      return {
        pulada:
          'o menu de anexos não oferece "Carregar como texto" nem "Do Computador Local" ' +
          '(capacidade context/OCR desligada neste alvo).',
      };
    }
  } else {
    gatilho = () => page.click('#attach-file-button');
    via = 'botão único';
  }

  // O handler do item (ou do botão) seta o accept e clica o input escondido:
  // o filechooser tem de estar armado ANTES do clique.
  const chooserPromise = page.waitForEvent('filechooser', { timeout: timeoutMs });
  await gatilho();
  return { chooser: await chooserPromise, via };
}

module.exports = { carregaChromium, achaExecutavel, abrirSeletorDeAnexo };
