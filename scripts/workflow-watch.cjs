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
 * A sequência é contada por TÍTULO da run (`display_title`), não só por
 * workflow. Quase todo workflow tem um título só (o nome), e nada muda para
 * ele. O browser-smoke põe o cron no título (`run-name`), um por alvo: lab e
 * produção alternam no mesmo dia, e contadas juntas uma quebra só do lab era
 * zerada pela produção verde e nunca acendia. Esses grupos por alvo usam
 * STREAK_ALVO (1): é uma run por alvo por dia, e esperar a segunda falha
 * seria esperar um dia a mais. As runs de antes do `run-name` (título = nome
 * do workflow, alvos misturados) saem da conta assim que existe um grupo por
 * alvo.
 *
 * Atraso efetivo do alerta do smoke: os crons são 09:07 (prod) e 09:37 (lab)
 * UTC e este vigia roda às 10:17, então uma falha no horário acende ~40-70 min
 * depois. Se o GitHub atrasar o cron do smoke para depois das 10:17 (já medido
 * até 4 h), a falha só entra na varredura do dia seguinte: ~25 h. O email de
 * Actions failure do próprio smoke continua sendo o aviso imediato.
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
const STREAK_ALVO = Number(process.env.STREAK_ALVO || 1);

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
    const grupos = new Map();
    for (const r of agendadas) {
      const titulo = r.display_title || w.name;
      grupos.set(titulo, [...(grupos.get(titulo) ?? []), r]);
    }
    // Grupo legado (título = nome) sai quando já há grupos por alvo.
    if (grupos.size > 1) {
      grupos.delete(w.name);
    }
    for (const [titulo, doGrupo] of grupos) {
      const porAlvo = titulo !== w.name;
      const minimo = porAlvo ? STREAK_ALVO : MIM;
      let sequencia = 0;
      for (const r of doGrupo) {
        if (r.conclusion === 'failure') {
          sequencia++;
        } else {
          break;
        }
      }
      const quando = doGrupo[0].run_started_at.slice(0, 10);
      if (sequencia >= minimo) {
        erros.push(
          `${titulo}: ${sequencia} falha(s) agendada(s) consecutiva(s), última em ${quando}`,
        );
      } else if (sequencia > 0) {
        avisos.push(`${titulo}: última agendada falhou (${quando}), streak ${sequencia}`);
      }
    }
  }
  // --- main vermelha parada: o elo que faltava na cadeia do v0.4.0 -------
  // Dois PRs foram mergeados com a CI vermelha e ninguém olhou por horas.
  // Vermelho RECENTE é normal (run em andamento corrige); vermelho PARADO
  // por > MIN_VERDE_MIN é "main quebrada e ninguém sabendo" — erro que acorda.
  // Roda ANTES do veredito: o report/exit precisa ver estes erros também.
  const MIN_VERDE_MIN = Number(process.env.MIN_VERDE_MIN || 60);
  const branchRuns = await getJSON(
    `https://api.github.com/repos/${REPO}/actions/runs?branch=main&per_page=5`,
  );
  const ultimas = branchRuns.workflow_runs
    .filter((r) => r.name === 'labschat-ci' && r.status === 'completed')
    .sort((a, b) => new Date(b.run_started_at) - new Date(a.run_started_at));
  if (ultimas.length > 0 && ultimas[0].conclusion === 'failure') {
    const paradaMin = Math.floor((Date.now() - new Date(ultimas[0].updated_at).getTime()) / 60000);
    if (paradaMin >= MIN_VERDE_MIN) {
      erros.push(
        `main VERMELHA e parada há ${paradaMin} min (run ${ultimas[0].id}, commit ${ultimas[0].head_sha?.slice(0, 9)}) — o modo exato como a v0.4.0 queimou`,
      );
    } else {
      avisos.push(`main vermelha há ${paradaMin} min (< ${MIN_VERDE_MIN}): correção em andamento?`);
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
    `workflow-watch: ${ativos.length} workflow(s) ativo(s), nenhum com >= ${MIM} falhas agendadas consecutivas na janela de ${DAYS}d; main ${ultimas.length > 0 && ultimas[0].conclusion === 'failure' ? 'VERMELHA' : 'verde/sem runs'}`,
  );
})().catch((e) => {
  console.error(`workflow-watch: falhou ao consultar a API — ${e.message}`);
  process.exit(2);
});
