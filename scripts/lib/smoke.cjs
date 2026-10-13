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

const HABILITADO = ':not([disabled]):not([aria-disabled="true"])';
const MENU = '#attach-file-menu-button';
const BOTAO = '#attach-file-button';
const QUALQUER_CONTROLE = `${MENU}, ${BOTAO}`;
const CONTROLE_HABILITADO = `${MENU}${HABILITADO}, ${BOTAO}${HABILITADO}`;
// Os dois modos montam o popup com menuId="attach-file-menu" (AttachFileMenu.tsx).
const ITEM_DO_MENU = '#attach-file-menu [role="menuitem"]';

/** O elemento saiu do DOM entre achar e clicar: o composer trocou o controle. */
function sumiu(e) {
  return /not attached|detached|element is not connected/i.test(e.message);
}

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
 * Enquanto a config de arquivos carrega (`isPolicyResolved` falso), o composer
 * mostra o menu legado DESABILITADO e depois o troca pelo botão único. Por isso
 * a decisão espera um controle HABILITADO, e decide de novo se ele sair do DOM
 * entre a espera e o clique.
 *
 * "Carregar como texto" vence "Do Computador Local" quando os dois existem: são
 * dois locators, não uma alternância no regex, porque `.first()` pegaria o que
 * vier antes no DOM.
 *
 * Pula (`{ pulada }`, ausência de feature, não defeito) só com o composer
 * montado: nenhum controle de anexo, ou menu legado sem "Carregar como texto".
 * Ali "Anexar Arquivos" mandaria o arquivo nativo ao provider, e o eco do
 * marcador deixaria de provar que o texto foi extraído. Composer ausente lança.
 *
 * Controle desabilitado o prazo inteiro LANÇA: todo tenant da frota tem
 * upload, e o clipe travado é regressão. Só pula com `anexoDesligado`, a
 * declaração explícita de quem chama (no smoke, `SMOKE_ANEXO_DESLIGADO=1`) de
 * que o alvo tem o upload desligado de propósito (`fileConfig` com `disabled`).
 *
 * @returns {Promise<{chooser: import('playwright-core').FileChooser, via: string} | {pulada: string}>}
 */
async function abrirSeletorDeAnexo(page, { timeoutMs, anexoDesligado = false }) {
  const ate = Date.now() + timeoutMs;
  const restante = () => Math.max(1, ate - Date.now());

  for (;;) {
    const alvo = await page
      .waitForSelector(CONTROLE_HABILITADO, { timeout: restante() })
      .catch(() => null);
    if (alvo == null) {
      return await semControleHabilitado(page, timeoutMs, anexoDesligado);
    }
    const id = await alvo.getAttribute('id').catch(() => null);

    if (id === BOTAO.slice(1)) {
      // O handler seta o accept e clica o input escondido: o filechooser tem
      // de estar armado ANTES do clique.
      const chooserPromise = page.waitForEvent('filechooser', { timeout: restante() });
      try {
        await alvo.click({ timeout: restante() });
      } catch (e) {
        chooserPromise.catch(() => null);
        if (sumiu(e) && Date.now() < ate) {
          continue;
        }
        throw e;
      }
      return { chooser: await chooserPromise, via: 'botão único' };
    }

    try {
      await alvo.click({ timeout: restante() });
    } catch (e) {
      if (sumiu(e) && Date.now() < ate) {
        continue;
      }
      throw e;
    }
    // O popup do Ariakit abre depois do clique. Menu que não abre lança: o
    // botão existe e não responde, e isso é defeito, não feature ausente.
    await page.waitForSelector(ITEM_DO_MENU, { timeout: restante() });
    const itemTexto = page.locator(ITEM_DO_MENU, { hasText: ROTULO_TEXTO }).first();
    const itemLocal = page.locator(ITEM_DO_MENU, { hasText: ROTULO_LOCAL }).first();
    let item;
    let via;
    if ((await itemTexto.count()) > 0) {
      item = itemTexto;
      via = 'menu: carregar como texto';
    } else if ((await itemLocal.count()) > 0) {
      item = itemLocal;
      via = 'menu: do computador local';
    } else {
      return {
        pulada:
          'o menu de anexos não oferece "Carregar como texto" nem "Do Computador Local" ' +
          '(capacidade context/OCR desligada neste alvo).',
      };
    }
    const chooserPromise = page.waitForEvent('filechooser', { timeout: restante() });
    await item.click({ timeout: restante() });
    return { chooser: await chooserPromise, via };
  }
}

/** Nenhum controle habilitado no prazo: pula, ou lança se nem o composer montou
 *  ou se o controle está lá e travado sem `anexoDesligado`. */
async function semControleHabilitado(page, timeoutMs, anexoDesligado) {
  const prazo = `${timeoutMs / 1000}s`;
  const composer = await page
    .locator('#prompt-textarea')
    .isVisible()
    .catch(() => false);
  if (!composer) {
    throw new Error(
      `o composer não montou em ${prazo} (#prompt-textarea ausente) — sem ele não dá para dizer se o anexo existe`,
    );
  }
  if ((await page.locator(QUALQUER_CONTROLE).count()) > 0) {
    if (!anexoDesligado) {
      throw new Error(
        `o controle de anexo ficou desabilitado por ${prazo} — upload travado. ` +
          'Se o alvo tem upload desligado de propósito, declare SMOKE_ANEXO_DESLIGADO=1',
      );
    }
    return {
      pulada: `o controle de anexo ficou desabilitado por ${prazo}, declarado por SMOKE_ANEXO_DESLIGADO=1.`,
    };
  }
  return {
    pulada:
      `o composer montou sem #attach-file-menu-button e sem #attach-file-button em ${prazo} ` +
      '(anexo desligado neste alvo, ou o composer mudou de novo).',
  };
}

/** O corpo do POST /api/files: JSON, ou SSE (`FILE_UPLOAD_SSE_ENABLED`) com o
 *  registro no `event:data` e a recusa no `event:error` (packages/api/src/files/sse.ts). */
function lerCorpoDoUpload(corpo, tipo) {
  if (!/text\/event-stream/i.test(tipo || '')) {
    return { dados: JSON.parse(corpo) };
  }
  for (const bloco of corpo.split(/\n\n+/)) {
    const evento = /^event:(.*)$/m.exec(bloco)?.[1]?.trim();
    const linha = /^data:(.*)$/m.exec(bloco)?.[1];
    if (linha == null) {
      continue;
    }
    if (evento === 'data') {
      return { dados: JSON.parse(linha) };
    }
    if (evento === 'error') {
      return { erro: JSON.parse(linha) };
    }
  }
  throw new Error('stream sem event:data nem event:error');
}

/**
 * Veredito sobre o registro devolvido pelo upload: o arquivo foi entregue como
 * TEXTO? `llmDeliveryPath` é a decisão do servidor (`resolveUploadLLMDeliveryPath`,
 * gravada pelo `processAgentFileUpload`): 'text' é o caminho de extração, nos
 * dois modos; 'provider' manda o arquivo nativo ao modelo, e aí o eco do
 * marcador não provaria extração nenhuma. Registro sem o campo (servidor
 * anterior a ele) vale pelo `text` preenchido.
 */
function vereditoDoUpload(registro) {
  if (registro == null || typeof registro !== 'object') {
    return { falha: 'a resposta do upload não trouxe o registro do arquivo' };
  }
  const caminho = registro.llmDeliveryPath;
  if (caminho === 'text') {
    return { ok: true };
  }
  if (caminho != null) {
    return {
      falha: `o servidor entregou o anexo por '${caminho}', não como texto — o eco do marcador não provaria a extração`,
    };
  }
  if (typeof registro.text === 'string' && registro.text.length > 0) {
    return { ok: true };
  }
  return {
    falha: 'o registro do upload não tem llmDeliveryPath nem text — o arquivo não virou texto',
  };
}

/**
 * Arma a espera do POST /api/files ANTES do `setFiles` e devolve a Promise do
 * veredito. Nunca rejeita: timeout, status de erro e corpo ilegível viram
 * `{ falha }`, para a passagem registrar o motivo em vez de quebrar.
 */
function conferirUploadComoTexto(page, { timeoutMs }) {
  return page
    .waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/files',
      { timeout: timeoutMs },
    )
    .then(async (r) => {
      if (!r.ok()) {
        return { falha: `POST /api/files respondeu ${r.status()}` };
      }
      const { dados, erro } = lerCorpoDoUpload(await r.text(), r.headers()['content-type']);
      if (erro) {
        return {
          falha: `o upload foi recusado: ${erro.message ?? JSON.stringify(erro).slice(0, 200)}`,
        };
      }
      return vereditoDoUpload(dados);
    })
    .catch((e) => ({ falha: `upload não conferido — ${e.message.split('\n')[0]}` }));
}

module.exports = {
  carregaChromium,
  achaExecutavel,
  abrirSeletorDeAnexo,
  conferirUploadComoTexto,
};
