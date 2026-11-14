const path = require('path');
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
const { datedTokenValues, createModels } = require('@librechat/data-schemas');
const { Transaction, User } = createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
// tx antigo (api/models/tx.js) virou fábrica em packages/data-schemas no merge
// 0.8.5; ~/models monta a fábrica com as deps injetadas — mesmo caminho do runtime.
const { getMultiplier, getCacheMultiplier } = require('~/models');
const { silentExit } = require('./helpers');
const connect = require('./connect');

const DAYS = Number(process.env.DAYS || 30);
const creditsToUSD = (c) => (Number(c) * 1e-6).toFixed(4);

const printSection = (title) => {
  console.purple('-----------------------------');
  console.purple(title);
  console.purple('-----------------------------');
};

// Recompute cost from the stored raw token counts at CURRENT tx.js rates rather
// than trusting the charged `tokenValue`, which froze any historical mispricing
// (e.g. pre-fix gpt-5.4-mini billed at gpt-5.4 rates). Token counts are stored
// directly (`rawAmount`, or `inputTokens`/`writeTokens`/`readTokens` for cached
// rows), so no knowledge of the old rate is needed.
//
// `search` rows (provider-hosted web search) are EXCLUDED from both billed and
// cost: fixed per-call charges at rate 1, nothing to recompute against token
// rates — folding them into either side would make Δ quote the search tariff
// as mispricing, the exact noise this report exists to keep out. They surface
// in the dedicated Search $ column instead.
//
// "Current" rates are the ones in force when each transaction ran: a dated step
// (tx.ts datedTokenValues) splits the window, and every group is priced at the
// start of its own slice, so usage from before a step is not repriced by it.
const STEP_INSTANTS = [
  ...new Set(
    Object.values(datedTokenValues)
      .flat()
      .map((step) => Date.parse(step.from))
      .filter(Number.isFinite),
  ),
].sort((a, b) => a - b);

const costForGroup = ({
  model,
  at,
  promptRaw,
  completionRaw,
  inputTokens,
  writeTokens,
  readTokens,
}) => {
  const promptRate = getMultiplier({ model, tokenType: 'prompt', at });
  const completionRate = getMultiplier({ model, tokenType: 'completion', at });
  const writeRate = getCacheMultiplier({ model, cacheType: 'write', at }) ?? promptRate;
  const readRate = getCacheMultiplier({ model, cacheType: 'read', at }) ?? promptRate;
  return (
    Math.abs(promptRaw) * promptRate +
    Math.abs(completionRaw) * completionRate +
    Math.abs(inputTokens) * promptRate +
    Math.abs(writeTokens) * writeRate +
    Math.abs(readTokens) * readRate
  );
};

async function generateCostReportByUser() {
  await connect();

  const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);

  printSection(
    `Cost Report by User — last ${DAYS} days (since ${since.toISOString().slice(0, 10)})`,
  );

  // Group by (user, model) so the correct per-model rate can be applied; totals
  // are then summed per user for display.
  const pipeline = [
    {
      $match: {
        createdAt: { $gte: since },
        tokenType: { $in: ['prompt', 'completion', 'search'] },
      },
    },
    {
      $group: {
        _id: {
          user: '$user',
          model: { $ifNull: ['$model', 'unknown'] },
          // How many dated steps had passed when the row was written.
          slice: {
            $add: [
              0,
              ...STEP_INSTANTS.map((t) => ({
                $cond: [{ $gte: ['$createdAt', new Date(t)] }, 1, 0],
              })),
            ],
          },
        },
        promptRaw: {
          $sum: { $cond: [{ $eq: ['$tokenType', 'prompt'] }, { $ifNull: ['$rawAmount', 0] }, 0] },
        },
        completionRaw: {
          $sum: {
            $cond: [{ $eq: ['$tokenType', 'completion'] }, { $ifNull: ['$rawAmount', 0] }, 0],
          },
        },
        inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
        writeTokens: { $sum: { $ifNull: ['$writeTokens', 0] } },
        readTokens: { $sum: { $ifNull: ['$readTokens', 0] } },
        searchBilled: {
          $sum: {
            $cond: [
              { $eq: ['$tokenType', 'search'] },
              { $multiply: [-1, { $ifNull: ['$tokenValue', 0] }] },
              0,
            ],
          },
        },
        // billed is TOKEN spend only — search rows leave it, so Δ stays a
        // pure token-mispricing detector. Search charges get their own column
        // below; recomputing them would just re-quote what was charged (fixed
        // rate 1), so their audit surface is visibility, not recomputation.
        billed: {
          $sum: {
            $cond: [
              { $ne: ['$tokenType', 'search'] },
              { $multiply: [-1, { $ifNull: ['$tokenValue', 0] }] },
              0,
            ],
          },
        },
        requests: { $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, 1, 0] } },
      },
    },
  ];

  try {
    const [groups, users] = await Promise.all([
      Transaction.aggregate(pipeline).allowDiskUse(true),
      User.find({}, '_id name email').lean(),
    ]);

    if (!groups.length) {
      console.yellow(`No spend transactions found in the last ${DAYS} days.`);
      silentExit(0);
    }

    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const byUser = new Map();
    for (const g of groups) {
      const uid = String(g._id.user);
      if (!byUser.has(uid)) {
        byUser.set(uid, { userId: g._id.user, billed: 0, cost: 0, requests: 0, search: 0 });
      }
      const entry = byUser.get(uid);
      const slice = Number(g._id.slice || 0);
      const at = slice === 0 ? since.getTime() : STEP_INSTANTS[slice - 1];
      entry.cost += costForGroup({ model: g._id.model, at, ...g });
      entry.billed += Number(g.billed || 0);
      entry.requests += Number(g.requests || 0);
      entry.search += Number(g.searchBilled || 0);
    }

    const rows = [...byUser.values()].sort((a, b) => b.cost - a.cost);
    const totalBilled = rows.reduce((s, r) => s + r.billed, 0);
    const totalCost = rows.reduce((s, r) => s + r.cost, 0);
    const totalSearch = rows.reduce((s, r) => s + r.search, 0);

    printSection('Cost by User (billed vs recomputed at current rates)');
    console.table(
      rows.map((r) => {
        const user = userMap.get(String(r.userId));
        return {
          Name: user?.name ?? 'unknown',
          Email: user?.email ?? String(r.userId),
          'Billed $': creditsToUSD(r.billed),
          'Correct $': creditsToUSD(r.cost),
          'Δ $': creditsToUSD(r.billed - r.cost),
          'Search $': creditsToUSD(r.search),
          Requests: r.requests,
        };
      }),
    );

    console.purple(
      `\nBilled (tokens): $${creditsToUSD(totalBilled)}  |  Correct (tokens): $${creditsToUSD(totalCost)}  |  Overcharged (tokens): $${creditsToUSD(totalBilled - totalCost)}`,
    );
    console.purple(
      `Search (hosted web search, fixed rate 1 — audit against toolCallValues): $${creditsToUSD(totalSearch)}`,
    );

    silentExit(0);
  } catch (err) {
    console.error('Error generating user cost report:', err);
    process.exit(1);
  }
}

Promise.resolve()
  .then(() => runWithTenantCli(process.argv[2], generateCostReportByUser))
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });

process.on('uncaughtException', (err) => {
  if (!err.message.includes('fetch failed')) {
    console.error('There was an uncaught error:');
    console.error(err);
  }

  if (!err.message.includes('fetch failed')) {
    process.exit(1);
  }
});
