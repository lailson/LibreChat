#!/usr/bin/env node
/*
 * Vigia dos workflows agendados — quem vigia os vigias.
 *
 * Cinco rodadas de revisão apontaram o mesmo padrão por ângulos diferentes:
 * três dos quatro mecanismos mortos (mirror, lint local, verify-model-routing
 * contra a árvore nova) eram workflows ou caminhos que ninguém executava, e
 * NADA avisava quando falhavam — o mirror falhou em silêncio de 24/08 a 12/09.
 * O pricing-watch resolveu isso para UM workflow; este resolve para TODOS.
 *
 * Regra: ≥ STREAK falhas CONSECUTIVAS de runs AGENDADAS de um workflow ativo,
 * na janela de DAYS, acende vermelho nomeando o workflow. Com STREAK=2, o
 * mirror teria sido pego em 31/08 (24 e 31 em sequência) — doze dias antes
 * da descoberta real.
 *
 * Regresso honesto: este vigia também é agendado, e não pode reportar a
 * própria falha crônica (se ele mesmo quebrar sempre, ninguém dele vermelho
 * além do badge). A última linha para ESTE arquivo é o email de Actions
 * failure do GitHub — o dono precisa conferir uma vez se a conta que recebe
 * avisos tem "Actions failures" habilitado (Settings → Notifications).
 */
const REPO = process.env.REPO || 'TheCapybaraLabs/labschat';
const TOKEN = process.env.GITHUB_TOKEN;
const DAYS = Number(process.env.DAYS || 14);
const STREAK = Number(process.env.STREAK || 2);
const MIM = STREAK; // o próprio vigia entra na varredura: nada de exceções

if (!TOKEN) {
  console.error('GITHUB_TOKEN ausente — sem ele não há como ler as runs');
  process.exit(2);
}

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};
const desde = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);

async function getJSON(url) {
  const r = await fetch(url, { headers });
  if (!r.ok) {
    throw new Error(`${url} → ${r.status}`);
  }
  return r.json();
}

(async () => {
  const erros = [];
  const avisos = [];
  const wfs = await getJSON(`https://api.github.com/repos/${REPO}/actions/workflows?per_page=100`);
  const ativos = wfs.workflows.filter((w) => w.state === 'active');
  for (const w of ativos) {
    // Só workflows com runs AGENDADAS importam aqui: dispatch é alguém testando,
    // push é a CI coberta pelos próprios gates. O que morre em silêncio é o cron.
    const runs = await getJSON(
      `https://api.github.com/repos/${REPO}/actions/workflows/${w.id}/runs?event=schedule&created=>=${desde}&per_page=50`,
    );
    const agendadas = runs.workflow_runs
      .filter((r) => r.status === 'completed')
      .sort((a, b) => new Date(b.run_started_at) - new Date(a.run_started_at));
    if (agendadas.length === 0) {
      continue;
    }
    let sequencia = 0;
    for (const r of agendadas) {
      if (r.conclusion === 'failure') {
        sequencia++;
      } else {
        break;
      }
    }
    const ultima = agendadas[0];
    const quando = ultima.run_started_at.slice(0, 10);
    if (sequencia >= MIM) {
      erros.push(
        `${w.name}: ${sequencia} falha(s) agendada(s) consecutiva(s), última em ${quando}`,
      );
    } else if (sequencia > 0) {
      avisos.push(`${w.name}: última agendada falhou (${quando}), streak ${sequencia}`);
    }
  }
  for (const a of avisos) {
    console.warn(`AVISO: ${a}`);
  }
  if (erros.length > 0) {
    for (const e of erros) {
      console.error(`CRÔNICO: ${e}`);
    }
    process.exit(1);
  }
  console.log(
    `workflow-watch: ${ativos.length} workflow(s) ativo(s), nenhum com >= ${MIM} falhas agendadas consecutivas na janela de ${DAYS}d`,
  );
})().catch((e) => {
  console.error(`workflow-watch: falhou ao consultar a API — ${e.message}`);
  process.exit(2);
});
