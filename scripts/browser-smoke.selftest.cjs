#!/usr/bin/env node
/**
 * Prova da passagem de anexo do browser-smoke: abrir o seletor nos formatos que
 * o composer tem desde a 0.8.8, e conferir que o servidor tratou o arquivo como
 * texto.
 *
 * Existe porque a passagem 4 ficou vermelha na 0.7.0 e na 0.7.1 sem que o
 * upload estivesse quebrado: o upstream #15763 ligou o modo de upload
 * unificado, o `#attach-file-menu-button` sumiu do composer e o smoke esperou
 * 30s por ele (incidente 2026-10-13). O sensor dependia de UM formato de UI.
 *
 * Cada fixture reproduz o DOM que o `AttachFileMenu.tsx` renderiza no modo
 * correspondente: os ids, o menu `#attach-file-menu` com `role="menuitem"`, os
 * rótulos pt-BR, o input de arquivo escondido que o item clica e o POST
 * /api/files que o input dispara. O menu abre num tick depois do clique, como o
 * popup do Ariakit, e as transições são as reais: o menu legado DESABILITADO
 * enquanto a config de arquivos carrega, trocado depois pelo botão único.
 * Asserção por CAMINHO: abrir "um" seletor não basta se foi pelo item errado,
 * porque o destino do arquivo muda com o item.
 *
 * O último bloco cobre a metade de scripts/lib/sentinelas.cjs que roda DENTRO
 * da página — o `fetch` com o Bearer e o multipart na ordem do cliente, e o
 * turno digitado no composer e conferido em /api/messages —, contra uma SPA
 * falsa. A provisão e as funções puras ficam em scripts/sentinelas.selftest.cjs,
 * que não precisa de navegador.
 *
 *   node scripts/browser-smoke.selftest.cjs
 */

const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const {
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
  conferirUploadComoTexto,
  vereditoDasMensagens,
  vereditoDaLeitura,
  criarApi,
  textoDaConversa,
} = require('./lib/smoke.cjs');
const { conversar, classificarFalha, TEMPOS } = require('./lib/sentinelas.cjs');

/** Curto de propósito: os casos que pulam esperam o prazo inteiro, e o prazo
 *  do smoke (45s) só tornaria a prova lenta, sem medir nada a mais. Folga
 *  para a transição de 500ms do menu desabilitado. */
const TIMEOUT_MS = 2000;
const ORIGEM = 'http://smoke.test';
/** ASCII, como o do smoke: é o que atravessa o SSE sem charset (ver o lib). */
const MARCADOR = 'MARCADOR-PROVA-7';
/** O documento de prova: o marcador entre maiúsculas acentuadas e travessão,
 *  os caracteres que a decodificação errada do corpo trocava. */
const DOCUMENTO = `ÉÇÃ — documento de prova ${MARCADOR} — ação`;

/** Composer montado + input escondido. `abreArquivo` registra quem clicou e
 *  clica o input; o input faz o POST /api/files, como o useFileHandling. */
const BASE = `
<textarea id="prompt-textarea"></textarea>
<input type="file" id="arquivo" style="display:none" onchange="envia(this.files[0])" />
<script>
  window.__clicado = null;
  function abreArquivo(rotulo) {
    window.__clicado = rotulo;
    document.getElementById('arquivo').click();
  }
  function envia(arquivo) {
    const corpo = new FormData();
    corpo.append('file', arquivo);
    fetch('/api/files', { method: 'POST', body: corpo });
  }
  function montaMenu(rotulos) {
    setTimeout(() => {
      const menu = document.createElement('div');
      menu.id = 'attach-file-menu';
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
  function botaoUnico() {
    const b = document.createElement('button');
    b.id = 'attach-file-button';
    b.setAttribute('aria-label', 'Anexar Arquivos');
    b.textContent = 'clipe';
    b.onclick = () => abreArquivo('botão');
    return b;
  }
</script>`;

function menu(rotulos) {
  return `${BASE}
<button id="attach-file-menu-button" aria-label="Opções de anexar arquivo"
  onclick='montaMenu(${JSON.stringify(rotulos)})'>clipe</button>`;
}

const BOTAO = `${BASE}
<button id="attach-file-button" aria-label="Anexar Arquivos"
  onclick="abreArquivo('botão')">clipe</button>`;

const BOTAO_TRAVADO = `${BASE}
<button id="attach-file-button" disabled aria-disabled="true">clipe</button>`;

/** Registro que o processAgentFileUpload devolve num upload por texto. */
const REGISTRO_TEXTO = {
  message: 'Agent file uploaded and processed successfully',
  file_id: 'f1',
  type: 'text/plain',
  text: DOCUMENTO,
  llmDeliveryPath: 'text',
};
const json = (corpo, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(corpo),
});
const sse = (...eventos) => ({
  status: 200,
  contentType: 'text/event-stream',
  body: eventos.map(([e, d]) => `event:${e}\nid:1\ndata:${JSON.stringify(d)}\n\n`).join(''),
});

const CASOS = [
  // --- os formatos do composer --------------------------------------------
  {
    nome: 'menu legado (legacyFileUploadUX: true)',
    html: menu(['Anexar Arquivos', 'Carregar como texto', 'Pesquisa de arquivos']),
    espera: { via: 'menu: carregar como texto', clicado: 'Carregar como texto' },
  },
  {
    nome: 'botão unificado (padrão sem a chave)',
    html: BOTAO,
    espera: { via: 'botão único', clicado: 'botão' },
  },
  {
    nome: 'unificado com SharePoint',
    html: menu(['Do Computador Local', 'Do SharePoint']),
    espera: { via: 'menu: do computador local', clicado: 'Do Computador Local' },
  },
  {
    // fileConfig.disabled ou disableInputs: o AttachFileChat devolve null.
    // Todo tenant da frota tem upload, então sem declaração é regressão: FALHA.
    nome: 'composer montado, nenhum controle, sem a flag',
    html: BASE,
    espera: {
      lanca: /montou sem #attach-file-menu-button e sem #attach-file-button .* upload sumiu/,
    },
  },
  {
    // O mesmo composer, com o alvo declarado sem upload (SMOKE_ANEXO_DESLIGADO=1).
    nome: 'composer montado, nenhum controle, com anexoDesligado',
    html: BASE,
    anexoDesligado: true,
    espera: { pulada: /sem controle de anexo, declarado por SMOKE_ANEXO_DESLIGADO=1/ },
  },
  {
    nome: 'composer ausente',
    html: '<div id="root">carregando…</div>',
    espera: { lanca: /composer não montou/ },
  },
  {
    // #625: o chat montado sem endpoint — pill 'Select a model', sem textarea.
    // Diz que é falta de modelo, não SPA que não montou.
    nome: 'pill de modelo sem composer (chat sem endpoint)',
    html: '<button data-testid="model-selector-button">Select a model</button>',
    espera: { lanca: /composer não montou em .*: a conversa ficou sem modelo .*#625/ },
  },

  // --- as transições reais -------------------------------------------------
  {
    // isPolicyResolved falso: o menu legado aparece desabilitado e, quando a
    // config de arquivos chega, vira o botão único. Decidir pelo menu
    // desabilitado esperaria um popup que nunca abre.
    nome: 'menu desabilitado vira o botão único depois de 500ms',
    html: `${BASE}
<button id="attach-file-menu-button" disabled aria-disabled="true">clipe</button>
<script>
  setTimeout(() => {
    document.getElementById('attach-file-menu-button').replaceWith(botaoUnico());
  }, 500);
</script>`,
    espera: { via: 'botão único', clicado: 'botão' },
  },
  {
    // Controle presente e travado só acontece com a política de arquivos que
    // não resolveu, não com upload desligado: FALHA.
    nome: 'botão desabilitado o prazo inteiro',
    html: BOTAO_TRAVADO,
    espera: { lanca: /ficou desabilitado .* política de arquivos não resolveu/ },
  },
  {
    // A flag declara upload desligado (sem controle); não desculpa clipe travado.
    nome: 'botão desabilitado o prazo inteiro, mesmo com anexoDesligado',
    html: BOTAO_TRAVADO,
    anexoDesligado: true,
    espera: { lanca: /ficou desabilitado .* política de arquivos não resolveu/ },
  },
  {
    // O clique abre o menu, mas o composer o troca pelo botão único antes de
    // o popup montar. Esperar os itens gastaria o prazo inteiro; a decisão
    // tem de ser refeita.
    nome: 'menu some logo depois do clique',
    html: `${BASE}
<button id="attach-file-menu-button"
  onclick="this.replaceWith(botaoUnico())">clipe</button>`,
    espera: { via: 'botão único', clicado: 'botão' },
  },
  {
    // O menu está habilitado quando a espera o acha, mas um véu cobre o clique
    // e, aos 300ms, o composer troca o menu pelo botão único. O clique no menu
    // falha por elemento fora do DOM, e a decisão tem de ser refeita.
    nome: 'controle sai do DOM entre a espera e o clique',
    html: `${BASE}
<div id="veu" style="position:fixed;inset:0;z-index:10"></div>
<button id="attach-file-menu-button" onclick='montaMenu(["Carregar como texto"])'>clipe</button>
<script>
  setTimeout(() => {
    document.getElementById('attach-file-menu-button').replaceWith(botaoUnico());
    document.getElementById('veu').remove();
  }, 300);
</script>`,
    espera: { via: 'botão único', clicado: 'botão' },
  },

  // --- regras da escolha ---------------------------------------------------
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
  {
    // Um menuitem de OUTRO menu já aberto não conta como o popup do anexo.
    nome: 'menuitem de outro menu não engana a espera',
    html: `${menu(['Carregar como texto'])}
<div role="menu" id="menu-modelos"><div role="menuitem">Carregar como texto</div></div>`,
    espera: { via: 'menu: carregar como texto', clicado: 'Carregar como texto' },
  },

  // --- o que o servidor fez com o arquivo -----------------------------------
  {
    nome: 'upload: servidor mandou ao provider',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, text: undefined, llmDeliveryPath: 'provider' }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /por 'provider', não como texto/ },
  },
  {
    // text/event-stream SEM charset, como o servidor manda: o acentuado chega
    // trocado pelo playwright, o marcador ASCII não.
    nome: 'upload: SSE sem charset, texto acentuado, marcador ASCII',
    html: BOTAO,
    resposta: sse(['heartbeat', { keepAlive: 1 }], ['data', REGISTRO_TEXTO], ['close', {}]),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { ok: true, textoIntacto: false },
  },
  {
    nome: 'upload: caminho de texto sem o text (extração vazia)',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, text: undefined }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /extração vazia/ },
  },
  {
    nome: 'upload: caminho de texto com text em branco (extração vazia)',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, text: '  \n' }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /extração vazia/ },
  },
  {
    nome: 'upload: recusa em SSE',
    html: BOTAO,
    resposta: sse(['error', { message: 'Files of type text/plain cannot be read' }]),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /recusado: Files of type/ },
  },
  {
    nome: 'upload: HTTP 500',
    html: BOTAO,
    resposta: json({ message: 'boom' }, 500),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /respondeu 500/ },
  },
  {
    // Extração que leu outra coisa: o texto não tem o marcador.
    nome: 'upload: texto extraído sem o marcador',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, text: 'documento vazio' }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /não contém o marcador/ },
  },
  {
    // Sem file_id, o turno salvo não tem como ser conferido.
    nome: 'upload: registro sem file_id',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, file_id: undefined }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { falha: /sem file_id|não trouxe file_id/ },
  },
  {
    // Servidor anterior ao campo: vale o `text` preenchido.
    nome: 'upload: registro sem llmDeliveryPath, com text',
    html: BOTAO,
    resposta: json({ ...REGISTRO_TEXTO, llmDeliveryPath: undefined }),
    espera: { via: 'botão único', clicado: 'botão' },
    upload: { ok: true },
  },
];

/** Turno salvo como o GET /api/messages/:conversationId devolve (CLIENT_MESSAGE_SELECT). */
const USUARIO = {
  messageId: 'u1',
  isCreatedByUser: true,
  text: '',
  files: [{ file_id: 'f1', type: 'text/plain' }],
};
const RESPOSTA = {
  messageId: 'a1',
  parentMessageId: 'u1',
  isCreatedByUser: false,
  text: '',
  content: [{ type: 'text', text: 'Recebi o documento anexado.' }],
};

/** Casos puros do veredito do turno: sem navegador. */
const TURNOS = [
  {
    nome: 'turno completo, resposta em content',
    msgs: [USUARIO, RESPOSTA],
    espera: { ok: /Recebi o documento/ },
  },
  {
    nome: 'resposta só em text',
    msgs: [USUARIO, { ...RESPOSTA, content: undefined, text: 'ok, li' }],
    espera: { ok: /ok, li/ },
  },
  {
    nome: 'parte de texto no formato {value}',
    msgs: [USUARIO, { ...RESPOSTA, content: [{ type: 'text', text: { value: 'valor' } }] }],
    espera: { ok: /valor/ },
  },
  {
    nome: 'mensagem do usuário sem o anexo',
    msgs: [{ ...USUARIO, files: [{ file_id: 'outro' }] }, RESPOSTA],
    espera: { pendente: /nenhuma mensagem do usuário salva com o anexo f1/ },
  },
  { nome: 'sem resposta ainda', msgs: [USUARIO], espera: { pendente: /ainda não foi salva/ } },
  {
    nome: 'resposta de OUTRA mensagem não conta',
    msgs: [USUARIO, { ...RESPOSTA, parentMessageId: 'u0' }],
    espera: { pendente: /ainda não foi salva/ },
  },
  {
    nome: 'resposta em geração',
    msgs: [USUARIO, { ...RESPOSTA, unfinished: true }],
    espera: { pendente: /sendo gerada/ },
  },
  {
    nome: 'resposta salva como erro (flag)',
    msgs: [
      USUARIO,
      {
        ...RESPOSTA,
        error: true,
        content: [{ type: 'text', text: 'message content cannot be empty' }],
      },
    ],
    espera: { falha: /salva como erro: message content cannot be empty/ },
  },
  {
    nome: 'resposta com parte de erro',
    msgs: [USUARIO, { ...RESPOSTA, content: [{ type: 'error', error: '400 boom' }] }],
    espera: { falha: /salva como erro: 400 boom/ },
  },
  {
    nome: 'resposta vazia',
    msgs: [USUARIO, { ...RESPOSTA, content: [{ type: 'text', text: '   ' }] }],
    espera: { falha: /salva vazia/ },
  },
  {
    nome: 'corpo que não é lista',
    msgs: { error: 'x' },
    espera: { falha: /não devolveu uma lista/ },
  },
];

const falhas = [];
function checa(caso, rotulo, ok, detalhe) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${rotulo}${ok ? '' : ` — ${detalhe}`}`);
  if (!ok) {
    falhas.push(`[${caso}] ${rotulo}: ${detalhe}`);
  }
}

async function roda(browser, caso, arquivo) {
  const c = (rotulo, ok, detalhe) => checa(caso.nome, rotulo, ok, detalhe);
  const page = await browser.newPage();
  try {
    await page.route(`${ORIGEM}/**`, (route) => {
      const req = route.request();
      if (new URL(req.url()).pathname === '/api/files' && req.method() === 'POST') {
        return route.fulfill(caso.resposta ?? json(REGISTRO_TEXTO));
      }
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: caso.html,
      });
    });
    await page.goto(`${ORIGEM}/c/new`);

    const inicio = Date.now();
    let r;
    try {
      r = await abrirSeletorDeAnexo(page, {
        timeoutMs: TIMEOUT_MS,
        anexoDesligado: caso.anexoDesligado === true,
      });
    } catch (e) {
      const msg = e.message.split('\n')[0];
      if (caso.espera.lanca) {
        c('lança (a passagem FALHA)', caso.espera.lanca.test(msg), `mensagem: ${msg}`);
      } else {
        c('não lança', false, msg);
      }
      return;
    }
    if (caso.espera.lanca) {
      c('lança (a passagem FALHA)', false, r.pulada ? `pulou: ${r.pulada}` : `abriu por ${r.via}`);
      return;
    }

    if (caso.espera.pulada) {
      c('pula', Boolean(r.pulada), `abriu por ${r.via}`);
      c('com o motivo certo', caso.espera.pulada.test(r.pulada || ''), `motivo: ${r.pulada}`);
      // Pular dentro do prazo do próprio lib, não depois de um timeout de
      // outra camada (o do playwright é 30s).
      const ms = Date.now() - inicio;
      c('sem esperar além do prazo', ms < TIMEOUT_MS * 2, `${ms}ms`);
      return;
    }

    c('abre o seletor', Boolean(r.chooser), `pulou: ${r.pulada}`);
    if (!r.chooser) {
      return;
    }
    c('pelo caminho certo', r.via === caso.espera.via, `via "${r.via}"`);
    const clicado = await page.evaluate(() => window.__clicado);
    c('clicando o item certo', clicado === caso.espera.clicado, `clicou "${clicado}"`);

    const upload = conferirUploadComoTexto(page, { timeoutMs: TIMEOUT_MS, marcador: MARCADOR });
    await r.chooser.setFiles(arquivo);
    const veredito = await upload;
    const esperado = caso.upload ?? { ok: true };
    if (esperado.ok) {
      c('o upload foi tratado como texto', veredito.ok === true, `falha: ${veredito.falha}`);
      // JSON (o padrão das fixtures) chega em UTF-8 de verdade: o texto
      // acentuado tem de sair IDÊNTICO dos bytes do corpo.
      if (esperado.textoIntacto !== false && veredito.ok) {
        c(
          'o texto acentuado chega intacto',
          veredito.texto === DOCUMENTO,
          `chegou ${JSON.stringify(veredito.texto)}`,
        );
      }
    } else {
      c(
        'o upload é recusado com o motivo',
        Boolean(veredito.falha) && esperado.falha.test(veredito.falha),
        veredito.falha ? `motivo: ${veredito.falha}` : 'passou como texto',
      );
    }
  } finally {
    await page.close();
  }
}

/**
 * A SPA falsa da corrida do #625: pede /api/endpoints ao carregar e tem o
 * botão de novo chat. Clicado antes da resposta, o cliente SEM o conserto
 * deixa o pill em 'Select a model' e nenhuma caixa de texto, para sempre; o
 * consertado monta o chat com modelo quando os endpoints chegam. `pillPreso`
 * monta a caixa de texto mas deixa o pill sem modelo; `modeloAtrasado` monta a
 * caixa de texto sem modelo e põe o modelo logo em seguida (a 0.7.28).
 * `antigoOculto` deixa um composer antigo, oculto e sem modelo na página;
 * `semModeloAntesDoClique` mostra composer sem modelo só ANTES do clique;
 * `recarrega` recarrega a página quando os endpoints chegam (some a sentinela);
 * `leituraFalha` faz a leitura final do observador rejeitar. `janelaMs` é quanto
 * o modelo do `modeloAtrasado` demora (0: só o observador vê; 300: a leitura
 * única cai dentro da janela). `mantemComposer` deixa na tela, antes do clique,
 * uma caixa de texto com modelo que o novo chat reaproveita: o observador nunca
 * vê caixa de texto nova.
 */
const spaCorrida = ({
  consertado,
  pillPreso = false,
  modeloAtrasado = false,
  antigoOculto = false,
  semModeloAntesDoClique = false,
  recarrega = false,
  leituraFalha = false,
  janelaMs = 0,
  mantemComposer = false,
}) => `
<button data-testid="new-chat-button" onclick="novo()">novo chat</button>
<div id="chat"></div>
${
  antigoOculto
    ? '<div hidden><button data-testid="model-selector-button">Select a model</button>' +
      '<textarea id="prompt-textarea"></textarea></div>'
    : ''
}
<script>
  let endpoints = null;
  let pendente = false;
  const chat = document.getElementById('chat');
  const rotulo = ${pillPreso ? "'Select a model'" : "'Modelo padrão'"};
  const monta = () => {
    chat.innerHTML =
      '<button data-testid="model-selector-button">' + rotulo + '</button>' +
      '<textarea id="prompt-textarea"></textarea>';
  };
  const semModelo = () => {
    chat.innerHTML = '<button data-testid="model-selector-button">Select a model</button>';
  };
  if (sessionStorage.getItem('montar')) {
    sessionStorage.removeItem('montar');
    monta();
  } else if (${mantemComposer}) {
    monta();
  } else if (${semModeloAntesDoClique}) {
    chat.innerHTML =
      '<button data-testid="model-selector-button">Select a model</button>' +
      '<textarea id="prompt-textarea"></textarea>';
  }
  fetch('/api/endpoints').then((r) => r.json()).then((d) => {
    endpoints = d;
    if (pendente && ${recarrega}) {
      sessionStorage.setItem('montar', '1');
      return location.reload();
    }
    if (pendente && ${consertado} && !${mantemComposer}) monta();
    if (pendente && ${leituraFalha}) {
      Object.defineProperty(window, '__smokeVigia', {
        get() {
          throw new Error('leitura quebrada');
        },
      });
    }
    if (pendente && ${modeloAtrasado}) {
      // a 0.7.28: a caixa de texto monta sem modelo e ele chega numa tarefa seguinte
      // (#625, segunda metade). A janela é curta demais para a leitura única do pill:
      // só o observador a vê.
      const pill = chat.querySelector('[data-testid="model-selector-button"]');
      pill.textContent = 'Select a model';
      setTimeout(() => (pill.textContent = 'Modelo padrão'), ${janelaMs});
    }
  });
  function novo() {
    if (endpoints) return monta();
    pendente = true;
    if (${mantemComposer}) return;
    chat.innerHTML = '';
    if (!${consertado}) semModelo();
  }
</script>`;

const CASOS_CORRIDA = [
  { nome: 'cliente com o conserto', html: spaCorrida({ consertado: true }), espera: { ok: true } },
  {
    nome: 'cliente sem o conserto (0.7.27)',
    html: spaCorrida({ consertado: false }),
    espera: {
      lanca: /antes de \/api\/endpoints responder: .*ficou sem modelo .*#625/,
      piso: VERSAO_COM_CONSERTO_625,
    },
  },
  {
    nome: 'caixa de texto com o pill sem modelo',
    html: spaCorrida({ consertado: true, pillPreso: true }),
    espera: {
      lanca: /pill segue em 'Select a model' após 3s \(#625\)/,
      piso: VERSAO_COM_CONSERTO_625,
    },
  },
  {
    nome: 'janela de 300 ms pega pela leitura única do pill (0.7.28)',
    html: spaCorrida({ consertado: true, modeloAtrasado: true, janelaMs: 300 }),
    espera: {
      lanca: /montou com o pill em 'Select a model' antes do modelo chegar \(#625\)/,
      piso: VERSAO_COM_CONSERTO_625_PILL,
    },
  },
  {
    nome: 'observador que nunca viu caixa de texto nova',
    html: spaCorrida({ consertado: true, mantemComposer: true }),
    espera: { inconclusiva: /não viu a caixa de texto do novo chat/ },
  },
  {
    nome: 'modelo chega depois da caixa de texto (0.7.28)',
    html: spaCorrida({ consertado: true, modeloAtrasado: true }),
    espera: {
      lanca: /montou com o pill em 'Select a model' antes do modelo chegar \(#625\)/,
      piso: VERSAO_COM_CONSERTO_625_PILL,
    },
  },
  {
    nome: 'composer antigo oculto sem modelo não contamina',
    html: spaCorrida({ consertado: true, antigoOculto: true }),
    espera: { ok: true },
  },
  {
    nome: 'pill sem modelo só antes do clique não conta',
    html: spaCorrida({ consertado: true, semModeloAntesDoClique: true }),
    espera: { ok: true },
  },
  {
    nome: 'recarga apaga o observador',
    html: spaCorrida({ consertado: true, recarrega: true }),
    espera: { inconclusiva: /observador do pill sumiu/ },
  },
  {
    nome: 'leitura final do observador rejeita',
    html: spaCorrida({ consertado: true, leituraFalha: true }),
    espera: { inconclusiva: /leitura final do observador do pill falhou/ },
  },
  {
    // #651: a página fechada nos 3 s da espera do pill não é defeito do #625.
    nome: 'página fechada na espera do pill',
    html: spaCorrida({ consertado: true, pillPreso: true }),
    fechaEmMs: 1500,
    espera: { inconclusiva: /a leitura do pill falhou/, codigo: 'LEITURA_DO_PILL' },
  },
  {
    nome: 'endpoints responderam antes do clique',
    html: spaCorrida({ consertado: false }),
    esperarEndpoints: true,
    espera: { inconclusiva: /respondeu antes do clique/, ambiental: true },
  },
];

async function provasCorrida(browser) {
  const ATRASO = 400;
  for (const caso of CASOS_CORRIDA) {
    console.log(`\n[corrida: ${caso.nome}]`);
    const c = (rotulo, ok, detalhe) => checa(`corrida: ${caso.nome}`, rotulo, ok, detalhe);
    const page = await browser.newPage();
    try {
      await page.route(`${ORIGEM}/**`, (route) =>
        new URL(route.request().url()).pathname === '/api/endpoints'
          ? route.fulfill(json({ openAI: {} }))
          : route.fulfill({
              status: 200,
              contentType: 'text/html; charset=utf-8',
              body: caso.html,
            }),
      );
      const estado = await atrasarEndpoints(page, ATRASO);
      await page.goto(`${ORIGEM}/c/new`);
      if (caso.esperarEndpoints) {
        await estado.chegou;
      }
      if (caso.fechaEmMs) {
        setTimeout(() => page.close().catch(() => {}), caso.fechaEmMs);
      }
      let r;
      try {
        r = await conferirNovoChatNaCorrida(page, estado, { timeoutMs: TIMEOUT_MS });
      } catch (e) {
        const msg = e.message.split('\n')[0];
        c('lança (a passagem acusa)', Boolean(caso.espera.lanca?.test(msg)), `mensagem: ${msg}`);
        if (caso.espera.piso) {
          const piso = pisoDoDefeito625(e);
          c(`piso ${caso.espera.piso}`, piso === caso.espera.piso, `piso: ${piso}`);
        }
        continue;
      }
      if (caso.espera.lanca) {
        c('lança (a passagem acusa)', false, JSON.stringify(r));
      } else if (caso.espera.inconclusiva) {
        c('inconclusiva', caso.espera.inconclusiva.test(r.inconclusiva ?? ''), JSON.stringify(r));
        const ambiental = Boolean(caso.espera.ambiental);
        c(
          ambiental ? 'ambiental (só avisa)' : 'do observador (a passagem decide)',
          Boolean(r.ambiental) === ambiental,
          JSON.stringify(r),
        );
        if (caso.espera.codigo) {
          c(`código ${caso.espera.codigo}`, r.codigo === caso.espera.codigo, JSON.stringify(r));
        }
      } else {
        c('passa', r.ok === true, JSON.stringify(r));
      }
    } finally {
      await page.close();
    }
  }

  // Item 4 da revisão: só o prazo vira "o composer não montou". A página
  // fechada no meio da espera propaga a causa real.
  console.log('\n[esperarComposer com a página fechada]');
  const page = await browser.newPage();
  await page.route(`${ORIGEM}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<div>sem composer</div>' }),
  );
  await page.goto(`${ORIGEM}/c/new`);
  const espera = esperarComposer(page, TIMEOUT_MS, 'prova').then(
    () => 'resolveu',
    (e) => e.message.split('\n')[0],
  );
  await page.close();
  const msg = await espera;
  checa(
    'esperarComposer',
    'a página fechada não vira falha de composer',
    !/composer não montou/.test(msg) && /closed/i.test(msg),
    `mensagem: ${msg}`,
  );
}

/**
 * O app falso que o browser-smoke.cjs inteiro atravessa, servido em 127.0.0.1: tela pública,
 * /login, shell logada com `nav-user`, /api/user e /api/convos, service worker que assume o
 * controle e o novo chat da corrida. Quando os endpoints chegam depois do clique, a página
 * pergunta a /api/recarga se recarrega (a sentinela do observador some): `recarga` é 'sempre',
 * 'uma' (só na 1ª tentativa) ou 'nunca'. `navDepoisDosEndpoints` só mostra a shell logada com
 * os endpoints já respondidos — a corrida não é exercitada (inconclusiva ambiental);
 * `ambientalDepoisDaRecarga` faz o mesmo só depois da primeira recarga (a 2ª tentativa).
 * `cliqueLentoMs` prende o clique em novo chat nesse tempo, com os endpoints pendentes: a
 * resposta chega entre o evento do clique e a volta do `page.click` (o P1 da Astra).
 * `janelaMs` monta a caixa de texto com o pill sem modelo e põe o modelo nesse tempo (a 0.7.28).
 * `quebraLeitura` monta o pill preso e, 300 ms depois, faz a leitura do pill e a do observador
 * rejeitarem — o erro que não é o prazo, como a página fechada durante a espera.
 */
function appFalso({
  recarga = 'nunca',
  navDepoisDosEndpoints = false,
  ambientalDepoisDaRecarga = false,
  cliqueLentoMs = 0,
  janelaMs = null,
  quebraLeitura = false,
}) {
  const LOGIN = `<div id="root"><form onsubmit="event.preventDefault(); location.href = '/c/new'">
<input id="email" /><input id="password" type="password" /><button type="submit">entrar</button>
</form></div>`;
  const app = (navDepois) => `<div id="root"><nav id="nav"></nav><div id="chat"></div></div>
<script>
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
  if (location.pathname !== '/') {
    fetch('/api/user');
    fetch('/api/convos?pageSize=25');
  }
  const nav = document.getElementById('nav');
  const chat = document.getElementById('chat');
  const mostraNav = () => {
    nav.innerHTML =
      '<button data-testid="nav-user">Smoke</button>' +
      '<button data-testid="new-chat-button" onclick="novo()">novo chat</button>';
  };
  const monta = (rotulo = 'Modelo padrão') => {
    chat.innerHTML =
      '<button data-testid="model-selector-button">' + rotulo + '</button>' +
      '<textarea id="prompt-textarea"></textarea>';
  };
  const quebra = () => {
    const falha = () => {
      throw new Error('leitura quebrada');
    };
    window.getComputedStyle = falha;
    Object.defineProperty(window, '__smokeVigia', { get: falha });
  };
  let endpoints = null;
  let pendente = false;
  if (!${navDepois}) mostraNav();
  if (sessionStorage.getItem('montar')) {
    sessionStorage.removeItem('montar');
    monta();
  }
  fetch('/api/endpoints').then((r) => r.json()).then(async (d) => {
    endpoints = d;
    if (${navDepois}) mostraNav();
    if (!pendente) return;
    const { recarregar } = await (await fetch('/api/recarga')).json();
    if (recarregar) {
      sessionStorage.setItem('montar', '1');
      return location.reload();
    }
    if (${quebraLeitura}) {
      monta('Select a model');
      return setTimeout(quebra, 300);
    }
    if (${janelaMs !== null}) {
      monta('Select a model');
      const pill = chat.querySelector('[data-testid="model-selector-button"]');
      return setTimeout(() => (pill.textContent = 'Modelo padrão'), ${janelaMs});
    }
    monta();
  });
  function novo() {
    if (endpoints) return monta();
    pendente = true;
    chat.innerHTML = '';
    const fim = Date.now() + ${cliqueLentoMs};
    while (Date.now() < fim) {}
  }
</script>`;
  const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));`;
  let recargas = 0;
  return http.createServer((req, res) => {
    const caminho = new URL(req.url, 'http://x').pathname;
    const envia = (tipo, corpo) => {
      res.writeHead(200, { 'content-type': tipo });
      res.end(corpo);
    };
    const comoJson = (o) => envia('application/json', JSON.stringify(o));
    if (caminho === '/api/endpoints') return comoJson({ openAI: {} });
    if (caminho === '/api/user') return comoJson({ id: 'u1', name: 'Smoke' });
    if (caminho.startsWith('/api/convos')) return comoJson({ conversations: [] });
    if (caminho === '/api/recarga') {
      const vez = recargas++;
      return comoJson({ recarregar: recarga === 'sempre' || (recarga === 'uma' && vez === 0) });
    }
    if (caminho === '/sw.js') return envia('text/javascript', SW);
    const navDepois = navDepoisDosEndpoints || (ambientalDepoisDaRecarga && recargas > 0);
    return envia('text/html; charset=utf-8', caminho === '/login' ? LOGIN : app(navDepois));
  });
}

/** O browser-smoke.cjs como processo, contra o app falso; devolve código de saída e saídas. */
async function rodaSmoke(app, envExtra) {
  const servidor = appFalso(app);
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('SMOKE_') || k === 'SMOKE_CHROMIUM'),
  );
  Object.assign(env, {
    SMOKE_BASE_URL: `http://127.0.0.1:${servidor.address().port}`,
    SMOKE_USER: 'smoke@prova.test',
    SMOKE_PASS: 'prova',
    SMOKE_TIMEOUT_MS: '8000',
    SMOKE_ATRASO_ENDPOINTS_MS: '1500',
    SMOKE_ANEXO: '0',
    SMOKE_PAINEL_DUPLO: '0',
    SMOKE_PILL_MODELO: '0',
    ...envExtra,
  });
  try {
    return await new Promise((resolve) => {
      const filho = spawn(process.execPath, [path.join(__dirname, 'browser-smoke.cjs')], { env });
      let stdout = '';
      let stderr = '';
      filho.stdout.on('data', (d) => (stdout += d));
      filho.stderr.on('data', (d) => (stderr += d));
      filho.on('close', (codigo) => resolve({ codigo, stdout, stderr }));
    });
  } finally {
    servidor.close();
  }
}

/** A inconclusiva da 2b e a saída do processo: o gate do deploy lê só o código de saída. */
const CASOS_PROCESSO = [
  {
    nome: 'observador perdido nas duas tentativas, alvo 0.7.29: reprova',
    app: { recarga: 'sempre' },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /SMOKE: passagem corrida-novo-chat \(0\.7\.29\): inconclusiva duas vezes.*observador do pill sumiu/,
  },
  {
    nome: 'observador perdido só na 1ª tentativa, alvo 0.7.29: repete e passa',
    app: { recarga: 'uma' },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 0,
    stderr: /INCONCLUSIVA na 1ª tentativa, repetindo/,
    stdout: /ok \(.*corrida-novo-chat/,
  },
  {
    nome: 'observador perdido, alvo 0.7.28: só avisa, sem repetir',
    app: { recarga: 'sempre' },
    env: { SMOKE_VERSAO_ALVO: '0.7.28' },
    codigo: 0,
    stderr: /SMOKE aviso: passagem corrida-novo-chat INCONCLUSIVA — o observador do pill sumiu/,
    semStderr: /repetindo/,
  },
  {
    // #651: sem repetir e reprovar, um runner lento deixava a 2b sem medir para sempre.
    nome: 'endpoints antes do clique nas duas tentativas, alvo 0.7.29: repete e reprova',
    app: { navDepoisDosEndpoints: true },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /INCONCLUSIVA na 1ª tentativa, repetindo — \/api\/endpoints respondeu antes do clique[\s\S]*SMOKE: passagem corrida-novo-chat \(0\.7\.29\): inconclusiva duas vezes.*respondeu antes do clique/,
  },
  {
    nome: 'endpoints antes do clique, alvo 0.7.28: só avisa, sem repetir',
    app: { navDepoisDosEndpoints: true },
    env: { SMOKE_VERSAO_ALVO: '0.7.28' },
    codigo: 0,
    stderr:
      /SMOKE aviso: passagem corrida-novo-chat INCONCLUSIVA — \/api\/endpoints respondeu antes do clique/,
    semStderr: /repetindo|^SMOKE: /m,
  },
  {
    // #651: a ambiental da 2ª tentativa não absolve a inconclusiva do observador na 1ª.
    nome: 'observador perdido na 1ª e endpoints antes do clique na 2ª, alvo 0.7.29: reprova',
    app: { recarga: 'uma', ambientalDepoisDaRecarga: true },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /repetindo — o observador do pill sumiu[\s\S]*SMOKE: passagem corrida-novo-chat \(0\.7\.29\): inconclusiva duas vezes.*respondeu antes do clique/,
  },
  {
    // O P1 da Astra: a resposta chega entre o evento do clique e a volta do page.click, e a
    // caixa de texto monta sem modelo. O achado do observador não vira "ambiental".
    nome: 'endpoints respondem durante o clique e o pill abre a janela, alvo 0.7.29: reprova',
    app: { cliqueLentoMs: 3000, janelaMs: 150 },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /SMOKE: passagem corrida-novo-chat \(0\.7\.29\): .*montou com o pill em 'Select a model' antes do modelo chegar \(#625\)/,
    semStderr: /INCONCLUSIVA/,
  },
  {
    // Sem achado, a ordem do clique e da resposta fica indecidível: inconclusiva, não ambiental.
    nome: 'endpoints respondem durante o clique sem defeito, alvo 0.7.29: repete e reprova',
    app: { cliqueLentoMs: 3000 },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /repetindo — \/api\/endpoints respondeu durante o clique[\s\S]*inconclusiva duas vezes.*respondeu durante o clique/,
  },
  {
    // #651: o erro da espera do pill que não é o prazo não é defeito do #625.
    nome: 'leitura do pill rejeita na espera, alvo 0.7.28: inconclusiva, só avisa',
    app: { quebraLeitura: true },
    env: { SMOKE_VERSAO_ALVO: '0.7.28' },
    codigo: 0,
    stderr: /SMOKE aviso: passagem corrida-novo-chat INCONCLUSIVA — a leitura do pill falhou/,
    semStderr: /^SMOKE: /m,
  },
  {
    nome: 'leitura do pill rejeita nas duas tentativas, alvo 0.7.29: reprova',
    app: { quebraLeitura: true },
    env: { SMOKE_VERSAO_ALVO: '0.7.29' },
    codigo: 1,
    stderr:
      /SMOKE: passagem corrida-novo-chat \(0\.7\.29\): inconclusiva duas vezes.*a leitura do pill falhou/,
  },
];

async function provasProcesso() {
  const resultados = await Promise.all(CASOS_PROCESSO.map((caso) => rodaSmoke(caso.app, caso.env)));
  CASOS_PROCESSO.forEach((caso, i) => {
    const { codigo, stdout, stderr } = resultados[i];
    console.log(`\n[processo: ${caso.nome}]`);
    const c = (rotulo, ok) =>
      checa(`processo: ${caso.nome}`, rotulo, ok, `exit ${codigo}; stderr: ${stderr.trim()}`);
    c(`sai ${caso.codigo}`, codigo === caso.codigo);
    c('stderr esperado', caso.stderr.test(stderr));
    if (caso.stdout) {
      c('stdout esperado', caso.stdout.test(stdout));
    }
    if (caso.semStderr) {
      c(`stderr sem ${caso.semStderr}`, !caso.semStderr.test(stderr));
    }
  });
}

/** Quando a corrida do #625 reprova o alvo, e quando só avisa: [versão, reprova a caixa de
 *  texto ausente ou o pill preso, reprova a janela transitória do pill]. */
const VERSOES_CORRIDA = [
  ['', false, false],
  ['lixo', false, false],
  ['0.7.27', false, false],
  ['v0.7.27', false, false],
  ['0.6.99', false, false],
  ['0.7.28', true, false],
  ['v0.7.28', true, false],
  ['0.7.28-rc.1', true, false],
  ['0.7.29', true, true],
  ['v0.7.29', true, true],
  ['0.7.29-rc.1', true, true],
  ['0.7.30', true, true],
  ['0.8.0', true, true],
  ['1.0.0', true, true],
];

/** A SPA falsa dos sentinelas: composer que só habilita o envio com texto, a
 *  consulta (`agent_id`/`spec`) consumida da URL depois de um tick — ou nunca,
 *  com `?preso=1` —, e o envio levando a rota a /c/<uuid>. O servidor falso
 *  responde o turno em `/api/messages` só a partir da 2ª leitura (o laço tem de
 *  esperar) e guarda o que recebeu, para a prova conferir. */
const CONVERSA = '11111111-2222-3333-4444-555555555555';
const SPA_SENTINELA = `
<textarea id="prompt-textarea" oninput="document.querySelector('[data-testid=send-button]').disabled = !this.value"></textarea>
<button data-testid="send-button" disabled onclick="envia()">enviar</button>
<script>
  if (!location.search.includes('preso=1')) {
    setTimeout(() => history.replaceState(null, '', '/c/new'), 200);
  }
  function envia() {
    window.__enviado = document.getElementById('prompt-textarea').value;
    history.pushState(null, '', '/c/${CONVERSA}');
  }
</script>`;

async function provasSentinelas(browser) {
  const c = (rotulo, ok, detalhe) => checa('sentinelas', rotulo, ok, detalhe);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const visto = { leituras: 0, upload: null, auth: [] };
  let resposta = null;
  await page.route(`${ORIGEM}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    visto.auth.push(req.headers()['authorization'] ?? null);
    if (url.pathname.startsWith('/c/')) {
      return route.fulfill({ status: 200, contentType: 'text/html', body: SPA_SENTINELA });
    }
    if (url.pathname === '/api/files') {
      visto.upload = req.postData() ?? '';
      return route.fulfill(json({ file_id: 'f1' }));
    }
    if (url.pathname === '/api/agents/chat/active') {
      return route.fulfill(json({ activeJobIds: [] }));
    }
    if (url.pathname === '/api/lento') {
      return; // nunca responde: o timeout é do criarApi
    }
    if (url.pathname === `/api/messages/${CONVERSA}`) {
      visto.leituras++;
      const usuario = { messageId: 'u1', isCreatedByUser: true, text: 'pergunta' };
      return route.fulfill(json(visto.leituras < 2 ? [usuario] : [usuario, resposta]));
    }
    return route.fulfill(json({}, 404));
  });
  try {
    await page.goto(`${ORIGEM}/c/new`);
    const api = criarApi(page, () => 'Bearer prova');

    console.log('\n[sentinelas: fetch pela página]');
    const up = await api('POST', '/api/files', {
      multipart: {
        antes: { endpoint: 'OpenRouter', endpointType: '' },
        arquivo: { nome: 'sentinela.txt', conteudo: 'conteudo ZEBRA', tipo: 'text/plain' },
        depois: { file_id: 'f1', agent_id: 'agent_x', tool_resource: 'file_search' },
      },
    });
    c('upload respondeu 200', up.status === 200, JSON.stringify(up));
    c(
      'Bearer do getter no pedido',
      visto.auth.at(-1) === 'Bearer prova',
      String(visto.auth.at(-1)),
    );
    const ordem = ['"endpoint"', '"file"', '"file_id"', '"agent_id"', '"tool_resource"'].map(
      (campo) => (visto.upload ?? '').indexOf(`name=${campo}`),
    );
    c(
      'multipart na ordem do cliente (endpoint, arquivo, demais)',
      ordem.every((i, n) => i >= 0 && (n === 0 || i > ordem[n - 1])),
      JSON.stringify(ordem),
    );
    c('campo vazio não vai', !(visto.upload ?? '').includes('name="endpointType"'), 'foi');
    c('conteúdo do arquivo vai', (visto.upload ?? '').includes('conteudo ZEBRA'), 'não foi');
    const lento = await api('GET', '/api/lento', { timeoutMs: 300 });
    c(
      'pedido pendurado vira { erro }',
      /sem resposta em 300ms/.test(lento.erro ?? ''),
      JSON.stringify(lento),
    );

    const ctxTurno = {
      urlAlvo: ORIGEM,
      timeoutMs: 2000,
      prazoMs: 8000,
      // 3 s: a primeira chamada da página por page.route, num navegador frio,
      // pode passar de meio segundo — e aqui é só o prazo de ociosidade.
      t: { ...TEMPOS, ocioso: 3000, rota: 2000 },
    };

    console.log('\n[área da conversa: assinatura sem a barra lateral]');
    const FRASE = 'An error occurred while processing the request';
    await page.setContent(`
      <nav><a>${FRASE} (título antigo)</a></nav>
      <aside><a>${FRASE} (título antigo)</a></aside>
      <main><aside>${FRASE} (barra dentro do main)</aside><div data-testid="message-body">ok</div></main>`);
    c(
      'frase só na nav/aside (inclusive dentro do main) não conta',
      !(await textoDaConversa(page)).includes(FRASE),
      await textoDaConversa(page),
    );
    await page.setContent(`
      <aside><a>outra conversa</a></aside>
      <main><div data-testid="message-body">ok</div></main>
      <div role="alert">${FRASE}</div>`);
    c(
      'frase num toast/alerta fora do main conta',
      (await textoDaConversa(page)).includes(FRASE),
      await textoDaConversa(page),
    );
    await page.setContent(`
      <main>
        <div data-testid="message-body">ok</div>
        <div style="display:none">${FRASE}</div>
        <div hidden>${FRASE}</div>
        <div style="visibility:hidden">${FRASE}</div>
      </main>
      <div role="alert" style="display:none">${FRASE}</div>`);
    c(
      'frase OCULTA (display:none, hidden, visibility:hidden, toast fechado) não conta',
      !(await textoDaConversa(page)).includes(FRASE),
      await textoDaConversa(page),
    );
    await page.setContent(`
      <main><div data-testid="message-body">ok</div></main>
      <div role="status"><span>${FRASE}</span></div>`);
    c(
      'toast VISÍVEL com a frase conta',
      (await textoDaConversa(page)).includes(FRASE),
      await textoDaConversa(page),
    );
    await page.goto(`${ORIGEM}/c/new`);

    console.log('\n[sentinelas: turno pela UI]');
    resposta = {
      messageId: 'a1',
      parentMessageId: 'u1',
      isCreatedByUser: false,
      model: 'agent_x',
      content: [
        { type: 'tool_call', tool_call: { name: 'file_search', output: 'ZEBRA-QUARTZO-4172' } },
        { type: 'text', text: 'O código é ZEBRA-QUARTZO-4172.' },
      ],
    };
    const t1 = await conversar(page, api, {
      ...ctxTurno,
      consulta: 'agent_id=agent_x',
      pergunta: 'qual?',
    });
    c('turno fechado', t1.ok === true, JSON.stringify(t1));
    c('id da conversa pela rota', t1.conversaId === CONVERSA, String(t1.conversaId));
    c(
      'a pergunta foi DIGITADA no composer',
      (await page.evaluate(() => window.__enviado)) === 'qual?',
      'não',
    );
    c('esperou o turno (2+ leituras)', visto.leituras >= 2, String(visto.leituras));
    c('devolve a resposta salva', t1.resposta?.model === 'agent_x', JSON.stringify(t1.resposta));

    visto.leituras = 0;
    // O erro de provedor como o app o salva: fallback e o JSON tipado.
    resposta = {
      ...resposta,
      content: [
        {
          type: 'error',
          error:
            'The model provider could not complete this request.\n{"type":"upstream_model_error","status":429}',
        },
      ],
    };
    const t2 = await conversar(page, api, {
      ...ctxTurno,
      consulta: 'spec=barato',
      pergunta: 'OK?',
    });
    c('erro salvo vira falha', /salva como erro/.test(t2.falha ?? ''), JSON.stringify(t2));
    c(
      'e o 429 do provedor é rotulado provedor',
      classificarFalha(t2.erro) === 'provedor',
      String(t2.erro),
    );

    const t3 = await conversar(page, api, {
      ...ctxTurno,
      consulta: 'spec=x&preso=1',
      pergunta: 'OK?',
    });
    c(
      'consulta nunca consumida vira falha, não exceção',
      /a UI não levou/.test(t3.falha ?? ''),
      JSON.stringify(t3),
    );
  } finally {
    await ctx.close();
  }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-selftest-'));
  const arquivo = path.join(dir, 'anexo.txt');
  fs.writeFileSync(arquivo, `${DOCUMENTO}\n`, 'utf8');

  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });

  console.log('\n[veredito do turno salvo]');
  for (const t of TURNOS) {
    const r = vereditoDasMensagens(t.msgs, 'f1');
    const [tipo, re] = Object.entries(t.espera)[0];
    // `ok` confere o texto devolvido; os outros, a mensagem do próprio tipo.
    const valor = tipo === 'ok' && r.ok === true ? r.texto : r[tipo];
    checa(t.nome, `${tipo}`, typeof valor === 'string' && re.test(valor), JSON.stringify(r));
  }

  console.log('\n[leitura de /api/messages]');
  const MSGS_OK = JSON.stringify([USUARIO, RESPOSTA]);
  for (const [nome, leitura, tipo, re] of [
    ['rede falhou', { erro: 'sem resposta em 10000ms' }, 'pendente', /não completou/],
    ['401', { status: 401, corpo: '' }, 'falha', /401 — sensor sem autenticação/],
    ['403', { status: 403, corpo: '' }, 'falha', /403 — sensor sem autenticação/],
    ['404', { status: 404, corpo: '' }, 'pendente', /404/],
    ['502', { status: 502, corpo: '' }, 'pendente', /502/],
    ['400', { status: 400, corpo: '' }, 'falha', /respondeu 400/],
    ['200 ilegível', { status: 200, corpo: '<html>' }, 'falha', /ilegível/],
    ['200 com o turno', { status: 200, corpo: MSGS_OK }, 'ok', /Recebi o documento/],
  ]) {
    const r = vereditoDaLeitura(leitura, 'f1');
    const valor = tipo === 'ok' && r.ok === true ? r.texto : r[tipo];
    checa(`leitura ${nome}`, tipo, typeof valor === 'string' && re.test(valor), JSON.stringify(r));
  }

  console.log('\n[versão do alvo e a corrida do #625]');
  const duro = new Error('pill preso');
  const transitorio = Object.assign(new Error('janela'), { code: PILL_TRANSITORIO_625 });
  for (const [versao, reprovaDuro, reprovaTransitorio] of VERSOES_CORRIDA) {
    for (const [tipo, erro, reprova] of [
      ['caixa de texto/pill preso', duro, reprovaDuro],
      ['janela transitória', transitorio, reprovaTransitorio],
    ]) {
      const r = corridaReprova(versao, pisoDoDefeito625(erro));
      checa(
        `versão '${versao}', ${tipo}`,
        reprova ? 'reprova' : 'só avisa',
        r === reprova,
        `corridaReprova = ${r}`,
      );
    }
  }

  console.log('\n[marcador não-ASCII é recusado]');
  for (const m of ['conteúdo', 'MARCA—1', 'AÇÃO']) {
    let recusou = false;
    try {
      conferirUploadComoTexto(null, { timeoutMs: 1, marcador: m });
    } catch (e) {
      recusou = e instanceof TypeError;
    }
    checa(`marcador ${m}`, 'recusado', recusou, 'aceito');
  }

  try {
    for (const caso of CASOS) {
      console.log(`\n[${caso.nome}]`);
      await roda(browser, caso, arquivo);
    }
    await provasCorrida(browser);
    await provasProcesso();
    await provasSentinelas(browser);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('');
  if (falhas.length) {
    // Uma linha por falha, com o caso: o precheck descarta o stdout e mostra
    // só isto.
    console.error(`browser-smoke.selftest: ${falhas.length} FALHA(S)`);
    for (const f of falhas) {
      console.error(`  ${f}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `browser-smoke.selftest: todas as provas passaram (${CASOS.length} casos de navegador, ${TURNOS.length} de turno, 8 de leitura, 3 de marcador, ${CASOS_CORRIDA.length + 1} de corrida, ${CASOS_PROCESSO.length} de processo, ${VERSOES_CORRIDA.length * 2} de versão, sentinelas pela página).`,
  );
})().catch((e) => {
  console.error(`browser-smoke.selftest: erro de execução — ${e.message}`);
  process.exitCode = 2;
});
