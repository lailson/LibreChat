const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
const yaml = require('js-yaml');
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
// tx antigo (api/models/tx.js) virou fábrica em packages/data-schemas no merge
// 0.8.5; ~/models monta a fábrica com as deps injetadas — mesmo caminho do runtime.
const { getMultiplier, getCacheMultiplier } = require('~/models');
const { createModels, CANCEL_RATE } = require('@librechat/data-schemas');
const { silentExit, transactionInstant } = require('./helpers');
const connect = require('./connect');

const { Message, Transaction } = createModels(mongoose);

const USAGE =
  'Usage: node config/verify-model-routing.js <model> [--days=N] [--limit=N] [--config=PATH]';

/**
 * Exit-code contract — this is the gate a deploy script reads.
 *   0 HEALTHY    every inspected call routed and billed as the showcase promised.
 *   1 DIVERGENT  at least one routing or billing mismatch; fail the deploy gate.
 *   2 NO_DATA    no assistant messages in the window. Distinct from HEALTHY so a
 *                model that silently stopped generating traffic can't be waved
 *                through, and distinct from DIVERGENT so an idle model isn't
 *                reported as an incident.
 *   3 ERROR      bad arguments, or the model is missing from the tenant's
 *                showcase.
 *
 * A database connection failure exits 1, not 3: config/connect.js calls
 * process.exit(1) inside its own catch and never returns control here. Left
 * as-is rather than diverging from the bootstrap a dozen sibling scripts share.
 */
const EXIT = { HEALTHY: 0, DIVERGENT: 1, NO_DATA: 2, ERROR: 3 };

function parseArgs(argv) {
  const positional = [];
  let days = 7;
  let limit = 20;
  let configPath = '/app/librechat.yaml';

  for (const arg of argv) {
    if (arg.startsWith('--days=')) {
      const n = Math.floor(Number(arg.slice('--days='.length)));
      if (!Number.isFinite(n) || n <= 0) return null;
      days = n;
    } else if (arg.startsWith('--limit=')) {
      const n = Math.floor(Number(arg.slice('--limit='.length)));
      if (!Number.isFinite(n) || n <= 0) return null;
      limit = n;
    } else if (arg.startsWith('--config=')) {
      const value = arg.slice('--config='.length);
      if (!value) return null;
      configPath = value;
    } else if (arg.startsWith('--')) {
      return null;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 1) return null;
  return { model: positional[0], days, limit, configPath };
}

/**
 * Locates the tenant's promise for `modelName` in `modelSpecs.list`. The label
 * follows the same precedence LibreChat uses to populate `Message.sender`
 * (`preset.modelLabel` first, falling back to the spec entry's top-level
 * `label`) — production derives it via `getResponseSender`
 * (packages/data-provider/src/parsers.ts), called from
 * api/server/services/Endpoints/agents/initialize.js with `modelLabel` taken
 * from `model_parameters`, which is why matching on label works here.
 */
function loadExpectedSpec(configPath, modelName) {
  const raw = fs.readFileSync(configPath, 'utf8');
  const doc = yaml.load(raw);
  const list =
    doc && doc.modelSpecs && Array.isArray(doc.modelSpecs.list) ? doc.modelSpecs.list : [];
  const entry = list.find((item) => item && item.name === modelName);
  if (!entry) return null;

  const preset = entry.preset || {};
  const custom = (doc.endpoints && doc.endpoints.custom) || [];
  const customEndpoint = custom.find((e) => e && e.name === preset.endpoint);

  return {
    endpoint: preset.endpoint,
    model: preset.model,
    label: preset.modelLabel || entry.label,
    endpointTokenConfig: customEndpoint && customEndpoint.tokenConfig,
  };
}

/**
 * Derives the input token count production passed as `inputTokenCount` when
 * `txn` was billed. A prompt and its completion are billed off the *same*
 * count — the size of the prompt, never the completion — because the premium
 * tier is keyed on input size (api/models/spendTokens.js sets the completion's
 * `inputTokenCount` from the prompt's total, not from its own `rawAmount`).
 * The field is not persisted, so it is reconstructed from the sibling prompt.
 *
 * The sibling must match on `context`, not just `messageId`. One message can
 * carry several independently-billed pairs: a reasoning-capable model fires a
 * second spendTokens with only completionTokens under `context: 'reasoning'`
 * (api/server/controllers/agents/client.js), and an image tool bills its own
 * pair under `context: 'image_generation'`. Reaching across contexts would hand
 * the message's real prompt size to a transaction production billed at zero,
 * and on a premium-tiered model that reads as a mismatch — the exact false
 * positive this reconstruction exists to prevent.
 *
 * Returns undefined when no sibling prompt shares the context. Production
 * passes 0 there on the simple path and undefined on the structured one; both
 * fail `getPremiumRate`'s threshold check identically, since every threshold is
 * positive.
 * @returns {number|undefined}
 */
function promptInputCount(txn, msgTxns) {
  const promptTxn = msgTxns.find((t) => t.tokenType === 'prompt' && t.context === txn.context);
  if (!promptTxn) return undefined;

  if (
    promptTxn.inputTokens != null ||
    promptTxn.writeTokens != null ||
    promptTxn.readTokens != null
  ) {
    return (
      Math.abs(promptTxn.inputTokens || 0) +
      Math.abs(promptTxn.writeTokens || 0) +
      Math.abs(promptTxn.readTokens || 0)
    );
  }
  return Math.abs(promptTxn.rawAmount || 0);
}

/**
 * Reproduces the weighted cache-rate formula from `calculateStructuredTokenValue`
 * (api/models/Transaction.js:161-169): when a prompt transaction carries
 * separate input/write/read token counts, the billed rate is the token-weighted
 * average of the three multipliers, not a flat per-token rate. Falls back to the
 * plain input multiplier when there are no tokens to weight by.
 *
 * Two inputs decide which rate `getMultiplier` returns, and omitting either one
 * produces a confident wrong answer rather than an error:
 *
 * `inputTokenCount` (from `promptInputCount`) gates the premium tier — omit it
 * and `getPremiumRate` returns null, so a long-context call billed at the
 * premium rate reads as a mismatch.
 *
 * `endpointTokenConfig` is the per-model rate card a custom endpoint declares in
 * librechat.yaml. `getMultiplier` short-circuits on it and never consults
 * tx.js, so omit it and any model priced only by the endpoint falls through to
 * defaultRate. Observed on the LabsChat tenant: openrouter/auto billed 1.74/3.48
 * from the endpoint's own table. tx.js has a key for it now — 0.95526/1.91052, an
 * estimate — but the short-circuit is the point: while the endpoint declares a
 * tokenConfig, that key decides nothing, and a PARTIAL tokenConfig sends every
 * model it omits to defaultRate 6.00.
 */
function expectedPromptRate(txn, inputTokenCount, endpointTokenConfig) {
  const at = transactionInstant(txn);
  const inputMultiplier = getMultiplier({
    model: txn.model,
    tokenType: 'prompt',
    inputTokenCount,
    endpointTokenConfig,
    at,
  });
  const writeMultiplier =
    getCacheMultiplier({
      model: txn.model,
      cacheType: 'write',
      endpointTokenConfig,
      inputTokenCount,
      at,
    }) ?? inputMultiplier;
  const readMultiplier =
    getCacheMultiplier({
      model: txn.model,
      cacheType: 'read',
      endpointTokenConfig,
      inputTokenCount,
      at,
    }) ?? inputMultiplier;

  const inputTokens = Math.abs(txn.inputTokens || 0);
  const writeTokens = Math.abs(txn.writeTokens || 0);
  const readTokens = Math.abs(txn.readTokens || 0);
  const total = inputTokens + writeTokens + readTokens;

  if (total === 0) return Math.abs(inputMultiplier);
  return (
    (Math.abs(inputMultiplier * inputTokens) +
      Math.abs(writeMultiplier * writeTokens) +
      Math.abs(readMultiplier * readTokens)) /
    total
  );
}

function expectedCompletionRate(txn, inputTokenCount, endpointTokenConfig) {
  const multiplier = getMultiplier({
    model: txn.model,
    tokenType: 'completion',
    inputTokenCount,
    endpointTokenConfig,
    at: transactionInstant(txn),
  });
  return txn.context === 'incomplete' ? multiplier * CANCEL_RATE : multiplier;
}

/** @returns {number|null} null means "not verifiable", not a billing failure. */
function expectedRate(txn, inputTokenCount, endpointTokenConfig) {
  if (typeof txn.model !== 'string' || !txn.model) return null;
  if (txn.tokenType === 'completion') {
    return expectedCompletionRate(txn, inputTokenCount, endpointTokenConfig);
  }
  if (txn.tokenType === 'prompt') {
    return expectedPromptRate(txn, inputTokenCount, endpointTokenConfig);
  }
  return null;
}

function billingStatus(txn, inputTokenCount, endpointTokenConfig) {
  const expected = expectedRate(txn, inputTokenCount, endpointTokenConfig);
  if (expected === null) return { expected, status: 'NAO VERIFICAVEL' };
  const ok = Math.abs(expected - txn.rate) <= 1e-6;
  return { expected, status: ok ? 'OK' : 'DIVERGE' };
}

function formatUTC(date) {
  return new Date(date).toISOString().slice(0, 16).replace('T', ' ');
}

function fmtRate(rate) {
  return typeof rate === 'number' && Number.isFinite(rate) ? rate.toFixed(2) : 'N/A';
}

function renderTable(headers, rows) {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => String(row[i]).length)),
  );
  const renderRow = (cells) =>
    cells
      .map((cell, i) => String(cell).padEnd(widths[i]))
      .join('  ')
      .trimEnd();
  return [renderRow(headers), ...rows.map(renderRow)].join('\n');
}

function summarizeEndpoints(messages) {
  const counts = new Map();
  for (const msg of messages) {
    const key = msg.endpoint || '(none)';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([endpoint, count]) => `${endpoint} (${count})`)
    .join(', ');
}

async function main(args = process.argv, env = process.env) {
  return runWithTenantCli(env.LIBRECHAT_CLI_TENANT_ID, () => verifyModelRouting(args));
}

async function verifyModelRouting(args) {
  const parsed = parseArgs(args.slice(2));
  if (!parsed) {
    console.log(USAGE);
    silentExit(EXIT.ERROR);
  }
  const { model, days, limit, configPath } = parsed;

  await connect();

  let expected;
  try {
    expected = loadExpectedSpec(configPath, model);
  } catch (err) {
    console.log(`Error reading config at ${configPath}: ${err.message}`);
    silentExit(EXIT.ERROR);
  }

  if (!expected) {
    console.log(
      `Model "${model}" is not in this tenant's showcase (modelSpecs.list in ${configPath}).`,
    );
    silentExit(EXIT.ERROR);
  }
  if (!expected.endpoint || !expected.model) {
    console.log(
      `Model "${model}" showcase entry is missing preset.endpoint or preset.model in ${configPath}.`,
    );
    silentExit(EXIT.ERROR);
  }

  console.log(`Verificacao de roteamento e cobranca: ${model}`);
  console.log(
    `Vitrine promete: endpoint=${expected.endpoint}  model=${expected.model}  rotulo="${expected.label}"`,
  );
  console.log(`Janela: ${days} dias  -  limite: ${limit} chamadas`);
  console.log('');

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const messages = await Message.find(
    {
      isCreatedByUser: false,
      createdAt: { $gte: since },
      $or: [{ sender: expected.label }, { model: expected.model }],
    },
    'messageId conversationId model endpoint sender createdAt',
  )
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  if (!messages.length) {
    console.log(`Sem dados: nenhuma mensagem de assistente encontrada na janela de ${days} dias.`);
    console.log('');
    console.log('VEREDITO: SEM DADOS');
    silentExit(EXIT.NO_DATA);
  }

  const messageIds = messages.map((msg) => msg.messageId);
  const txns = await Transaction.find({
    messageId: { $in: messageIds },
    tokenType: { $in: ['prompt', 'completion'] },
  })
    .select(
      'messageId tokenType model context rate rawAmount inputTokens writeTokens readTokens createdAt',
    )
    .lean();

  const txnsByMessageId = new Map();
  for (const txn of txns) {
    const list = txnsByMessageId.get(txn.messageId) || [];
    list.push(txn);
    txnsByMessageId.set(txn.messageId, list);
  }

  const rows = [];
  const misrouted = [];
  let routingOKCount = 0;
  let billingOKCount = 0;
  let billingNotVerifiableCount = 0;
  let billingFailureCount = 0;
  let messagesWithoutBilling = 0;

  for (const msg of messages) {
    const routingOK = msg.endpoint === expected.endpoint && msg.model === expected.model;
    if (routingOK) routingOKCount++;

    const msgTxns = txnsByMessageId.get(msg.messageId) || [];
    if (!msgTxns.length) messagesWithoutBilling++;

    let allBillingOKForThisMessage = true;
    for (const txn of msgTxns) {
      const { expected: expectedTxnRate, status } = billingStatus(
        txn,
        promptInputCount(txn, msgTxns),
        expected.endpointTokenConfig,
      );
      if (status === 'OK') billingOKCount++;
      else if (status === 'NAO VERIFICAVEL') billingNotVerifiableCount++;
      else {
        billingFailureCount++;
        allBillingOKForThisMessage = false;
      }

      rows.push([
        formatUTC(msg.createdAt),
        msg.endpoint || '(none)',
        txn.model || '(none)',
        txn.tokenType,
        fmtRate(txn.rate),
        fmtRate(expectedTxnRate),
        routingOK ? 'OK' : 'DIVERGE',
        status,
      ]);
    }

    if (!msgTxns.length) {
      rows.push([
        formatUTC(msg.createdAt),
        msg.endpoint || '(none)',
        msg.model || '(none)',
        '(sem txn)',
        'N/A',
        'N/A',
        routingOK ? 'OK' : 'DIVERGE',
        'SEM DADOS',
      ]);
    }

    if (!routingOK) {
      misrouted.push({ msg, msgTxns, allBillingOKForThisMessage });
    }
  }

  const headers = [
    'Quando (UTC)',
    'Endpoint',
    'Modelo cobrado',
    'Tipo',
    'Taxa',
    'Esperado',
    'Rota',
    'Cobranca',
  ];
  console.log(renderTable(headers, rows));

  if (misrouted.length) {
    console.log('');
    console.log('CHAMADAS MAL ROTEADAS');
    for (const { msg, msgTxns, allBillingOKForThisMessage } of misrouted) {
      console.log(
        `  ${formatUTC(msg.createdAt)}  conversa ${msg.conversationId}  mensagem ${msg.messageId}`,
      );
      console.log(`    rotulo exibido   : ${msg.sender}`);
      console.log(`    vitrine prometia : ${expected.endpoint} / ${expected.model}`);
      console.log(`    foi para         : ${msg.endpoint} / ${msg.model}`);
      if (!msgTxns.length) {
        console.log('    cobranca         : sem dados de cobranca para esta chamada');
      } else if (allBillingOKForThisMessage) {
        console.log(
          `    cobranca         : correta para ${msg.model} - o problema nao e a tarifa, e que a chamada nunca chegou a ${expected.endpoint}`,
        );
      } else {
        console.log(
          `    cobranca         : tambem divergente da tarifa esperada para ${msg.model}`,
        );
      }
    }
  }

  console.log('');
  console.log('Resumo');
  console.log(`  chamadas inspecionadas : ${messages.length}`);
  console.log(`  roteamento OK          : ${routingOKCount} / ${messages.length}`);
  console.log(`  cobranca OK            : ${billingOKCount} / ${txns.length} transacoes`);
  if (billingNotVerifiableCount) {
    console.log(`  cobranca nao verificavel : ${billingNotVerifiableCount} transacoes`);
  }
  if (messagesWithoutBilling) {
    console.log(
      `  sem dados de cobranca   : ${messagesWithoutBilling} chamadas (nao conta como falha)`,
    );
  }
  console.log(`  endpoints observados   : ${summarizeEndpoints(messages)}`);
  console.log('');

  if (routingOKCount === messages.length && billingFailureCount === 0) {
    console.log('VEREDITO: SAUDAVEL');
    silentExit(EXIT.HEALTHY);
  }

  const routingFailures = messages.length - routingOKCount;
  if (routingFailures > 0 && billingFailureCount === 0) {
    console.log(
      `VEREDITO: DIVERGENTE - ${routingFailures} de ${messages.length} chamadas roteada para outro endpoint`,
    );
  } else if (routingFailures === 0 && billingFailureCount > 0) {
    console.log(
      `VEREDITO: DIVERGENTE - ${billingFailureCount} de ${txns.length} transacoes com cobranca incorreta`,
    );
  } else {
    console.log(
      `VEREDITO: DIVERGENTE - ${routingFailures} de ${messages.length} chamadas mal roteadas, ${billingFailureCount} de ${txns.length} transacoes com cobranca incorreta`,
    );
  }
  silentExit(EXIT.DIVERGENT);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(3);
  });
}
module.exports = { main };
