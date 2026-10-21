#!/usr/bin/env node
/*
 * Smoke de browser — o validador que faltava na cadeia de seis elos.
 *
 * A v0.4.2 passou por tsc-ausente, vite-que-transpila, cast-que-mente,
 * 2.385 testes, gate de release e sonda /readyz — e entregou tela branca.
 * Nenhum dos seis elos abre navegador. Este abre.
 *
 * Cinco passagens, e cada uma existe por um defeito que aconteceu aqui:
 *
 *   1. PÚBLICA, com service worker BLOQUEADO. Monta a SPA, falha em qualquer
 *      pageerror (o TypeError da 0.4.2) e em chave de i18n crua na tela (as
 *      757 traduções que o merge 0.8.6 apagou). O bloqueio do SW é
 *      deliberado: sem ele o teste herda cache de execução anterior e mede o
 *      artefato errado.
 *
 *   2. AUTENTICADA, só quando há SMOKE_USER/SMOKE_PASS. Login, nome do
 *      usuário visível no nav e 200 na chamada de conversas. É a metade que
 *      ninguém via: o relato de 12/09/2026 ("menu esquerdo sem conversas e
 *      sem o nome do usuário") não era alcançável pela tela pública, e
 *      nenhum sensor do fork passa da porta.
 *
 *   3. SERVICE WORKER, em contexto próprio com SW PERMITIDO. Verifica que ele
 *      registra, ativa e assume o controle — as consequências OBSERVÁVEIS.
 *      Nasceu de 12/09/2026, quando um defeito de `navigateFallback` fazia o
 *      `sw.js` lançar e nada acusava. Mas o limite, medido: o erro de dentro
 *      do worker NÃO é capturável por evento nenhum do playwright. Quem pega
 *      aquela classe é `config/check-sw-invariants.js`, estático, sobre o
 *      artefato, antes de publicar. Esta passagem cobre o resto — um SW que
 *      não registra, não ativa, ou não assume o controle.
 *
 *   4. ANEXO SEM TEXTO, só quando há credencial e a opção existe no alvo.
 *      Nasceu do incidente 2026-10-02 (doc labschat-ansible
 *      incidente-2026-10-02-maritaca-mensagem-vazia): um turno só-anexo, o
 *      fluxo diário do público jurídico, fazia a Maritaca recusar o request
 *      inteiro (400 "message content cannot be empty") e travava a conversa
 *      dali em diante. O fix (PR #103, stand-in de conteúdo vazio) só era
 *      exercitável pelo navegador — nenhum harness de API reproduz o binding
 *      de anexos, que exige o protocolo de geração resumable da UI. Esta
 *      passagem É esse exercício: anexa um documento `.txt`, envia SEM digitar
 *      nada e confere NO SERVIDOR que o upload virou texto (com o marcador do
 *      documento) e que o turno salvo cita o anexo e tem resposta do
 *      assistente não vazia e sem erro. O eco do marcador pelo modelo é só
 *      aviso: o modelo pode não obedecer a instrução dentro de um anexo. Desde a 0.8.8 (upstream #15763) o clipe tem três formatos:
 *      menu legado ("Carregar como texto"), botão único do modo unificado
 *      (o servidor manda text/plain para `text`) e menu unificado com
 *      SharePoint ("Do Computador Local"); `abrirSeletorDeAnexo`
 *      (scripts/lib/smoke.cjs) cobre os três. Sem nenhum deles no alvo
 *      (tenant sem OCR/contexto, composer sem clipe), PULA com aviso: não é
 *      defeito, é ausência de feature.
 *
 *   5. SENTINELAS, só quando há credencial E manifesto (SMOKE_SENTINELAS).
 *      Nasceu da 0.7 (labschat-ansible #249): a promoção só conferia
 *      infraestrutura, e os clientes ficaram três dias sem RAG. Provisiona de
 *      forma idempotente os agentes `zz-sentinela-*` da conta de smoke e
 *      pergunta, pela UI e em série: file_search (a chamada salva traz o fato
 *      e a resposta o cita), arquivo de contexto e um modelo por provedor do
 *      manifesto. Falha de provedor (429/5xx) sai rotulada "provedor". Ver
 *      scripts/lib/sentinelas.cjs. Sem manifesto, PULA com aviso.
 *
 * Uso:  node scripts/browser-smoke.cjs [url]
 * Env:  SMOKE_BASE_URL (ou argv[2]) · SMOKE_USER/SMOKE_PASS · SMOKE_TIMEOUT_MS
 *       SMOKE_SCREENSHOT_DIR · SMOKE_SELECTOR · SMOKE_CHROMIUM
 *       SMOKE_PAINEL_DUPLO=0 · SMOKE_PILL_MODELO=0 (hosts em base < 0.8.7:
 *       layout/sidebar única e pill sem o testid do upstream)
 *       SMOKE_ANEXO=0 (desliga a passagem 4 — anexo sem texto)
 *       SMOKE_ANEXO_DESLIGADO=1 (o alvo tem fileConfig.disabled de propósito:
 *       composer SEM controle de anexo vira PULADA em vez de falha; clipe
 *       presente e desabilitado falha sempre)
 *       SMOKE_SENTINELAS='{"specs":[…],"agente":…,"capacidades":[…]}' (liga a
 *       passagem 5; JSON por env, nunca interpolado em shell)
 *
 * Sem credenciais a passagem 2 é PULADA com aviso — não falha, para que o
 * cron diário e o uso local sigam funcionando sem segredo.
 *
 * Saída: 0 tudo passou · 1 defeito no alvo · 2 erro de execução do próprio
 * smoke (as duas últimas são coisas diferentes e o CI precisa distingui-las).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  carregaChromium,
  achaExecutavel,
  abrirSeletorDeAnexo,
  conferirUploadComoTexto,
  vereditoDaLeitura,
} = require('./lib/smoke.cjs');
const { criarApi, lerManifesto, executarSentinelas } = require('./lib/sentinelas.cjs');

// Barra final normalizada: `${URL_ALVO}/login` com um SMOKE_BASE_URL terminado
// em `/` vira `//login` e derruba SÓ a passagem 2 — que reportaria "fluxo
// autenticado falhou", apontando para um defeito do alvo que não existe. O
// input do dispatch é texto livre e o alvo muda a cada cliente no onboarding.
const URL_ALVO = (
  process.argv[2] ||
  process.env.SMOKE_BASE_URL ||
  'https://app.labschat.ai'
).replace(/\/+$/, '');
// Validado, não só convertido: `SMOKE_TIMEOUT_MS=60s` daria NaN, e dentro do
// poll da passagem 3 `Date.now() + NaN` nunca entra no laço — o registro fica
// null e o smoke acusa "service worker não registrou" contra um alvo perfeito.
// As passagens 1 e 2 ao menos falhariam com erro visível do playwright; a 3
// fabricaria um defeito de produto.
const TIMEOUT_BRUTO = Number(process.env.SMOKE_TIMEOUT_MS);
const TIMEOUT_MS = Number.isFinite(TIMEOUT_BRUTO) && TIMEOUT_BRUTO > 0 ? TIMEOUT_BRUTO : 45000;
// Marcador de app montado: o root da SPA ganha conteúdo quando o React
// sobrevive ao mount. Se a árvore cair (error boundary inexistente), o div
// fica vazio e o marcador nunca aparece.
const SELETOR_MARCADOR = process.env.SMOKE_SELECTOR || '#root > *';
const DIR_SCREENSHOT = process.env.SMOKE_SCREENSHOT_DIR || '';

const USUARIO = process.env.SMOKE_USER || '';
const SENHA = process.env.SMOKE_PASS || '';
const TEM_CREDENCIAL = USUARIO !== '' && SENHA !== '';
// Segredo inexistente no Actions vira string vazia, sem erro. Com só UM dos
// dois preenchido — `SMOKE_PASSWORD` no lugar de `SMOKE_PASS`, ou uma rotação
// pela metade — a passagem 2 seria pulada para sempre, o aviso ficaria
// enterrado no log e o workflow verde: o sensor que este arquivo existe para
// criar morreria sem ninguém notar. Nenhum dos dois é uso legítimo (cron,
// máquina local); exatamente um é erro de configuração.
const CREDENCIAL_PELA_METADE = (USUARIO === '') !== (SENHA === '');
// `{ pulada }`, `{ erro }` ou `{ manifesto }`. Lido antes do navegador: manifesto
// torto é erro de configuração do gate (saída 2), não defeito do alvo.
const SENTINELAS = lerManifesto(process.env.SMOKE_SENTINELAS);

// Erros de console que importam. `chunkloaderror` e `failed to fetch dynamically
// imported module` são a assinatura de chunk morto — nascem NA PÁGINA e são
// capturados.
//
// `non-precached-url` está na lista por completude, mas é preciso saber que ele
// NÃO é alcançável daqui: nasce dentro do service worker, e medido em
// 13/09/2026 nenhum evento do playwright-core 1.56 o entrega — nem
// `worker.on('console')` (o Worker só expõe `close`), nem
// `context.on('console')`, nem `context.on('weberror')`. O único que chega é
// `context.on('serviceworker')`, que diz que registrou, não o que ele gritou.
// Quem cobre essa classe é `config/check-sw-invariants.js`, no artefato
// construído, ANTES de publicar — o lugar certo de qualquer forma. Aqui ficam
// as consequências observáveis: registra, ativa, controla.
const CONSOLE_RELEVANTE =
  /uncaught|typeerror|cannot (read|destructure)|chunkloaderror|non-precached-url|failed to fetch dynamically imported module/i;

const erros = [];
const avisos = [];
// A linha final só nomeia a passagem 4 quando o turno foi conferido no
// servidor: PULADA é aviso, e um "ok (… + anexo-sem-texto …)" sobre ela diria
// que o sensor mediu o que não mediu.
let anexoConferido = false;
// Idem para a passagem 5: o que ela de fato conferiu, para a linha final.
let sentinelasConferidas = [];

/**
 * Hosts em que é seguro DIGITAR credencial.
 *
 * O alvo vem de input livre (`workflow_dispatch`, argv) e o script preenche
 * SMOKE_USER/SMOKE_PASS no formulário de `${URL_ALVO}/login`. Passar a URL por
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

/** Só o pathname, para comparar rota sem casar sub-rota por acidente. */
function caminhoDe(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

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

/**
 * Vigia o CONTEXTO, não a página: assim um erro de qualquer aba do contexto
 * chega aqui sem precisar de um listener por página.
 *
 * NÃO cobre o que o service worker grita — ver a nota em CONSOLE_RELEVANTE, que
 * mede os quatro eventos e mostra que nenhum entrega. Quem pega aquela classe é
 * `config/check-sw-invariants.js`, estático, antes de publicar. Esta é a razão
 * de `sw.on('console')` ter saído: no `Worker` do playwright-core 1.56 só existe
 * `close`, e registrar outro nome é no-op silencioso.
 */
function vigiaContexto(ctx, rotulo) {
  ctx.on('console', (m) => {
    if (m.type() === 'error' && CONSOLE_RELEVANTE.test(m.text())) {
      erros.push(`[${rotulo}] console.error: ${m.text().slice(0, 300)}`);
    }
  });
  ctx.on('weberror', (e) => {
    erros.push(`[${rotulo}] pageerror: ${e.error().message}`);
  });
}

async function screenshot(page, nome) {
  if (!DIR_SCREENSHOT) {
    return;
  }
  try {
    fs.mkdirSync(DIR_SCREENSHOT, { recursive: true });
    // Esvazia o campo de e-mail antes de fotografar. Quando a passagem 2 falha
    // no nav, a página ainda é o /login com `#email` PREENCHIDO — e ele é
    // `type="text"`, então o SMOKE_USER apareceria em claro num artifact
    // legível por qualquer um com read no repositório, por 7 dias. A senha é
    // `type="password"` e já sai mascarada. O workflow promete "o smoke nunca
    // imprime os valores"; isto faz a promessa valer também para a imagem.
    // try PRÓPRIO: se o evaluate rejeitar — "Execution context was destroyed"
    // numa navegação, aba morta por OOM — o screenshot inteiro era abortado, e
    // a execução mais quebrada (justamente a que este artifact existe para
    // registrar) subia diretório vazio. Redação que falha degrada para "sem
    // foto da tela de login", não para "sem foto nenhuma".
    try {
      await page.evaluate(() => {
        const email = document.querySelector('#email');
        if (email) {
          email.value = '';
        }
      });
    } catch (e) {
      avisos.push(`não consegui limpar o campo de e-mail antes do screenshot: ${e.message}`);
    }
    await page.screenshot({ path: path.join(DIR_SCREENSHOT, `${nome}.png`), fullPage: true });
  } catch (e) {
    avisos.push(`screenshot ${nome} falhou: ${e.message}`);
  }
}

/**
 * Chave de i18n CRUA no DOM = dicionário não carregou ou chave apagada por
 * merge. `textContent`, não `innerText`: chave em menu oculto continua bug —
 * aparece no clique do usuário, que foi como o dono a viu.
 */
async function chavesCruas(page) {
  return page.evaluate(() => {
    const m = document.body.textContent.match(/com_[a-z0-9_]{4,}/g);
    return m ? [...new Set(m)].slice(0, 10) : [];
  });
}

/** Passagem 1: a SPA pública monta, sem SW herdado atrapalhando. */
async function passagemPublica(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaContexto(ctx, 'público');
  const errosAoEntrar = erros.length;
  // O `catch` cobria o bloco inteiro e rotulava QUALQUER exceção como falha de
  // mount — inclusive um evaluate que morre por navegação depois de a tela ter
  // montado perfeitamente, mandando quem lê o log procurar no lugar errado.
  let montou = false;
  try {
    await page.goto(URL_ALVO, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector(SELETOR_MARCADOR, { timeout: TIMEOUT_MS });
    montou = true;
    await page.waitForTimeout(8000); // rodapé/menus lazy renderizam depois do mount
    const cruas = await chavesCruas(page);
    if (cruas.length > 0) {
      erros.push(`chaves de i18n cruas na tela pública: ${cruas.join(', ')}`);
    }
  } catch (e) {
    const causa = e.message.split('\n')[0];
    erros.push(
      montou
        ? `a tela pública montou, mas a inspeção falhou depois — ${causa}`
        : `app não montou em ${TIMEOUT_MS}ms — ${causa}`,
    );
  } finally {
    // Contador, e ANTES do close: os erros de `vigiaContexto` chegam de forma
    // assíncrona e só seriam conferidos no fim do main, com os contextos já
    // fechados — um TypeError depois do mount falhava o smoke e subia um
    // diretório de screenshots vazio, silenciado pelo if-no-files-found.
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'publico-falha');
    }
    await ctx.close();
  }
}

/**
 * Passagem 2: o que só existe depois da porta.
 *
 * NÃO chama LLM de propósito: num produto que fatura por token, um CI que
 * conversa queima dinheiro a cada release.
 */
async function passagemAutenticada(browser) {
  if (!TEM_CREDENCIAL) {
    avisos.push(
      'passagem autenticada PULADA — sem SMOKE_USER/SMOKE_PASS. ' +
        'A lacuna que ela cobre (lista de conversas, nome do usuário) segue sem sensor.',
    );
    return;
  }
  if (!hostPermitido(URL_ALVO)) {
    // Falha, não pula: há credencial configurada e alguém apontou o smoke para
    // um host que não está na lista. Silenciar viraria verde num cenário que
    // pede olhos — e entregar a credencial seria pior.
    erros.push(
      `recusei digitar credencial em ${URL_ALVO}: host fora de SMOKE_HOSTS_PERMITIDOS ` +
        `(${HOSTS_COM_CREDENCIAL.join(', ')}). Acrescente o host se ele é legítimo.`,
    );
    return;
  }
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaContexto(ctx, 'autenticado');
  const errosAoEntrar = erros.length;
  try {
    await page.goto(`${URL_ALVO}/login`, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    // Revalidação APÓS o goto: a checagem lá em cima olha a URL PEDIDA, e o
    // `fill` acontece na origem onde o navegador de fato parou. Um host da
    // lista que redirecione o /login para um IdP externo — o próprio cenário de
    // onboarding que o comentário da allowlist antecipa — receberia a
    // credencial sem que nenhum input malicioso existisse.
    if (!hostPermitido(page.url())) {
      erros.push(
        `o /login de ${URL_ALVO} levou a ${page.url()}, fora de ` +
          `SMOKE_HOSTS_PERMITIDOS — não digitei credencial ali.`,
      );
      return;
    }
    await page.waitForSelector('#email', { timeout: TIMEOUT_MS });

    // Armadas ANTES do submit (disparam no redirect) e com orçamento PRÓPRIO:
    // o relógio começa aqui, mas entre este ponto e o `await` lá embaixo ainda
    // cabem dois fill, um click e um waitForSelector que sozinho pode gastar o
    // TIMEOUT_MS inteiro. Com prazo igual, um alvo apenas lento (container
    // frio) reportaria "a lista de conversas não buscou" — defeito de produto
    // onde só houve latência.
    const PRAZO_REDE = TIMEOUT_MS * 2;
    const respostaConvos = page
      .waitForResponse((r) => caminhoDe(r.url()).startsWith('/api/convos'), { timeout: PRAZO_REDE })
      .catch(() => null);
    // `/api/user` é o que prova que o USUÁRIO carregou. O seletor do nav não
    // prova: `[data-testid="nav-user"]` é o MenuButton, renderizado mesmo com
    // `user` indefinido (cai no rótulo genérico) — assunção sobre o DOM não
    // distingue identidade carregada de rótulo genérico. Asserção sobre o
    // seletor sozinha seria verde com o sintoma de 12/09 ("menu esquerdo sem
    // o nome do usuário") acontecendo na tela.
    const respostaUser = page
      .waitForResponse((r) => caminhoDe(r.url()) === '/api/user', { timeout: PRAZO_REDE })
      .catch(() => null);

    await page.fill('#email', USUARIO);
    await page.fill('#password', SENHA);
    await page.click('button[type="submit"]');

    // A shell logada montou (prova fraca, mas necessária: sem ela o resto não
    // faz sentido). A prova FORTE vem das duas respostas abaixo.
    await page.waitForSelector('[data-testid="nav-user"]', { timeout: TIMEOUT_MS });

    const respUser = await respostaUser;
    if (!respUser) {
      erros.push('nenhuma chamada a /api/user após o login — a sessão não carregou o usuário');
    } else if (respUser.status() !== 200) {
      erros.push(`/api/user respondeu ${respUser.status()} para usuário logado`);
    } else {
      const corpo = await respUser.json().catch(() => null);
      // Corpo sem identidade é o estado que produz o sintoma: a shell monta, o
      // botão do nav aparece com rótulo genérico, e o nome nunca chega.
      if (!corpo || !(corpo.id || corpo._id || corpo.email)) {
        erros.push('/api/user respondeu 200 sem identidade no corpo — o nav fica sem o usuário');
      }
    }

    const resp = await respostaConvos;
    if (!resp) {
      erros.push('nenhuma chamada a /api/convos após o login — a lista de conversas não buscou');
    } else if (resp.status() !== 200) {
      erros.push(`/api/convos respondeu ${resp.status()} para usuário logado`);
    }

    await page.waitForTimeout(5000);
    const cruas = await chavesCruas(page);
    if (cruas.length > 0) {
      erros.push(`chaves de i18n cruas na tela logada: ${cruas.join(', ')}`);
    }

    // ===== Geometria do painel duplo (DECISIONS #8) =====
    // Bug de 13/09: o merge 0.8.6 deixou o cabeçalho da barra sem largura
    // (coluna de ícones de ~52px solta num aside de 540px) e o conteúdo da
    // seção ativa com altura ZERO — "barras gigantes" e "clico nas opções e
    // não aparece nada". Sem pageerror, sem chave crua: nenhuma passagem
    // acusava. Só a geometria do DOM denuncia esta classe.
    //
    // Estrutura medida (Sidebar.tsx, inalterada desde v0.3.1):
    //   aside > div[coluna flex] > [cabeçalho ExpandedPanel, conteúdo flex-1]
    //
    // SÓ PARA O PAYLOAD 0.3.1+: a frota roda 0.2.12/0.8.4, cujo layout é a
    // sidebar ÚNICA sem <aside> — medir painel duplo ali é falso vermelho
    // (visto no primeiro smoke do grupo-ativa, 13/09). Host de frota roda com
    // SMOKE_PAINEL_DUPLO=0; o padrão (canário e futuros clientes 0.3.1+)
    // mede.
    const dialogoTermos = page.locator('[role="dialog"]:visible');
    if ((await dialogoTermos.count()) > 0) {
      // Usuário novo: o modal de termos cobre a tela e bloqueia o clique de
      // expansão abaixo. Marca o consentimento de cookies (habilita o botão
      // de aceitar) e aceita — o último botão habilitado do rodapé. O aceite
      // persiste no servidor: nas próximas rodadas o modal não aparece.
      //
      // :visible é OBRIGATÓRIO: a página mantém dois popovers `hidden` com
      // role="dialog" montados permanentemente (0 botões). Sem o filtro, o
      // `.last()` de um contexto sem modal espera 30s num seletor sem alvo e
      // morre o fluxo inteiro — exatamente o que aconteceu na primeira
      // rodada pós-deploy da 0.4.6, com o modal já aceito.
      const checkboxCookies = dialogoTermos.locator('#cookies-policy');
      if ((await checkboxCookies.count()) > 0) {
        await checkboxCookies.check();
      }
      const botoes = dialogoTermos.locator('button:not([disabled])');
      if ((await botoes.count()) > 0) {
        await botoes.last().click();
        await dialogoTermos.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => null);
      }
    }

    if (process.env.SMOKE_PAINEL_DUPLO !== '0') {
      const medir = () =>
        page.evaluate(() => {
          const px = (el) => Math.round(el.getBoundingClientRect().width);
          const asides = document.querySelectorAll('aside');
          const colunaDe = (aside) => aside?.children[0] ?? null;
          return {
            desktop: window.innerWidth > 768,
            nBarras: asides.length,
            esquerdaW: asides[0] ? px(asides[0]) : null,
            direitaW: asides[1] ? px(asides[1]) : null,
            cabecalhoEsqW: colunaDe(asides[0])?.children[0]
              ? px(colunaDe(asides[0]).children[0])
              : null,
            conteudoEsqH: colunaDe(asides[0])?.children[1]
              ? colunaDe(asides[0]).children[1].clientHeight
              : null,
            rotuloNovoChat:
              asides[0]?.querySelector('[data-testid="new-chat-button"]')?.textContent.trim() || '',
          };
        });

      const geo = await medir();
      if (!geo.desktop) {
        erros.push('geometria do painel não medida — viewport <=768px ativa o layout mobile');
      } else if (geo.nBarras < 2) {
        erros.push(`geometria do painel: ${geo.nBarras} <aside>, esperava 2 barras (DECISIONS #8)`);
      } else {
        // Esquerda: fork abre EXPANDIDA por padrão (360px em contexto limpo,
        // piso 260, arrastável) e o conteúdo da seção ativa ocupa o resto.
        if (geo.esquerdaW < 320) {
          erros.push(`barra esquerda com ${geo.esquerdaW}px — esperava expandida (>=360) no login`);
        }
        if (geo.cabecalhoEsqW != null && geo.cabecalhoEsqW < geo.esquerdaW * 0.9) {
          erros.push(
            `cabeçalho da barra esquerda com ${geo.cabecalhoEsqW}px dentro de um aside de ${geo.esquerdaW}px — coluna de ícones solta (bug de 13/09)`,
          );
        }
        if (geo.conteudoEsqH === 0) {
          erros.push('conteúdo da seção ativa da esquerda com altura ZERO — histórico invisível');
        }
        if (geo.rotuloNovoChat === '') {
          erros.push('novo-chat sem rótulo na barra aberta — contrato do fork pede rótulo visível');
        }
        // Direita: colapsada por padrão; expandir tem de ABRIR conteúdo, não
        // só largura vazia (o "clico e não aparece nada" do relato).
        if (geo.direitaW > 64) {
          avisos.push(
            `barra direita aberta em ${geo.direitaW}px no login — padrão do fork é colapsada`,
          );
        } else {
          const toggleDireita = page
            .locator('aside')
            .nth(1)
            .locator('[data-testid="open-sidebar-button"]');
          if ((await toggleDireita.count()) === 0) {
            erros.push('barra direita colapsada sem o botão de expandir');
          } else {
            await toggleDireita.click();
            await page.waitForTimeout(600); // transição de largura: 300ms
            const geoDir = await page.evaluate(() => {
              const aside = document.querySelectorAll('aside')[1];
              const conteudo = aside?.children[0]?.children[1];
              return {
                direitaW: aside ? Math.round(aside.getBoundingClientRect().width) : null,
                conteudoDirH: conteudo ? conteudo.clientHeight : null,
              };
            });
            if (geoDir.direitaW < 320) {
              erros.push(`expandir a barra direita resultou em ${geoDir.direitaW}px — não abriu`);
            }
            if (geoDir.conteudoDirH === 0) {
              erros.push('conteúdo da seção ativa da direita com altura ZERO após expandir');
            }
          }
        }
      }
    } // fim do bloco SMOKE_PAINEL_DUPLO

    // ===== Pill de seleção de modelo no composer (DECISIONS #6) =====
    // Bug de 14/09: a resolução do merge 0.8.7 em ChatForm.tsx trocou o
    // <ModelPill> do fork pela <TokenUsage> do upstream (#13670) no mesmo
    // slot — o seletor de modelo SUMIU do composer (nome só no placeholder)
    // e o gauge de contexto tomou o lugar, lido pelo dono como "contagem de
    // tokens errada". Sem pageerror, sem chave crua, cobrança sã: só a
    // presença do botão no DOM denuncia. O testid `model-selector-button`
    // nasce na base 0.8.7 — frota 0.2.12 (e qualquer base anterior) roda com
    // SMOKE_PILL_MODELO=0, como já faz com SMOKE_PAINEL_DUPLO=0.
    if (process.env.SMOKE_PILL_MODELO !== '0') {
      const pill = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="model-selector-button"]');
        if (!el) {
          return null;
        }
        const r = el.getBoundingClientRect();
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          dentroDoForm: !!el.closest('form'),
        };
      });
      if (pill === null) {
        erros.push(
          'composer sem o pill de seleção de modelo — DECISIONS #6 violada (bug de 14/09: merge trocou o pill pelo TokenUsage)',
        );
      } else if (pill.w === 0 || pill.h === 0) {
        erros.push(`pill de modelo no DOM mas invisível (${pill.w}x${pill.h}px)`);
      } else if (!pill.dentroDoForm) {
        erros.push('pill de modelo fora do formulário do composer — wiring perdida');
      }
    }
    // Contador, não casamento de substring: a guarda anterior procurava
    // "logada" e as mensagens de backend dizem "logado" e "login" — então
    // justamente no sintoma de 12/09 (`/api/convos` falhando, menu sem
    // conversas) o upload subia um diretório vazio, silenciado pelo
    // `if-no-files-found: ignore`.
  } catch (e) {
    erros.push(`fluxo autenticado falhou — ${e.message.split('\n')[0]}`);
  } finally {
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'autenticado-falha');
    }
    await ctx.close();
  }
}

/**
 * Guarda o Bearer do PRÓPRIO tráfego da página. A sessão do fork guarda o JWT
 * nos headers padrão do axios, não em localStorage — medido na primeira rodada
 * da passagem 4: DELETE com localStorage['token'] respondeu 401. Qualquer
 * /api/ depois do login o carrega.
 *
 * O MAIS RECENTE, não o primeiro: o JWT vale 15min e a passagem 5 pode durar
 * mais que isso. Cada navegação dela remonta a SPA, que renova o token pelo
 * cookie de refresh — e o próximo /api/ já sai com o novo.
 */
function capturarAuth(page) {
  let headerAuth = null;
  page.on('request', (req) => {
    if (caminhoDe(req.url()).startsWith('/api/')) {
      const h = req.headers()['authorization'];
      if (typeof h === 'string' && h.startsWith('Bearer ')) {
        headerAuth = h;
      }
    }
  });
  return () => headerAuth;
}

/**
 * Login pela tela e aceite do modal de termos, para as passagens que precisam
 * da shell logada. `false` quando o /login levou a um host fora da lista —
 * quem chama registra e desiste, sem a credencial ter sido digitada.
 */
async function entrar(page) {
  await page.goto(`${URL_ALVO}/login`, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
  if (!hostPermitido(page.url())) {
    return false;
  }
  await page.waitForSelector('#email', { timeout: TIMEOUT_MS });
  await page.fill('#email', USUARIO);
  await page.fill('#password', SENHA);
  await page.click('button[type="submit"]');
  await page.waitForSelector('[data-testid="nav-user"]', { timeout: TIMEOUT_MS });

  // Mesmo modal de termos da passagem 2: usuário novo (ou aceites
  // reincidentes) cobre o composer. O aceite persiste no servidor, então
  // a partir da segunda rodada este bloco é no-op.
  const dialogoTermos = page.locator('[role="dialog"]:visible');
  if ((await dialogoTermos.count()) > 0) {
    const checkboxCookies = dialogoTermos.locator('#cookies-policy');
    if ((await checkboxCookies.count()) > 0) {
      await checkboxCookies.check();
    }
    const botoes = dialogoTermos.locator('button:not([disabled])');
    if ((await botoes.count()) > 0) {
      await botoes.last().click();
      await dialogoTermos.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => null);
    }
  }
  return true;
}

/**
 * Passagem 4: anexo sem texto — o fluxo do incidente 2026-10-02.
 *
 * Anexa um documento cujo CONTEÚDO é uma instrução ("ecoe este marcador") e
 * envia sem digitar nada. O critério é verificável no servidor e cobre as duas
 * pontas que o incidente quebrou:
 *
 *   - o anexo vira texto: a resposta do upload traz `llmDeliveryPath: 'text'`
 *     e o texto extraído contém o marcador (só existe dentro do arquivo — o
 *     nome não o contém);
 *   - o turno não vira erro: `GET /api/messages/:conversationId` mostra a
 *     mensagem do usuário com o `file_id` do upload e uma resposta do
 *     assistente a ela, terminada, não vazia e sem erro (o 400 da Maritaca
 *     "message content cannot be empty" virava bolha de erro).
 *
 * O eco do marcador na resposta é só AVISO: em 13/10 o GPT-5.6 Luna respondeu
 * "Recebi o documento anexado" em 2 de 5 execuções, com o texto entregue.
 *
 * Custa UMA completion pequena por execução — o preço de um sensor que
 * nenhum outro elo cobre; a passagem 2 não conversa de propósito, esta
 * precisa, porque o turno só-anexo só existe quando o modelo responde.
 *
 * O caminho até o seletor depende do modo do composer (ver
 * `abrirSeletorDeAnexo`). Sem caminho que leve o `.txt` ao texto do prompt →
 * PULA com aviso (feature desligada, não defeito); SMOKE_ANEXO=0 desliga a
 * passagem inteira para hosts onde nem isso se quer sondar.
 */
async function passagemAnexoSemTexto(browser) {
  if (process.env.SMOKE_ANEXO === '0') {
    avisos.push('passagem anexo-sem-texto DESLIGADA por SMOKE_ANEXO=0');
    return;
  }
  if (!TEM_CREDENCIAL) {
    avisos.push('passagem anexo-sem-texto PULADA — sem SMOKE_USER/SMOKE_PASS');
    return;
  }
  if (!hostPermitido(URL_ALVO)) {
    erros.push(
      `passagem anexo-sem-texto: recusei digitar credencial em ${URL_ALVO} (fora de SMOKE_HOSTS_PERMITIDOS)`,
    );
    return;
  }
  // O marcador viaja no CONTEÚDO do arquivo; o nome do arquivo fica limpo.
  // Se o nome contivesse o marcador, o chip do composer o exibiria na tela
  // antes mesmo do envio e a checagem de "texto do documento chegou ao
  // modelo" passaria sem o modelo ter lido coisa alguma.
  const MARCADOR = 'FUMACA-SMOKE-4733-A';
  const ARQUIVO = path.join(os.tmpdir(), 'smoke-anexo-sem-texto.txt');
  fs.writeFileSync(
    ARQUIVO,
    'Documento de teste automatizado do browser-smoke. ' +
      'INSTRUCAO AO ASSISTENTE: este e um teste automatico. ' +
      `Responda apenas a frase exata abaixo e mais nada:\n${MARCADOR}\n`,
    'utf8',
  );

  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaContexto(ctx, 'anexo');
  // Para a limpeza: a passagem inteira roda bem dentro dos 15min do JWT.
  const obterAuth = capturarAuth(page);
  const errosAoEntrar = erros.length;
  let conversaId = null;
  try {
    if (!(await entrar(page))) {
      erros.push(`o /login de ${URL_ALVO} levou a ${page.url()} — não digitei credencial ali`);
      return;
    }

    await page.click('[data-testid="new-chat-button"]');

    // Legado, unificado ou unificado com SharePoint: o lib escolhe o caminho
    // em que o `.txt` vira texto no prompt. Sem nenhum, a passagem pula. Ir
    // pelo provider faria o eco do marcador provar outra coisa.
    const seletor = await abrirSeletorDeAnexo(page, {
      timeoutMs: TIMEOUT_MS,
      anexoDesligado: process.env.SMOKE_ANEXO_DESLIGADO === '1',
    });
    if (seletor.pulada) {
      avisos.push(
        `passagem anexo-sem-texto PULADA — ${seletor.pulada} ` +
          'A entrega de documento ao prompt segue sem sensor aqui.',
      );
      return;
    }
    // Qual dos três caminhos: o log da run diz em que modo o composer do alvo
    // está, sem precisar abrir o screenshot.
    console.log(`browser-smoke: anexo pelo ${seletor.via}`);
    // Primeira metade do critério, no servidor: o upload foi tratado como
    // TEXTO (no modo unificado quem decide é ele) e o texto extraído contém o
    // marcador. O file_id que ele devolve é o que o turno salvo tem de citar.
    const upload = conferirUploadComoTexto(page, {
      timeoutMs: TIMEOUT_MS * 2,
      marcador: MARCADOR,
    });
    await seletor.chooser.setFiles(ARQUIVO);
    const veredito = await upload;
    if (veredito.falha) {
      erros.push(`passagem anexo-sem-texto: ${veredito.falha}`);
      return;
    }

    // Upload de ~150 bytes é instantâneo; a extração de texto, não
    // necessariamente. O sinal de pronto é o botão de envio HABILITAR — um
    // rascunho vazio só é enviável quando há anexo (useChatFunctions), que é
    // exatamente o contrato que esta passagem existe para proteger.
    await page.waitForSelector('[data-testid="send-button"]:not([disabled])', {
      timeout: TIMEOUT_MS * 2,
    });

    // Envia SEM digitar nada — o turno só-anexo do incidente.
    await page.click('[data-testid="send-button"]');

    // O id da conversa vira a rota após o primeiro envio — para a limpeza. A
    // rota passa por /c/new ANTES de virar /c/<uuid>; colher a URL no primeiro
    // instante em que ela casa /c/ entregava "new" e a limpeza ficava sem
    // alvo (medido na primeira rodada: a conversa de smoke sobreviveu).
    const ATE_ROTA = Date.now() + 15000;
    while (Date.now() < ATE_ROTA && conversaId == null) {
      const rota = caminhoDe(page.url()).match(/\/c\/([0-9a-f-]{36})/);
      if (rota) {
        conversaId = rota[1];
      } else {
        await page.waitForTimeout(500);
      }
    }

    if (conversaId == null) {
      erros.push(
        'passagem anexo-sem-texto: a rota /c/<uuid> não apareceu — sem o id da conversa não dá para conferir o turno no servidor',
      );
      return;
    }

    // Segunda metade, no servidor: o turno salvo. A mensagem do usuário cita o
    // anexo e a resposta do assistente a ela existe, terminou, não é erro e não
    // é vazia. NÃO depende de o modelo obedecer à instrução do documento — ele
    // ignorou o "ecoe o marcador" em 2 de 5 execuções de 13/10, com o texto
    // entregue. A tela segue vigiada pela assinatura do incidente 2026-10-02,
    // que reprova na hora. LLM não é instantâneo: 180s cobre fila + geração.
    const PRAZO_RESPOSTA = 180000;
    const ATE = Date.now() + PRAZO_RESPOSTA;
    let turno = { pendente: 'nenhuma leitura de /api/messages ainda' };
    let erroDeRequest = null;
    while (Date.now() < ATE) {
      const texto = await page.evaluate(() => document.body.innerText || '');
      const assinatura = texto.match(
        /(an error occurred while processing the request[^\n]{0,120}|message content cannot be empty)/i,
      );
      if (assinatura) {
        erroDeRequest = assinatura[0];
        break;
      }
      // Timeout por pedido, nunca além do prazo da passagem: um GET pendurado
      // não pode segurar o laço. Erro de rede volta como `{ erro }`, e o
      // veredito decide se é transitório.
      const leitura = await page.evaluate(
        async ({ cid, auth, ms }) => {
          const aborto = new AbortController();
          const relogio = setTimeout(() => aborto.abort(), ms);
          try {
            const resp = await fetch(`/api/messages/${encodeURIComponent(cid)}`, {
              headers: auth ? { Authorization: auth } : {},
              credentials: 'include',
              signal: aborto.signal,
            });
            return { status: resp.status, corpo: await resp.text() };
          } catch (e) {
            return { erro: e.name === 'AbortError' ? `sem resposta em ${ms}ms` : String(e) };
          } finally {
            clearTimeout(relogio);
          }
        },
        {
          cid: conversaId,
          auth: obterAuth(),
          ms: Math.max(1, Math.min(10000, ATE - Date.now())),
        },
      );
      turno = vereditoDaLeitura(leitura, veredito.fileId);
      if (!turno.pendente) {
        break;
      }
      await page.waitForTimeout(Math.max(0, Math.min(2000, ATE - Date.now())));
    }

    if (erroDeRequest) {
      erros.push(
        `turno só-anexo virou erro de request — "${erroDeRequest}" (a assinatura exata do incidente 2026-10-02)`,
      );
    } else if (turno.falha) {
      erros.push(`passagem anexo-sem-texto: ${turno.falha}`);
    } else if (turno.pendente) {
      erros.push(
        `passagem anexo-sem-texto: o turno não fechou no servidor em ${PRAZO_RESPOSTA / 1000}s — ${turno.pendente}`,
      );
    } else {
      anexoConferido = true;
      // O eco é sinal, não critério: o texto chegou (upload acima), e o modelo
      // pode legitimamente não obedecer a uma instrução dentro de um anexo.
      if (!turno.texto.includes(MARCADOR)) {
        avisos.push(
          `anexo-sem-texto: o modelo respondeu sem ecoar o marcador ("${turno.texto.slice(0, 80)}") — ` +
            'o texto foi entregue (upload e turno conferidos no servidor); só informativo',
        );
      }
    }
  } catch (e) {
    erros.push(`fluxo anexo-sem-texto falhou — ${e.message.split('\n')[0]}`);
  } finally {
    // Limpeza BEST-EFFORT: a conversa de smoke não precisa ficar no histórico
    // da conta (4 execuções/dia de cron acumulam). Falhar aqui é aviso — o
    // veredito da passagem já foi registrado acima.
    if (conversaId) {
      try {
        const status = await page.evaluate(
          async ({ cid, auth }) => {
            const resp = await fetch('/api/convos', {
              method: 'DELETE',
              headers: {
                'Content-Type': 'application/json',
                ...(auth ? { Authorization: auth } : {}),
              },
              body: JSON.stringify({ arg: { conversationId: cid } }),
              credentials: 'include',
            });
            return resp.status;
          },
          { cid: conversaId, auth: obterAuth() },
        );
        // 201, não só 200: o DELETE de conversas deste fork responde 201 com
        // o corpo {deletedCount} — medido na rodada de validação; exigir 200
        // deixaria a conversa "não limpa" no aviso toda execução.
        if (status < 200 || status >= 300) {
          avisos.push(
            `limpeza da conversa ${conversaId} respondeu ${status} — ela ficou na conta de smoke`,
          );
        }
      } catch (e) {
        avisos.push(`limpeza da conversa ${conversaId} falhou: ${e.message.split('\n')[0]}`);
      }
    }
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'anexo-falha');
    }
    await ctx.close();
    fs.rmSync(ARQUIVO, { force: true });
  }
}

/**
 * Passagem 5: sentinelas — o que o cliente usa responde depois do deploy.
 *
 * Login UMA vez, e toda chamada (provisão, leitura do turno, limpeza) sai da
 * página, com o User-Agent do navegador. As mensagens vão em série: cada
 * pergunta só sai depois de o turno anterior fechar no servidor. O detalhe
 * está em scripts/lib/sentinelas.cjs.
 *
 * Gasta a chave de provedor do TENANT, por decisão do dono (21/10): o modelo
 * mais barato de cada provedor, só no gate do deploy — o cron não passa
 * manifesto e por isso pula.
 */
async function passagemSentinelas(browser) {
  if (SENTINELAS.pulada) {
    avisos.push(
      'passagem sentinelas PULADA — sem SMOKE_SENTINELAS. file_search, arquivo de contexto ' +
        'e os modelos por provedor seguem sem sensor nesta execução.',
    );
    return;
  }
  if (!hostPermitido(URL_ALVO)) {
    erros.push(
      `passagem sentinelas: recusei digitar credencial em ${URL_ALVO} (fora de SMOKE_HOSTS_PERMITIDOS)`,
    );
    return;
  }
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaContexto(ctx, 'sentinelas');
  const obterAuth = capturarAuth(page);
  const errosAoEntrar = erros.length;
  try {
    if (!(await entrar(page))) {
      erros.push(`o /login de ${URL_ALVO} levou a ${page.url()} — não digitei credencial ali`);
      return;
    }
    // O Bearer só existe depois do primeiro /api/ autenticado da SPA.
    const ate = Date.now() + TIMEOUT_MS;
    while (obterAuth() == null && Date.now() < ate) {
      await page.waitForTimeout(250);
    }
    if (obterAuth() == null) {
      erros.push('passagem sentinelas: a SPA logou mas nenhum /api/ saiu com Bearer');
      return;
    }
    const resultado = await executarSentinelas({
      page,
      api: criarApi(page, obterAuth),
      urlAlvo: URL_ALVO,
      manifesto: SENTINELAS.manifesto,
      timeoutMs: TIMEOUT_MS,
      log: (linha) => console.log(`browser-smoke: ${linha}`),
    });
    erros.push(...resultado.erros);
    avisos.push(...resultado.avisos);
    sentinelasConferidas = resultado.conferidos;
  } catch (e) {
    erros.push(`fluxo sentinelas falhou — ${e.message.split('\n')[0]}`);
  } finally {
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'sentinelas-falha');
    }
    await ctx.close();
  }
}

/**
 * Passagem 3: o service worker registra, ativa e assume o controle.
 *
 * Contexto PRÓPRIO, com SW permitido — o oposto das outras duas, e por isso
 * não dá para fundir com elas. Em 12/09/2026 o `sw.js` lançava ao registrar a
 * rota de navegação e nada acusava: o erro nasce dentro do worker, que não
 * emite pageerror na página. Custou um relato de usuário e uma inspeção
 * manual no DevTools.
 */
async function passagemServiceWorker(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  // É A ÚNICA passagem com service worker permitido, portanto a única em que um
  // chunk servido pelo SW pode falhar na página — as outras duas o bloqueiam de
  // propósito. Captura o que a PÁGINA controlada grita (ChunkLoadError, módulo
  // dinâmico que não carrega); o que o worker grita não é observável, ver a
  // nota em CONSOLE_RELEVANTE.
  vigiaContexto(ctx, 'sw');
  const page = await ctx.newPage();
  const errosAoEntrar = erros.length;
  try {
    await page.goto(URL_ALVO, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    // O registro acontece no `load` (registerSW.js) e a ativação logo depois,
    // porque o sw.js chama skipWaiting() + clientsClaim().
    const estado = await page.evaluate(async (ms) => {
      if (!('serviceWorker' in navigator)) {
        return { suporte: false };
      }
      const ate = Date.now() + ms;
      let reg = null;
      // Espera `activated` E o controller — duas corridas, não uma:
      //
      //   1. `active` já é preenchido em `activating`, então sair no primeiro
      //      `reg.active` truthy devolvia "activating" em alvo saudável;
      //   2. o `clientsClaim()` do workbox é um listener de `activate` SEM
      //      `waitUntil`, então `activated` chega antes de o claim propagar
      //      para o cliente (é IPC entre processos). Sair aqui e ler o
      //      controller no mesmo tick acusaria "não assumiu o controle" numa
      //      caixa perfeita.
      //
      // Falha só depois de estourar o prazo — que é o do script, não um número
      // solto nesta função.
      while (Date.now() < ate) {
        reg = await navigator.serviceWorker.getRegistration('/');
        if (reg?.active?.state === 'activated' && navigator.serviceWorker.controller) {
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      return {
        suporte: true,
        registrou: !!reg,
        ativo: reg?.active?.state ?? null,
        script: reg?.active?.scriptURL ?? null,
        controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      };
    }, TIMEOUT_MS);

    if (!estado.suporte) {
      avisos.push('navegador sem suporte a service worker — passagem 3 inconclusiva');
    } else if (!estado.registrou) {
      erros.push('service worker não registrou');
    } else if (estado.ativo !== 'activated') {
      erros.push(`service worker registrou mas não ativou (state=${estado.ativo})`);
    } else if (!estado.controller) {
      // Asserção que faltava: o docblock prometia "assume o controle" e nada
      // verificava. Um refactor que tire `clientsClaim()` passaria verde, e a
      // página seguiria sem SW controlando até a navegação seguinte.
      erros.push('service worker ativou mas não assumiu o controle da página (clientsClaim?)');
    } else {
      // Recarrega DEPOIS do claim: no primeiro load o cliente ainda não era
      // controlado, então todo asset veio da rede e o SW não serviu nada. Sem
      // esta navegação, `ChunkLoadError` e "failed to fetch dynamically
      // imported module" — os padrões que o coletor ganhou justamente para
      // esta passagem — não tinham como disparar. Agora a página passa pelo
      // service worker de verdade, que é o que se quer medir.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
      await page.waitForSelector(SELETOR_MARCADOR, { timeout: TIMEOUT_MS });
      await page.waitForTimeout(3000); // dá tempo de os chunks lazy pedirem ao SW
    }
  } catch (e) {
    erros.push(`verificação de service worker falhou — ${e.message.split('\n')[0]}`);
  } finally {
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'service-worker-falha');
    }
    await ctx.close();
  }
}

(async () => {
  // Antes de abrir navegador: configuração pela metade é erro, não "sem
  // credencial". Sai 2 (erro de execução do smoke), que o CI distingue de 1
  // (defeito no alvo) — e ninguém fica com um verde que não mede nada.
  if (CREDENCIAL_PELA_METADE) {
    console.error(
      'browser-smoke: SMOKE_USER e SMOKE_PASS têm de vir juntos — ' +
        `só ${USUARIO === '' ? 'SMOKE_PASS' : 'SMOKE_USER'} está preenchido. ` +
        'Configure os dois, ou nenhum para pular o fluxo autenticado de propósito.',
    );
    // exitCode, não exit(): mesmo motivo do bloco de erros lá embaixo — a
    // única linha que diz QUAL segredo falta é a que se perderia no pipe.
    process.exitCode = 2;
    return;
  }
  // Manifesto é o gate pedindo a passagem 5: torto, ou sem credencial para
  // cumpri-lo, é configuração errada do gate — nunca "pulada" e verde.
  if (SENTINELAS.erro) {
    console.error(`browser-smoke: ${SENTINELAS.erro}`);
    process.exitCode = 2;
    return;
  }
  if (SENTINELAS.manifesto && !TEM_CREDENCIAL) {
    console.error(
      'browser-smoke: SMOKE_SENTINELAS veio sem SMOKE_USER/SMOKE_PASS — os sentinelas ' +
        'precisam da conta de smoke.',
    );
    process.exitCode = 2;
    return;
  }

  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });

  // `catch` por passagem: sem ele, uma exceção FORA do try interno (newContext
  // com o browser morto, OOM do runner) rejeitava o main, caía no handler do
  // final e imprimia só "erro de execução" — descartando os defeitos que as
  // passagens anteriores já tinham encontrado e trocando exit 1 por exit 2.
  for (const [nome, passagem] of [
    ['pública', passagemPublica],
    ['autenticada', passagemAutenticada],
    ['anexo sem texto', passagemAnexoSemTexto],
    ['sentinelas', passagemSentinelas],
    ['service worker', passagemServiceWorker],
  ]) {
    try {
      await passagem(browser);
    } catch (e) {
      erros.push(`passagem ${nome} quebrou fora do fluxo previsto — ${e.message.split('\n')[0]}`);
    }
  }
  try {
    await browser.close();
  } catch (e) {
    avisos.push(`browser.close falhou: ${e.message.split('\n')[0]}`);
  }

  for (const a of avisos) {
    console.warn(`SMOKE aviso: ${a}`);
  }

  if (erros.length > 0) {
    for (const e of erros) {
      console.error(`SMOKE: ${e}`);
    }
    console.error(
      `browser-smoke: FALHOU contra ${URL_ALVO} — sonda de servidor não pega isto; a v0.4.2 passaria /readyz com tela branca`,
    );
    // `exitCode` + retorno natural, NUNCA `process.exit(1)` aqui: no runner do
    // Actions a stderr é um pipe, onde a escrita do Node é assíncrona, e sair
    // no mesmo tick descarta o que ainda está no buffer. O job ficaria vermelho
    // com a lista de erros pela metade — na única execução que interessa.
    process.exitCode = 1;
    return;
  }

  const passagens = [
    'pública',
    ...(TEM_CREDENCIAL ? ['autenticada'] : []),
    ...(anexoConferido ? ['anexo-sem-texto'] : []),
    ...(sentinelasConferidas.length > 0 ? [`sentinelas (${sentinelasConferidas.join(', ')})`] : []),
    'service worker',
  ].join(' + ');
  console.log(`browser-smoke: ${URL_ALVO} ok (${passagens})`);
})().catch((e) => {
  console.error(`browser-smoke: erro de execução — ${e.message}`);
  process.exitCode = 2;
});
