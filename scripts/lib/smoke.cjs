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
    // runner de CI: playwright-core instalado fora da árvore, achado via
    // NODE_PATH (labschat-browser-smoke.yml)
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
 * Pula (`{ pulada }`, ausência de feature, não defeito) só no menu legado sem
 * "Carregar como texto": ali "Anexar Arquivos" mandaria o arquivo nativo ao
 * provider, e o eco do marcador deixaria de provar que o texto foi extraído.
 *
 * Sem controle habilitado no prazo:
 *   - composer ausente: lança;
 *   - controle presente e desabilitado o prazo inteiro: lança SEMPRE. O único
 *     caminho até aí é a política de arquivos que nunca resolveu
 *     (`isPolicyResolved` falso no ramo de agentes do `AttachFileChat`);
 *   - composer montado e NENHUM controle: o `AttachFileChat` devolve null
 *     quando `fileConfig.disabled` ou `disableInputs` (os dois entram em
 *     `isUploadDisabled`). Todo tenant da frota tem upload, então lança, a não
 *     ser que quem chama declare `anexoDesligado` (no smoke,
 *     `SMOKE_ANEXO_DESLIGADO=1`): aí pula.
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
      try {
        return { chooser: await armarSeletorEClicar(page, alvo, restante), via: 'botão único' };
      } catch (e) {
        if (sumiu(e) && Date.now() < ate) {
          continue;
        }
        throw e;
      }
    }

    try {
      await alvo.click({ timeout: restante() });
    } catch (e) {
      if (sumiu(e) && Date.now() < ate) {
        continue;
      }
      throw e;
    }
    // O popup do Ariakit abre depois do clique. Espera os itens OU a saída do
    // menu: se o composer o trocou pelo botão único logo depois do clique,
    // decide de novo em vez de gastar o prazo esperando itens que não vêm.
    // Menu que fica e não abre lança: isso é defeito, não feature ausente.
    await page.waitForFunction(
      ({ item, menu }) =>
        document.querySelector(item) != null || document.querySelector(menu) == null,
      { item: ITEM_DO_MENU, menu: MENU },
      { timeout: restante() },
    );
    if ((await page.locator(ITEM_DO_MENU).count()) === 0) {
      continue;
    }
    const itemTexto = page.locator(ITEM_DO_MENU, { hasText: ROTULO_TEXTO }).first();
    const itemLocal = page.locator(ITEM_DO_MENU, { hasText: ROTULO_LOCAL }).first();
    if ((await itemTexto.count()) > 0) {
      return {
        chooser: await armarSeletorEClicar(page, itemTexto, restante),
        via: 'menu: carregar como texto',
      };
    }
    if ((await itemLocal.count()) > 0) {
      return {
        chooser: await armarSeletorEClicar(page, itemLocal, restante),
        via: 'menu: do computador local',
      };
    }
    return {
      pulada:
        'o menu de anexos não oferece "Carregar como texto" nem "Do Computador Local" ' +
        '(capacidade context/OCR desligada neste alvo).',
    };
  }
}

/**
 * O handler do item (ou do botão) seta o accept e clica o input escondido: o
 * filechooser tem de estar armado ANTES do clique. Se o clique lançar, a
 * espera armada não pode virar rejeição sem dono.
 */
async function armarSeletorEClicar(page, alvo, restante) {
  const chooserPromise = page.waitForEvent('filechooser', { timeout: restante() });
  chooserPromise.catch(() => null);
  await alvo.click({ timeout: restante() });
  return await chooserPromise;
}

const PILL_MODELO = '[data-testid="model-selector-button"]';

/**
 * Por que o composer não está na tela. O textarea só existe com a conversa
 * num endpoint (ChatForm): pill de modelo presente SEM textarea é o chat
 * montado sem modelo — 'Select a model' do #625 —, não uma SPA que não montou.
 */
async function motivoSemComposer(page, prazo) {
  const pill = await page
    .locator(PILL_MODELO)
    .isVisible()
    .catch(() => false);
  if (pill) {
    return (
      `o composer não montou em ${prazo}: a conversa ficou sem modelo (pill de modelo sem ` +
      'seleção e sem #prompt-textarea) — o chat foi criado sem endpoint (#625)'
    );
  }
  return `o composer não montou em ${prazo} (#prompt-textarea ausente)`;
}

/**
 * Espera o composer com o modelo escolhido; o prazo vencido lança com o motivo
 * de `motivoSemComposer`. Só o prazo: página fechada, navegação ou contexto
 * destruído propagam com a causa real, que não é "o composer não montou".
 */
async function esperarComposer(page, timeoutMs, onde) {
  try {
    await page.waitForSelector('#prompt-textarea', { state: 'visible', timeout: timeoutMs });
  } catch (e) {
    if (e?.name !== 'TimeoutError') {
      throw e;
    }
    throw new Error(`${onde}: ${await motivoSemComposer(page, `${timeoutMs / 1000}s`)}`);
  }
}

/** O rótulo do pill sem modelo, nas duas línguas do fork (`com_ui_select_model`). */
const PILL_SEM_MODELO = /^(Select a model|Selecionar um modelo)$/;

/** Primeira versão com o conserto do #625 no cliente (#363): o novo chat da corrida monta a
 *  caixa de texto com modelo. Abaixo dela, caixa de texto ausente ou pill preso é defeito
 *  conhecido. */
const VERSAO_COM_CONSERTO_625 = '0.7.28';

/** Primeira versão em que o modelo chega no mesmo render da caixa de texto (#377). Até a
 *  0.7.28, a caixa de texto aparecia com o pill em 'Select a model' por 150-400 ms. */
const VERSAO_COM_CONSERTO_625_PILL = '0.7.29';

/** O código do erro da janela transitória: o pill sem modelo com a caixa de texto na tela, e o
 *  modelo chega depois — visto pelo observador ou pela leitura do pill. */
const PILL_TRANSITORIO_625 = 'PILL_TRANSITORIO_625';

/**
 * Os códigos da inconclusiva da corrida (`{ inconclusiva, codigo }`). Nenhum é defeito do #625:
 * dizem por que a corrida não foi medida. Os endpoints antes do clique são os únicos ambientais
 * (a ordem é certa e a corrida não foi exercitada); durante o clique, a ordem entre o evento do
 * clique e a resposta não é decidível do lado do Node.
 */
const INCONCLUSIVA_625 = Object.freeze({
  ENDPOINTS_ANTES_DO_CLIQUE: 'ENDPOINTS_ANTES_DO_CLIQUE',
  ENDPOINTS_DURANTE_O_CLIQUE: 'ENDPOINTS_DURANTE_O_CLIQUE',
  LEITURA_DO_PILL: 'LEITURA_DO_PILL',
  OBSERVADOR: 'OBSERVADOR',
});

/** O erro que `conferirPillDoNovoChat` lança quando a espera do pill rejeita por outra coisa que
 *  não o prazo (página fechada, contexto destruído): não diz nada sobre o pill. */
const PILL_ILEGIVEL_625 = 'PILL_ILEGIVEL_625';

/** Quanto a leitura do pill espera o modelo antes de chamá-lo de preso. A janela da 0.7.28 dura
 *  150-400 ms; bem acima dela, o que segue sem modelo é o pill preso do #363, não a janela. */
const PILL_PRESO_MS = 3000;

/**
 * O piso de versão abaixo do qual o defeito lançado por `conferirNovoChatNaCorrida` só avisa.
 * A janela transitória do pill tem piso próprio (0.7.29); qualquer outro erro — caixa de texto
 * que não monta, pill preso, endpoints sem resposta — segue reprovando a partir da 0.7.28.
 */
function pisoDoDefeito625(erro) {
  return erro?.code === PILL_TRANSITORIO_625
    ? VERSAO_COM_CONSERTO_625_PILL
    : VERSAO_COM_CONSERTO_625;
}

/** 'v0.7.28', '0.7.28' ou '0.7.28-rc.1' → [0, 7, 28]; qualquer outra coisa → null. */
function partesDaVersao(versao) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(versao ?? '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/**
 * A corrida do #625 reprova o alvo, ou só avisa? Falha dura só quando a versão
 * do alvo é conhecida e já tem o conserto. Abaixo dela é defeito conhecido, e
 * a frota fica dias em versões anteriores: o gate de deploy dessas caixas não
 * pode ficar vermelho por ele. Versão desconhecida também só avisa — o app não
 * expõe a própria versão, quem a sabe é quem dispara o smoke (SMOKE_VERSAO_ALVO).
 */
function corridaReprova(versaoAlvo, minima = VERSAO_COM_CONSERTO_625) {
  const alvo = partesDaVersao(versaoAlvo);
  const piso = partesDaVersao(minima);
  if (!alvo || !piso) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (alvo[i] !== piso[i]) {
      return alvo[i] > piso[i];
    }
  }
  return true;
}

const ehEndpoints = (url) => caminhoDe(String(url)) === '/api/endpoints';

/**
 * Atrasa cada GET /api/endpoints da página em `atrasoMs` — a janela do servidor
 * frio do #625, aberta de propósito. Instale ANTES do login. Devolve o estado
 * da corrida: `respondeu` vira true e `chegou` resolve na primeira resposta.
 * `fallback`, não `continue`: deixa a requisição seguir para a próxima rota (a
 * prova serve a SPA falsa por uma) ou para a rede.
 */
async function atrasarEndpoints(page, atrasoMs) {
  const estado = { respondeu: false };
  estado.chegou = new Promise((resolve) => {
    page.on('response', (r) => {
      if (!estado.respondeu && ehEndpoints(r.url())) {
        estado.respondeu = true;
        resolve();
      }
    });
  });
  await page.route(
    (url) => ehEndpoints(url),
    async (route) => {
      await new Promise((r) => setTimeout(r, atrasoMs));
      await route.fallback().catch(() => {});
    },
  );
  return estado;
}

/** O nome, em `window`, da sentinela do observador do pill. */
const VIGIA = '__smokeVigia';

/**
 * Instala em `window.__smokeVigia` o observador do pill do novo chat. Ler o pill uma vez, logo
 * depois de o composer aparecer, só pegava a janela de 150-400 ms com 'Select a model' quando a
 * leitura caía dentro dela: o gate da 0.7.28 reprovou 2 de 4 vezes, sempre com o modelo já na
 * tela no screenshot. O observador vê toda mutação do DOM.
 *
 * Só conta o que vem depois do clique em novo chat (`armado`, no clique em fase de captura) e o
 * composer do novo chat: uma caixa de texto VISÍVEL que não existia no clique, com um pill
 * visível sem modelo. Composer antigo ou oculto não contamina o veredito. A sentinela é a prova
 * de que o observador seguiu vivo até a leitura final: recarga ou navegação a apagam.
 */
async function vigiarPillSemModelo(page) {
  await page.evaluate(
    ({ nome, seletorPill, semModelo }) => {
      const padrao = new RegExp(semModelo);
      const vigia = { armado: false, viuComposer: false, semModelo: null, antigos: new Set() };
      window[nome] = vigia;
      const visivel = (el) =>
        el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const confere = () => {
        if (!vigia.armado || vigia.semModelo) {
          return;
        }
        const novos = [...document.querySelectorAll('#prompt-textarea')].filter(
          (el) => !vigia.antigos.has(el) && visivel(el),
        );
        if (novos.length === 0) {
          return;
        }
        vigia.viuComposer = true;
        for (const pill of document.querySelectorAll(seletorPill)) {
          const rotulo = (pill.textContent ?? '').trim();
          if (visivel(pill) && padrao.test(rotulo)) {
            vigia.semModelo = rotulo;
            return;
          }
        }
      };
      document.addEventListener(
        'click',
        (ev) => {
          if (vigia.armado || !ev.target?.closest?.('[data-testid="new-chat-button"]')) {
            return;
          }
          vigia.antigos = new Set(document.querySelectorAll('#prompt-textarea'));
          vigia.armado = true;
        },
        true,
      );
      vigia.confere = confere;
      new MutationObserver(confere).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden'],
      });
    },
    { nome: VIGIA, seletorPill: PILL_MODELO, semModelo: PILL_SEM_MODELO.source },
  );
}

/**
 * O veredito do observador: `{ semModelo }` com o rótulo visto, `{ ok: true }` sem defeito, ou
 * `{ inconclusiva }` quando não dá para saber — a leitura rejeitou (página fechada, contexto
 * destruído), a sentinela sumiu (recarga, navegação), nunca viu o clique ou nunca viu a caixa
 * de texto do novo chat visível. Nunca "sem defeito" por falta do que observar. A leitura confere
 * o DOM uma última vez antes, para não depender de a última mutação ter disparado o observador.
 */
async function lerVigia(page) {
  let lido;
  try {
    lido = await page.evaluate((nome) => {
      const v = window[nome];
      v?.confere?.();
      return v ? { armado: v.armado, viuComposer: v.viuComposer, semModelo: v.semModelo } : null;
    }, VIGIA);
  } catch (e) {
    return {
      inconclusiva: `a leitura final do observador do pill falhou (${String(e?.message ?? e).split('\n')[0]})`,
      codigo: INCONCLUSIVA_625.OBSERVADOR,
    };
  }
  if (!lido) {
    return {
      inconclusiva: 'o observador do pill sumiu antes da leitura final (recarga ou navegação)',
      codigo: INCONCLUSIVA_625.OBSERVADOR,
    };
  }
  if (!lido.armado) {
    return {
      inconclusiva: 'o observador do pill não viu o clique em novo chat',
      codigo: INCONCLUSIVA_625.OBSERVADOR,
    };
  }
  if (lido.semModelo) {
    return { semModelo: lido.semModelo };
  }
  if (!lido.viuComposer) {
    return {
      inconclusiva: 'o observador do pill não viu a caixa de texto do novo chat visível',
      codigo: INCONCLUSIVA_625.OBSERVADOR,
    };
  }
  return { ok: true };
}

/** A janela transitória do #625: a caixa de texto na tela com o pill em `rotulo`, e o modelo
 *  chegou depois. Piso próprio (`pisoDoDefeito625`). */
function erroPillTransitorio(onde, rotulo) {
  const erro = new Error(
    `${onde}: a caixa de texto montou com o pill em '${rotulo}' antes do modelo chegar (#625)`,
  );
  erro.code = PILL_TRANSITORIO_625;
  return erro;
}

/**
 * A leitura do pill logo depois de a caixa de texto aparecer. Sem modelo, espera até `presoMs`
 * por um pill visível com modelo antes de decidir: chegou → é a janela transitória (lança com
 * `PILL_TRANSITORIO_625`); não chegou → o pill está preso (lança sem código, piso 0.7.28). Uma
 * leitura só confundia as duas quando caía dentro da janela de 150-400 ms. A espera que rejeita
 * por outra coisa que não o prazo (página fechada) lança com `PILL_ILEGIVEL_625`: não é defeito.
 */
async function conferirPillDoNovoChat(page, onde, presoMs = PILL_PRESO_MS) {
  const pill = page.locator(PILL_MODELO);
  if (!(await pill.isVisible().catch(() => false))) {
    return;
  }
  const rotulo = ((await pill.textContent().catch(() => '')) ?? '').trim();
  if (!PILL_SEM_MODELO.test(rotulo)) {
    return;
  }
  const chegou = await page
    .waitForFunction(
      ({ seletor, semModelo }) => {
        const padrao = new RegExp(semModelo);
        const visiveis = [...document.querySelectorAll(seletor)].filter(
          (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden',
        );
        return (
          visiveis.length > 0 && visiveis.every((el) => !padrao.test((el.textContent ?? '').trim()))
        );
      },
      { seletor: PILL_MODELO, semModelo: PILL_SEM_MODELO.source },
      { timeout: presoMs },
    )
    .then(
      () => true,
      (e) => {
        if (e?.name === 'TimeoutError') {
          return false;
        }
        const ilegivel = new Error(
          `a leitura do pill falhou (${String(e?.message ?? e).split('\n')[0]})`,
        );
        ilegivel.code = PILL_ILEGIVEL_625;
        throw ilegivel;
      },
    );
  if (chegou) {
    throw erroPillTransitorio(onde, rotulo);
  }
  throw new Error(
    `${onde}: a caixa de texto montou, mas o pill segue em '${rotulo}' após ${presoMs / 1000}s (#625)`,
  );
}

/**
 * O "novo chat" clicado antes de /api/endpoints responder (#625) tem de virar
 * uma conversa com modelo e caixa de texto quando os endpoints chegam. Lança
 * com o motivo quando não vira — a janela transitória do pill com
 * `code: PILL_TRANSITORIO_625`, que tem piso próprio (`pisoDoDefeito625`);
 * `{ inconclusiva, codigo }` quando não dá para saber (`INCONCLUSIVA_625`).
 * `ambiental: true` marca só a dos endpoints que responderam antes de o clique
 * ser disparado: a corrida certamente não foi exercitada.
 *
 * A resposta que chega enquanto o `page.click` não volta pode ter vindo antes ou
 * depois do evento do clique na página: a ordem é indecidível, e isso é
 * inconclusiva, não ambiental. Mas a conferência roda de todo jeito, e um
 * defeito visto — caixa de texto ausente, pill preso, janela vista pela leitura
 * ou pelo observador — tem precedência sobre qualquer inconclusiva.
 */
async function conferirNovoChatNaCorrida(page, estado, { timeoutMs }) {
  const semAtraso = `; o atraso de /api/endpoints não cobriu o login`;
  await vigiarPillSemModelo(page);
  // Sem await entre a leitura e o disparo: a resposta não tem como cair entre os dois.
  if (estado.respondeu) {
    return {
      inconclusiva: `/api/endpoints respondeu antes do clique em novo chat${semAtraso}`,
      codigo: INCONCLUSIVA_625.ENDPOINTS_ANTES_DO_CLIQUE,
      ambiental: true,
    };
  }
  await page.click('[data-testid="new-chat-button"]', { timeout: timeoutMs });
  const duranteOClique = estado.respondeu;
  let prazo;
  const venceu = new Promise((resolve) => {
    prazo = setTimeout(() => resolve('venceu'), timeoutMs);
  });
  const chegou = await Promise.race([estado.chegou, venceu]);
  clearTimeout(prazo);
  if (chegou === 'venceu') {
    throw new Error(`/api/endpoints não respondeu em ${timeoutMs / 1000}s além do atraso`);
  }
  const onde = 'o novo chat clicado antes de /api/endpoints responder';
  await esperarComposer(page, timeoutMs, onde);
  let ilegivel;
  try {
    await conferirPillDoNovoChat(page, onde);
  } catch (e) {
    if (e?.code !== PILL_ILEGIVEL_625) {
      throw e;
    }
    ilegivel = e;
  }
  const vigia = await lerVigia(page);
  if (vigia.semModelo) {
    throw erroPillTransitorio(onde, vigia.semModelo);
  }
  if (ilegivel) {
    return { inconclusiva: ilegivel.message, codigo: INCONCLUSIVA_625.LEITURA_DO_PILL };
  }
  if (duranteOClique) {
    return {
      inconclusiva:
        `/api/endpoints respondeu durante o clique em novo chat, sem ordem decidível entre ` +
        `os dois${semAtraso}`,
      codigo: INCONCLUSIVA_625.ENDPOINTS_DURANTE_O_CLIQUE,
    };
  }
  if (vigia.inconclusiva) {
    return vigia;
  }
  return { ok: true };
}

/** Nenhum controle habilitado no prazo: lança, salvo o upload desligado declarado
 *  (que só vale para a ausência de controle). */
async function semControleHabilitado(page, timeoutMs, anexoDesligado) {
  const prazo = `${timeoutMs / 1000}s`;
  const composer = await page
    .locator('#prompt-textarea')
    .isVisible()
    .catch(() => false);
  if (!composer) {
    throw new Error(
      `${await motivoSemComposer(page, prazo)} — sem ele não dá para dizer se o anexo existe`,
    );
  }
  if ((await page.locator(QUALQUER_CONTROLE).count()) > 0) {
    throw new Error(
      `o controle de anexo ficou desabilitado por ${prazo} — a política de arquivos não resolveu ` +
        '(isPolicyResolved falso)',
    );
  }
  if (anexoDesligado) {
    return {
      pulada: `o composer montou sem controle de anexo, declarado por SMOKE_ANEXO_DESLIGADO=1.`,
    };
  }
  throw new Error(
    `o composer montou sem #attach-file-menu-button e sem #attach-file-button em ${prazo} — ` +
      'upload sumiu (fileConfig.disabled ou disableInputs). Se o alvo tem upload desligado de ' +
      'propósito, declare SMOKE_ANEXO_DESLIGADO=1',
  );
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
 * dois modos; 'provider' manda o arquivo nativo ao modelo. Registro sem o
 * campo (servidor anterior a ele) vale pelo `text` preenchido.
 *
 * O caminho de texto grava o texto extraído no registro, e ele é OBRIGATÓRIO:
 * vazio ou ausente é extração vazia, o modelo receberia o anexo sem conteúdo.
 * Ele tem de conter o `marcador`, a prova de que a extração leu o documento.
 *
 * Devolve o `fileId`, que a conferência das mensagens procura no turno salvo,
 * e o `texto`, para quem quiser conferir mais.
 */
function vereditoDoUpload(registro, marcador) {
  if (registro == null || typeof registro !== 'object') {
    return { falha: 'a resposta do upload não trouxe o registro do arquivo' };
  }
  const caminho = registro.llmDeliveryPath;
  if (caminho != null && caminho !== 'text') {
    return {
      falha: `o servidor entregou o anexo por '${caminho}', não como texto — o modelo não receberia o texto extraído`,
    };
  }
  const texto = typeof registro.text === 'string' ? registro.text : '';
  if (texto.trim() === '') {
    return {
      falha:
        caminho === 'text'
          ? 'extração vazia — o upload foi por texto, mas o registro não traz texto extraído'
          : 'o registro do upload não tem llmDeliveryPath nem text — o arquivo não virou texto',
    };
  }
  if (marcador && !texto.includes(marcador)) {
    return { falha: `o texto extraído do anexo não contém o marcador ${marcador}` };
  }
  if (typeof registro.file_id !== 'string' || registro.file_id === '') {
    return {
      falha: 'o registro do upload não trouxe file_id — não dá para achar o anexo no turno',
    };
  }
  return { ok: true, fileId: registro.file_id, texto };
}

/**
 * Arma a espera do POST /api/files ANTES do `setFiles` e devolve a Promise do
 * veredito. Nunca rejeita: timeout, status de erro e corpo ilegível viram
 * `{ falha }`, para a passagem registrar o motivo em vez de quebrar.
 */
function conferirUploadComoTexto(page, { timeoutMs, marcador }) {
  // ASCII porque o playwright (1.62, medido contra servidor real) entrega o
  // corpo de `text/event-stream` sem charset — o cabeçalho do upload SSE —
  // já decodificado como windows-1252 e recodificado: "—" chega como "â€”".
  // Os bytes ASCII atravessam intactos, então um marcador ASCII é verificável
  // nos dois transportes; um acentuado daria falso vermelho só no SSE.
  if (marcador != null && !/^[\x20-\x7e]+$/.test(marcador)) {
    throw new TypeError(`marcador tem de ser ASCII imprimível: ${JSON.stringify(marcador)}`);
  }
  return page
    .waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/files',
      { timeout: timeoutMs },
    )
    .then(async (r) => {
      if (!r.ok()) {
        return { falha: `POST /api/files respondeu ${r.status()}` };
      }
      const corpo = new TextDecoder('utf-8').decode(await r.body());
      const { dados, erro } = lerCorpoDoUpload(corpo, r.headers()['content-type']);
      if (erro) {
        return {
          falha: `o upload foi recusado: ${erro.message ?? JSON.stringify(erro).slice(0, 200)}`,
        };
      }
      return vereditoDoUpload(dados, marcador);
    })
    .catch((e) => ({ falha: `upload não conferido — ${e.message.split('\n')[0]}` }));
}

/**
 * Classifica uma leitura de `GET /api/messages/:conversationId` feita pela
 * página (`{ status, corpo }`, ou `{ erro }` quando o fetch não completou).
 * 401/403 é o sensor sem autenticação: falha na hora, esperar não resolve.
 * Rede, 404 (a conversa ainda não foi gravada) e 5xx são transitórios e voltam
 * ao laço; qualquer outro status é recusa e falha.
 */
function vereditoDaLeitura(leitura, fileId) {
  const lida = mensagensDaLeitura(leitura);
  return lida.mensagens ? vereditoDasMensagens(lida.mensagens, fileId) : lida;
}

/** A metade de `vereditoDaLeitura` que não sabe qual turno procurar: devolve
 *  `{ mensagens }`, ou o `{ pendente }`/`{ falha }` do status. Os sentinelas
 *  (scripts/lib/sentinelas.cjs) procuram o turno de outro jeito. */
function mensagensDaLeitura(leitura) {
  if (leitura.erro != null) {
    return { pendente: `GET /api/messages não completou — ${leitura.erro}` };
  }
  const { status } = leitura;
  if (status === 401 || status === 403) {
    return { falha: `GET /api/messages respondeu ${status} — sensor sem autenticação` };
  }
  if (status === 404 || status >= 500) {
    return { pendente: `GET /api/messages respondeu ${status}` };
  }
  if (status !== 200) {
    return { falha: `GET /api/messages respondeu ${status}` };
  }
  let mensagens;
  try {
    mensagens = JSON.parse(leitura.corpo);
  } catch (e) {
    return { falha: `GET /api/messages devolveu corpo ilegível — ${e.message}` };
  }
  if (!Array.isArray(mensagens)) {
    return { falha: 'GET /api/messages não devolveu uma lista de mensagens' };
  }
  return { mensagens };
}

/** Texto de uma mensagem salva: `text` e as partes `text` do `content` (o
 *  formato de agentes guarda a resposta só em `content`). */
function textoDaMensagem(m) {
  const partes = typeof m.text === 'string' ? [m.text] : [];
  for (const p of Array.isArray(m.content) ? m.content : []) {
    if (p?.type === 'text') {
      partes.push(typeof p.text === 'string' ? p.text : (p.text?.value ?? ''));
    }
  }
  return partes.join('\n').trim();
}

/**
 * Veredito do turno salvo, sobre o corpo de `GET /api/messages/:conversationId`
 * (a lista nua, projetada por CLIENT_MESSAGE_SELECT). É o critério da passagem
 * 4, verificável no servidor, sem depender de o modelo obedecer ao documento:
 *
 *   - a mensagem do usuário salva carrega o anexo (`files[].file_id`);
 *   - a resposta do assistente a ELA (`parentMessageId`) existe, terminou
 *     (`unfinished` não é true), não é erro (`error` ou parte `error`) e não
 *     é vazia.
 *
 * `{ pendente }` enquanto o turno não terminou de ser salvo: quem chama repete
 * até o prazo.
 */
function vereditoDasMensagens(mensagens, fileId) {
  if (!Array.isArray(mensagens)) {
    return { falha: 'GET /api/messages não devolveu uma lista de mensagens' };
  }
  const usuario = mensagens.find(
    (m) =>
      m?.isCreatedByUser === true &&
      Array.isArray(m.files) &&
      m.files.some((f) => f?.file_id === fileId),
  );
  if (usuario == null) {
    return { pendente: `nenhuma mensagem do usuário salva com o anexo ${fileId}` };
  }
  return vereditoDaResposta(mensagens, usuario);
}

/**
 * A resposta do assistente à mensagem `usuario` (`parentMessageId`): existe,
 * terminou, não é erro e não é vazia. Na falha por erro, `erro` traz o detalhe
 * cru, para quem precisa classificá-lo (provedor ou produto); `resposta` vai
 * junto no sucesso, para quem confere mais que o texto.
 */
function vereditoDaResposta(mensagens, usuario) {
  const resposta = mensagens.find(
    (m) => m?.isCreatedByUser === false && m.parentMessageId === usuario.messageId,
  );
  if (resposta == null) {
    return { pendente: 'a resposta do assistente ainda não foi salva' };
  }
  const texto = textoDaMensagem(resposta);
  const parteDeErro = Array.isArray(resposta.content)
    ? resposta.content.find((p) => p?.type === 'error')
    : undefined;
  if (resposta.error === true || parteDeErro != null) {
    // A parte `error` é o erro ESTRUTURADO (o `type` dela diz de onde veio);
    // o texto pode ser só o que o modelo gerou antes de cair — um stream que
    // parou depois de alguns tokens tem os dois, e o rótulo sai do erro.
    const doErro = String(parteDeErro?.error ?? parteDeErro?.text ?? '');
    const detalhe = doErro || texto;
    return {
      falha: `a resposta do assistente foi salva como erro: ${detalhe.slice(0, 200)}`,
      erro: detalhe,
    };
  }
  if (resposta.unfinished === true) {
    return { pendente: 'a resposta do assistente ainda está sendo gerada' };
  }
  if (texto === '') {
    return { falha: 'a resposta do assistente foi salva vazia' };
  }
  return { ok: true, texto, resposta };
}

/**
 * Por que `url` NÃO está na forma canônica de alvo — `https://` + host em
 * minúsculas, sem porta, caminho, barra final, consulta ou fragmento —, ou
 * `null` se está. É a chave do grupo de concurrency do workflow, que o Actions
 * não normaliza: duas grafias do mesmo tenant cairiam em grupos diferentes e
 * rodariam juntas na mesma conta de smoke.
 */
function motivoUrlNaoCanonica(url) {
  if (!/^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(url)) {
    return (
      `"${url}" não está na forma canônica (https://<host em minúsculas>, sem porta, ` +
      'caminho, barra final, consulta ou fragmento)'
    );
  }
  return null;
}

/** Só o pathname, para comparar rota sem casar sub-rota por acidente. */
function caminhoDe(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/**
 * A assinatura de turno que virou erro de request NA TELA: a do incidente
 * 2026-10-02 (Maritaca, "message content cannot be empty") e a bolha genérica
 * do app. A passagem 4 e os sentinelas a vigiam enquanto esperam o servidor.
 */
const ASSINATURA_ERRO_REQUEST =
  /(an error occurred while processing the request[^\n]{0,120}|message content cannot be empty)/i;

/**
 * Guarda o Bearer do PRÓPRIO tráfego da página. A sessão do fork guarda o JWT
 * nos headers padrão do axios, não em localStorage — medido na primeira rodada
 * da passagem 4: DELETE com localStorage['token'] respondeu 401. Qualquer
 * /api/ depois do login o carrega.
 *
 * O MAIS RECENTE, não o primeiro: o JWT vale 15min e os sentinelas podem durar
 * mais que isso. Cada navegação deles remonta a SPA, que renova o token pelo
 * cookie de refresh — e o próximo /api/ já sai com o novo.
 */
function capturarAuth(page) {
  let headerAuth = null;
  page.on('request', (req) => {
    // Os pedidos do próprio script (criarApi) levam o Bearer que ESTE getter
    // devolveu: regravá-los traria de volta um token velho depois de a SPA
    // ter renovado o seu. Só o tráfego da SPA conta.
    if (caminhoDe(req.url()).startsWith('/api/') && !req.headers()[CABECALHO_PROPRIO]) {
      const h = req.headers()['authorization'];
      if (typeof h === 'string' && h.startsWith('Bearer ')) {
        headerAuth = h;
      }
    }
  });
  return () => headerAuth;
}

/** Marca os pedidos de `criarApi`, para `capturarAuth` não os confundir com a SPA. */
const CABECALHO_PROPRIO = 'x-smoke-proprio';

/**
 * `api(metodo, caminho, opcoes)` que roda o `fetch` DENTRO da página: leva o
 * User-Agent do navegador (chamada sem ele é ban imediato na frota), o cookie
 * de refresh e o Bearer que a própria SPA usa. Nunca rejeita: falha de rede,
 * prazo estourado e página que navegou ou fechou no meio voltam como
 * `{ erro }`; o resto, `{ status, tipo, corpo }`.
 *
 * `multipart` monta o FormData na ordem do cliente (useFileHandling): os campos
 * de endpoint, o arquivo, e só então os demais.
 */
function criarApi(page, obterAuth) {
  return (metodo, caminho, { json, multipart, timeoutMs = 30000 } = {}) =>
    page
      .evaluate(
        async ({ metodo, caminho, json, multipart, auth, ms, marca }) => {
          const aborto = new AbortController();
          const relogio = setTimeout(() => aborto.abort(), ms);
          try {
            const headers = { [marca]: '1', ...(auth ? { Authorization: auth } : {}) };
            let body;
            if (multipart) {
              body = new FormData();
              const anexa = (campos) => {
                for (const [k, v] of Object.entries(campos)) {
                  if (v != null && v !== '') {
                    body.append(k, v);
                  }
                }
              };
              anexa(multipart.antes);
              body.append(
                'file',
                new Blob([multipart.arquivo.conteudo], { type: multipart.arquivo.tipo }),
                multipart.arquivo.nome,
              );
              anexa(multipart.depois);
            } else if (json !== undefined) {
              headers['Content-Type'] = 'application/json';
              body = JSON.stringify(json);
            }
            const resp = await fetch(caminho, {
              method: metodo,
              headers,
              body,
              credentials: 'include',
              signal: aborto.signal,
            });
            return {
              status: resp.status,
              tipo: resp.headers.get('content-type') || '',
              corpo: await resp.text(),
            };
          } catch (e) {
            return { erro: e.name === 'AbortError' ? `sem resposta em ${ms}ms` : String(e) };
          } finally {
            clearTimeout(relogio);
          }
        },
        {
          metodo,
          caminho,
          json,
          multipart,
          auth: obterAuth(),
          ms: timeoutMs,
          marca: CABECALHO_PROPRIO,
        },
      )
      // O próprio evaluate rejeita quando a página navega ou fecha no meio
      // ("Execution context was destroyed"): também é `{ erro }`, como prometido.
      .catch((e) => ({ erro: `a página não completou o pedido — ${e.message.split('\n')[0]}` }));
}

/**
 * Sonda `fn` até ela devolver algo diferente de `undefined`, ou o prazo acabar
 * — sem NUNCA passar dele. `fn(restanteMs)` recebe o que sobra, para limitar a
 * própria espera (um GET com timeout fixo de 10 s a 2 s do fim estouraria o
 * prazo em 8), e a pausa entre sondagens é cortada no que sobra. É o laço de
 * todas as esperas por servidor e por tela do smoke: um laço por passagem,
 * copiado, era um prazo diferente em cada um.
 *
 * `fim` (instante absoluto) corta o prazo: quem corre contra um teto passa o
 * dele, e nenhuma espera o ultrapassa.
 *
 * `{ valor }` quando `fn` decidiu; `{ esgotou: true }` no prazo.
 */
async function sondarAte(page, prazoMs, fn, intervaloMs = 500, fim = Infinity) {
  const ate = Math.min(Date.now() + prazoMs, fim);
  for (;;) {
    const restante = ate - Date.now();
    if (restante <= 0) {
      return { esgotou: true };
    }
    const valor = await fn(restante);
    if (valor !== undefined) {
      return { valor };
    }
    const pausa = Math.min(intervaloMs, ate - Date.now());
    if (pausa <= 0) {
      return { esgotou: true };
    }
    await page.waitForTimeout(pausa);
  }
}

/** O prazo de uma espera, cortado no instante absoluto `fim` (nunca abaixo de
 *  1 ms: o playwright trata 0 como "sem prazo"). */
function limite(fim, ms) {
  return Math.max(1, Math.min(ms, fim - Date.now()));
}

/** Respostas de `criarApi`: 2xx, corpo JSON, e uma descrição curta para log. */
const ok2xx = (r) => r.erro == null && r.status >= 200 && r.status < 300;

function corpoJson(r) {
  try {
    return JSON.parse(r.corpo);
  } catch {
    return null;
  }
}

function descreve(r) {
  if (r.erro != null) {
    return r.erro;
  }
  const corpo = corpoJson(r);
  const msg = corpo?.error ?? corpo?.message;
  return `${r.status}${msg ? ` (${String(msg).slice(0, 160)})` : ''}`;
}

/** Os jobs de geração ativos da conta, ou `null` se o servidor não disse. */
async function geracoesAtivas(api, timeoutMs) {
  const r = await api('GET', '/api/agents/chat/active', { timeoutMs });
  const ids = ok2xx(r) ? corpoJson(r)?.activeJobIds : null;
  return Array.isArray(ids) ? ids : null;
}

/** Espera a conta sem NENHUMA geração ativa. `{ ok }` ou `{ ids }` (o último
 *  estado; `null` se o servidor não respondeu a lista). */
async function esperarSemGeracao(page, api, esperaMs, fim = Infinity) {
  let ids = null;
  const r = await sondarAte(
    page,
    esperaMs,
    async (restante) => {
      ids = await geracoesAtivas(api, Math.min(10000, restante));
      return ids != null && ids.length === 0 ? true : undefined;
    },
    1000,
    fim,
  );
  return r.valor ? { ok: true } : { ids };
}

// Paradas por conferência: cada turno gera um job só, e a conferência só para
// os da própria execução. Mais que isto é estado que ela não sabe explicar, e
// ela desiste em vez de sair parando.
const LIMITE_PARADAS = 2;

/**
 * A conta sem geração em andamento antes do próximo envio, CONFERIDO no
 * servidor. O grupo de concurrency dos workflows (um por alvo, para todas as
 * runs do smoke e dos sentinelas) garante que nenhuma outra run usa a conta,
 * então qualquer geração ativa ou é desta execução ou é anomalia. Espera; se
 * não zerar, para SÓ os jobs que esta execução criou e identificou
 * (`proprios`) e espera de novo. O que ela não criou nunca é parado: falha.
 * Servidor que não responde a lista também é falha — sem prova, não se envia.
 * `t`: `{ ocioso, aborto }`; `fim` corta as esperas.
 */
async function garantirVez(page, api, proprios, t, fim = Infinity) {
  const antes = await esperarSemGeracao(page, api, t.ocioso, fim);
  if (antes.ok) {
    return antes;
  }
  if (antes.ids == null) {
    return {
      falha:
        'não deu para confirmar que a conta de smoke está livre (GET /api/agents/chat/active falhou)',
    };
  }
  const meus = antes.ids.filter((id) => proprios.has(id));
  const alheios = antes.ids.filter((id) => !proprios.has(id));
  if (alheios.length > 0) {
    return {
      falha:
        `geração em andamento que esta execução não identificou (${alheios.join(', ')}) — ` +
        'não paro o que não criei',
    };
  }
  if (meus.length > LIMITE_PARADAS) {
    return { falha: `${meus.length} gerações próprias em andamento — não saio parando` };
  }
  for (const id of meus) {
    await api('POST', '/api/agents/chat/abort', {
      json: { conversationId: id },
      timeoutMs: limite(fim, t.aborto),
    });
  }
  const depois = await esperarSemGeracao(page, api, t.ocioso, fim);
  if (depois.ok) {
    return depois;
  }
  return {
    falha:
      depois.ids == null
        ? 'não deu para confirmar que a conta de smoke está livre (GET /api/agents/chat/active falhou)'
        : `geração ainda em andamento na conta de smoke (${depois.ids.join(', ')}) depois do pedido de parada`,
  };
}

/**
 * UM turno, com o contrato de toda mensagem que o smoke e os sentinelas
 * mandam pela conta de smoke:
 *
 *   1. a vez da conta (`garantirVez`): sem geração ativa, ou não se envia
 *      (`{ encerrar, naoEnviado }`);
 *   2. `enviar()`, de quem chama, que termina no clique de enviar — só depois
 *      dele CONFIRMADO o turno conta como enviado (clique que estoura o prazo
 *      não enviou: `{ falha }` sem `aberto`, e ganha retry de quem tiver);
 *   3. o id do job pela rota /c/<uuid>; sem a rota, o ÚNICO job novo numa
 *      conta confirmada vazia no passo 1 é adotado — dois ou mais, ninguém
 *      sabe qual, e nada é adotado;
 *   4. o turno no servidor (`esperarTurno`, com `acharPergunta`);
 *   5. turno que não fechou (`aberto`) pode seguir gerando: a vez é conferida
 *      de novo, parando o próprio. Se a conta não fica livre,
 *      `{ encerrar: true }`, e quem chama não manda mais nada.
 *
 * `t`: `{ ocioso, aborto, rota }`; `fim` corta todas as esperas.
 */
async function turnoComVez(
  page,
  api,
  { t, proprios = new Set(), prazoMs, enviar, acharPergunta, fim = Infinity },
) {
  const vez = await garantirVez(page, api, proprios, t, fim);
  if (!vez.ok) {
    return { falha: vez.falha, encerrar: true, naoEnviado: true };
  }
  let enviado = false;
  let conversaId = null;
  let turno;
  try {
    await enviar();
    enviado = true;
    conversaId = await idDaConversa(page, limite(fim, t.rota));
    if (conversaId) {
      proprios.add(conversaId);
    }
    turno =
      conversaId == null
        ? { falha: 'a rota /c/<uuid> não apareceu depois do envio', aberto: true }
        : await esperarTurno(page, api, conversaId, prazoMs, { acharPergunta, fim });
  } catch (e) {
    const causa = e.message.split('\n')[0];
    if (!enviado) {
      return { falha: `a UI não levou a pergunta até o envio — ${causa}`, naoEnviado: true };
    }
    turno = { falha: `a UI quebrou depois do envio — ${causa}`, aberto: true };
  }
  if (turno.aberto && conversaId == null) {
    // A conta estava CONFIRMADA sem geração antes do envio, e o grupo de
    // concurrency não deixa outra run usá-la: UM job novo só pode ser este.
    const agora = await geracoesAtivas(api, limite(fim, Math.min(10000, t.ocioso)));
    if (agora?.length === 1) {
      proprios.add(agora[0]);
    }
  }
  if (turno.aberto) {
    const depois = await garantirVez(page, api, proprios, t, fim);
    if (!depois.ok) {
      return { conversaId, ...turno, falha: `${turno.falha}; ${depois.falha}`, encerrar: true };
    }
  }
  return { conversaId, ...turno };
}

/** Best-effort: a conversa de teste não precisa ficar no histórico da conta.
 *  `null`, ou o aviso. 201, não só 200: o DELETE de conversas deste fork
 *  responde 201 com {deletedCount}. */
async function apagarConversa(api, conversaId, timeoutMs = 10000) {
  if (!conversaId) {
    return null;
  }
  const r = await api('DELETE', '/api/convos', {
    json: { arg: { conversationId: conversaId } },
    timeoutMs,
  });
  return ok2xx(r)
    ? null
    : `limpeza da conversa ${conversaId} respondeu ${descreve(r)} — ela ficou na conta de smoke`;
}

/**
 * Hosts em que é seguro DIGITAR credencial.
 *
 * O alvo vem de input livre (`workflow_dispatch`, argv) e o script preenche
 * SMOKE_USER/SMOKE_PASS no formulário de `<alvo>/login` — no browser-smoke e
 * nos sentinelas (scripts/sentinelas.cjs). Passar a URL por
 * env fechou a injeção de shell, não isto: um dispatch apontando para
 * `https://alvo-do-atacante/` entregaria usuário e senha em claro ao alvo, sem
 * nenhum comando malicioso. E o disparo é automático (ansible), com um input
 * que ninguém revisa a cada chamada.
 *
 * Onboarding de cliente novo passa a exigir acrescentar o host aqui — que é
 * exatamente o controle desejado, não um atrito acidental.
 */
const HOSTS_COM_CREDENCIAL = (
  process.env.SMOKE_HOSTS_PERMITIDOS || '.labschat.ai,.capybaralabs.com.br,localhost,127.0.0.1'
)
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1', '::1']);

function hostPermitido(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname;
  const naLista = HOSTS_COM_CREDENCIAL.some((p) =>
    p.startsWith('.') ? host.endsWith(p) : host === p,
  );
  if (!naLista) {
    return false;
  }
  // Esquema também importa: esta função existe para proteger a credencial
  // compartilhada do CI, e digitá-la sobre HTTP em claro derrota o propósito.
  // Exceção só para os hosts locais, onde não há rede para escutar.
  return u.protocol === 'https:' || HOSTS_LOCAIS.has(host);
}

/** Só as mensagens da conversa: o título dela na barra lateral contém a
 *  pergunta, e o histórico pode ter qualquer coisa (MessageRow). */
const SELETOR_MENSAGENS = '[data-testid="message-body"]';

function textoDasMensagens(page) {
  return page.evaluate(
    (seletor) => [...document.querySelectorAll(seletor)].map((e) => e.innerText).join('\n'),
    SELETOR_MENSAGENS,
  );
}

/**
 * O texto VISÍVEL da ÁREA DA CONVERSA: o `main` e os containers de
 * toast/alerta (`role=alert|status`, `aria-live`, o toaster), sem o que está
 * dentro de `nav` ou `aside` — a barra lateral lista títulos de conversas
 * antigas, e uma delas pode conter a frase de erro — e sem o que está oculto
 * (um toast já fechado, mas ainda no DOM, ou um template). É onde a
 * assinatura do incidente 2026-10-02 aparece: na bolha da mensagem, ou num
 * toast/banner do composer.
 *
 * Um TreeWalker por raiz, que REJEITA (pula a subárvore inteira) `nav`,
 * `aside` e elemento oculto, e junta os nós de texto do que sobra: nada é
 * clonado a cada sondagem, e texto oculto nunca entra.
 */
function textoDaConversa(page) {
  return page.evaluate(
    ({ raizes, fora }) => {
      const oculto = (el) => {
        if (el.hidden) {
          return true;
        }
        if (typeof el.checkVisibility === 'function') {
          return !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        }
        const estilo = getComputedStyle(el);
        return estilo.display === 'none' || estilo.visibility === 'hidden';
      };
      const lidas = [];
      const partes = [];
      for (const raiz of document.querySelectorAll(raizes)) {
        if (raiz.closest(fora) || lidas.some((r) => r.contains(raiz)) || oculto(raiz)) {
          continue;
        }
        lidas.push(raiz);
        const andar = document.createTreeWalker(
          raiz,
          NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          {
            acceptNode: (no) => {
              if (no.nodeType === Node.TEXT_NODE) {
                return NodeFilter.FILTER_ACCEPT;
              }
              return no.matches(fora) || oculto(no)
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_SKIP;
            },
          },
        );
        for (let no = andar.nextNode(); no; no = andar.nextNode()) {
          partes.push(no.nodeValue);
        }
      }
      return partes.join(' ');
    },
    {
      raizes:
        'main, [role="main"], [role="alert"], [role="status"], [aria-live], [data-sonner-toaster]',
      fora: 'nav, aside',
    },
  );
}

/**
 * Espera o turno salvo de `conversaId` fechar NO SERVIDOR, vigiando a área da
 * conversa (`textoDaConversa`) pela assinatura de erro de request, para falhar
 * cedo.
 * `acharPergunta(mensagens)` diz qual é a mensagem do usuário do turno (a
 * passagem 4 procura a que leva o anexo); o padrão é a primeira do usuário.
 *
 * Devolve o veredito de `vereditoDaResposta` (`{ ok, texto, resposta }` ou
 * `{ falha, erro? }`), ou `{ falha, aberto: true }` quando o turno pode ainda
 * estar gerando: prazo estourado, ou assinatura na tela (com `assinatura` e,
 * se o servidor já salvou, o `erro` estruturado — é dele que sai o rótulo).
 */
async function esperarTurno(
  page,
  api,
  conversaId,
  prazoMs,
  { acharPergunta = (msgs) => msgs.find((m) => m?.isCreatedByUser === true), fim = Infinity } = {},
) {
  let turno = { pendente: 'nenhuma leitura de /api/messages ainda' };
  const ler = async (restante) => {
    const leitura = await api('GET', `/api/messages/${encodeURIComponent(conversaId)}`, {
      timeoutMs: Math.min(10000, restante),
    });
    const lida = mensagensDaLeitura(leitura);
    if (!lida.mensagens) {
      return lida;
    }
    const usuario = acharPergunta(lida.mensagens);
    return usuario
      ? vereditoDaResposta(lida.mensagens, usuario)
      : { pendente: 'a mensagem do usuário ainda não foi salva' };
  };
  const r = await sondarAte(
    page,
    prazoMs,
    async (restante) => {
      const assinatura = (await textoDaConversa(page)).match(ASSINATURA_ERRO_REQUEST);
      if (assinatura) {
        const salvo = await ler(restante);
        return {
          falha: `o turno virou erro de request na tela — "${assinatura[0]}"`,
          assinatura: assinatura[0],
          erro: salvo.erro ?? assinatura[0],
          aberto: true,
        };
      }
      turno = await ler(restante);
      return turno.pendente ? undefined : turno;
    },
    2000,
    fim,
  );
  return (
    r.valor ?? {
      falha: `o turno não fechou em ${prazoMs / 1000}s — ${turno.pendente}`,
      aberto: true,
    }
  );
}

/**
 * Fotografa a página em `${dir}/${nome}.png` (nada, sem `dir`). Esvazia o
 * campo de e-mail antes: quando o login falha, a página ainda é o /login com
 * `#email` PREENCHIDO — e ele é `type="text"`, então o SMOKE_USER apareceria
 * em claro num artifact legível por qualquer um com read no repositório, por 7
 * dias. A senha é `type="password"` e já sai mascarada.
 *
 * A limpeza tem try PRÓPRIO: se o evaluate rejeitar — "Execution context was
 * destroyed" numa navegação, aba morta por OOM —, a execução mais quebrada
 * (justamente a que o artifact existe para registrar) subiria diretório vazio.
 * A foto sai mesmo assim (a falha costuma ser a página já fora do /login), e
 * a limpeza que falhou é avisada.
 * Nunca lança: `avisar(msg)` recebe o que deu errado.
 */
async function screenshot(page, { dir, nome, avisar = () => {} }) {
  if (!dir) {
    return;
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    try {
      await page.evaluate(() => {
        const email = document.querySelector('#email');
        if (email) {
          email.value = '';
        }
      });
    } catch (e) {
      avisar(`não consegui limpar o campo de e-mail antes do screenshot: ${e.message}`);
    }
    await page.screenshot({ path: path.join(dir, `${nome}.png`), fullPage: true });
  } catch (e) {
    avisar(`screenshot ${nome} falhou: ${e.message}`);
  }
}

/**
 * Aceita o modal de termos, se estiver aberto. Usuário novo (ou aceites
 * reincidentes) tem a tela coberta por ele, e o clique de qualquer passagem
 * para. Marca o consentimento de cookies (habilita o botão de aceitar) e
 * aceita — o último botão habilitado do rodapé. O aceite persiste no
 * servidor: nas próximas rodadas isto é no-op.
 *
 * :visible é OBRIGATÓRIO: a página mantém dois popovers `hidden` com
 * role="dialog" montados permanentemente (0 botões). Sem o filtro, o
 * `.last()` de um contexto sem modal espera 30s num seletor sem alvo e
 * morre o fluxo inteiro — exatamente o que aconteceu na primeira rodada
 * pós-deploy da 0.4.6, com o modal já aceito.
 */
async function aceitarTermos(page, timeoutMs = 30000) {
  const dialogoTermos = page.locator('[role="dialog"]:visible');
  if ((await dialogoTermos.count()) === 0) {
    return;
  }
  const checkboxCookies = dialogoTermos.locator('#cookies-policy');
  if ((await checkboxCookies.count()) > 0) {
    await checkboxCookies.check({ timeout: timeoutMs });
  }
  const botoes = dialogoTermos.locator('button:not([disabled])');
  if ((await botoes.count()) > 0) {
    await botoes.last().click({ timeout: timeoutMs });
    await dialogoTermos.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => null);
  }
}

/**
 * Login pela tela e aceite do modal de termos. `false` quando o /login levou a
 * um host que `permitido` recusa — a revalidação é APÓS o goto porque a
 * checagem de quem chama olha a URL PEDIDA, e o `fill` acontece onde o
 * navegador de fato parou (um /login que redireciona para um IdP externo
 * receberia a credencial). `antesDoEnvio` roda logo antes do submit, para quem
 * precisa armar esperas de rede que disparam no redirect; `aceitar: false`
 * deixa o modal de termos para quem chama (a passagem 2 inspeciona a tela com
 * ele ainda aberto). `timeoutMs` é a espera de página (goto, formulário, shell
 * logada); `acaoMs`, a de cada ação (fill, clique, termos); `fim` (instante
 * absoluto) corta todas.
 */
async function entrar(
  page,
  {
    url,
    usuario,
    senha,
    timeoutMs,
    acaoMs = timeoutMs,
    permitido,
    antesDoEnvio,
    aceitar = true,
    fim = Infinity,
  },
) {
  const pagina = () => limite(fim, timeoutMs);
  const acao = () => limite(fim, acaoMs);
  await page.goto(`${url}/login`, { waitUntil: 'domcontentloaded', timeout: pagina() });
  if (!permitido(page.url())) {
    return false;
  }
  await page.waitForSelector('#email', { timeout: pagina() });
  antesDoEnvio?.();
  await page.fill('#email', usuario, { timeout: acao() });
  await page.fill('#password', senha, { timeout: acao() });
  await page.click('button[type="submit"]', { timeout: acao() });
  await page.waitForSelector('[data-testid="nav-user"]', { timeout: pagina() });
  if (aceitar) {
    await aceitarTermos(page, acao());
  }
  return true;
}

/**
 * O id da conversa vira a rota após o primeiro envio. A rota passa por /c/new
 * ANTES de virar /c/<uuid>; colher a URL no primeiro instante em que ela casa
 * /c/ entregava "new" e a limpeza ficava sem alvo (medido na primeira rodada
 * da passagem 4: a conversa de smoke sobreviveu).
 */
async function idDaConversa(page, prazoMs) {
  const r = await sondarAte(page, prazoMs, () => {
    const rota = caminhoDe(page.url()).match(/\/c\/([0-9a-f-]{36})/);
    return rota ? rota[1] : undefined;
  });
  return r.valor ?? null;
}

module.exports = {
  carregaChromium,
  achaExecutavel,
  abrirSeletorDeAnexo,
  esperarComposer,
  atrasarEndpoints,
  conferirNovoChatNaCorrida,
  corridaReprova,
  pisoDoDefeito625,
  VERSAO_COM_CONSERTO_625,
  VERSAO_COM_CONSERTO_625_PILL,
  PILL_TRANSITORIO_625,
  PILL_ILEGIVEL_625,
  INCONCLUSIVA_625,
  conferirUploadComoTexto,
  lerCorpoDoUpload,
  textoDaMensagem,
  caminhoDe,
  motivoUrlNaoCanonica,
  ASSINATURA_ERRO_REQUEST,
  capturarAuth,
  criarApi,
  aceitarTermos,
  entrar,
  idDaConversa,
  sondarAte,
  ok2xx,
  corpoJson,
  descreve,
  geracoesAtivas,
  esperarSemGeracao,
  limite,
  LIMITE_PARADAS,
  garantirVez,
  turnoComVez,
  apagarConversa,
  CABECALHO_PROPRIO,
  HOSTS_COM_CREDENCIAL,
  hostPermitido,
  textoDasMensagens,
  textoDaConversa,
  esperarTurno,
  screenshot,
  vereditoDasMensagens,
  vereditoDaLeitura,
  vereditoDaResposta,
  mensagensDaLeitura,
};
