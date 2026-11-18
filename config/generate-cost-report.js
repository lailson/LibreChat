const path = require('path');
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
const { Transaction, Balance, User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { silentExit } = require('./helpers');
const connect = require('./connect');

const DAYS = Number(process.env.DAYS || 30);
const creditsToUSD = (c) => (Number(c) * 1e-6).toFixed(4);
const fmt = (n, d = 0) => Number(n || 0).toFixed(d);

function printSection(title) {
  console.purple('-----------------------------');
  console.purple(title);
  console.purple('-----------------------------');
}

async function generateCostReport() {
  await connect();

  const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);

  printSection(
    `Cost & Credit Report — last ${DAYS} days (since ${since.toISOString().slice(0, 10)})`,
  );

  const modelPipeline = [
    {
      $match: {
        createdAt: { $gte: since },
        tokenType: { $in: ['prompt', 'completion', 'search'] },
      },
    },
    {
      $group: {
        _id: { model: { $ifNull: ['$model', 'unknown'] } },
        totalTokenValue: { $sum: { $ifNull: ['$tokenValue', 0] } },
        totalInputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
        totalWriteTokens: { $sum: { $ifNull: ['$writeTokens', 0] } },
        totalReadTokens: { $sum: { $ifNull: ['$readTokens', 0] } },
        /** Requests = messages (completion rows). `search` rows are fixed
         *  per-call charges with no tokens — counting them as requests would
         *  inflate requests/day; they surface as cost + a count of their own. */
        requests: { $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, 1, 0] } },
        searches: { $sum: { $cond: [{ $eq: ['$tokenType', 'search'] }, 1, 0] } },
      },
    },
    {
      $project: {
        _id: 0,
        model: '$_id.model',
        cost: { $multiply: [-1, '$totalTokenValue'] },
        totalInputTokens: { $multiply: [-1, '$totalInputTokens'] },
        totalWriteTokens: { $multiply: [-1, '$totalWriteTokens'] },
        totalReadTokens: { $multiply: [-1, '$totalReadTokens'] },
        requests: 1,
        searches: 1,
      },
    },
    { $sort: { cost: -1 } },
  ];

  const dailyPipeline = [
    {
      $match: {
        createdAt: { $gte: since },
        tokenType: { $in: ['prompt', 'completion', 'search'] },
      },
    },
    {
      $group: {
        _id: {
          y: { $year: '$createdAt' },
          m: { $month: '$createdAt' },
          d: { $dayOfMonth: '$createdAt' },
        },
        totalTokenValue: { $sum: { $ifNull: ['$tokenValue', 0] } },
        /** Same rule as the model pipeline: requests count completion rows
         *  (messages); search rows are fixed tool charges, shown as their own
         *  column — otherwise a day with N messages and M searches would show
         *  N+M requests here and N in the summary, unexplained. */
        requests: { $sum: { $cond: [{ $eq: ['$tokenType', 'completion'] }, 1, 0] } },
        searches: { $sum: { $cond: [{ $eq: ['$tokenType', 'search'] }, 1, 0] } },
      },
    },
    {
      $project: {
        _id: 0,
        date: {
          $dateFromParts: { year: '$_id.y', month: '$_id.m', day: '$_id.d' },
        },
        cost: { $multiply: [-1, '$totalTokenValue'] },
        requests: 1,
        searches: 1,
      },
    },
    { $sort: { date: 1 } },
  ];

  /** Rows from the balance-adjustments route (`context: 'admin-adjustment'`) can be negative,
   *  so they are split from "Credits added" and summed by sign — inside it a debit would
   *  silently shrink the total. add-balance (`context: 'admin'`) still counts as credits added. */
  const tokenValue = { $ifNull: ['$tokenValue', 0] };
  const isAdjustment = { $eq: ['$context', 'admin-adjustment'] };
  const creditsPipeline = [
    { $match: { createdAt: { $gte: since }, tokenType: 'credits' } },
    {
      $group: {
        _id: null,
        totalAdded: { $sum: { $cond: [isAdjustment, 0, tokenValue] } },
        adjustmentCredited: {
          $sum: { $cond: [{ $and: [isAdjustment, { $gt: [tokenValue, 0] }] }, tokenValue, 0] },
        },
        adjustmentDebited: {
          $sum: { $cond: [{ $and: [isAdjustment, { $lt: [tokenValue, 0] }] }, tokenValue, 0] },
        },
        addedCount: { $sum: { $cond: [isAdjustment, 0, 1] } },
        adjustmentCount: { $sum: { $cond: [isAdjustment, 1, 0] } },
      },
    },
  ];

  const balancePipeline = [
    {
      $group: {
        _id: null,
        total: { $sum: '$tokenCredits' },
        users: { $sum: 1 },
      },
    },
  ];

  try {
    const [modelResults, dailyResults, creditResults, balanceResults, totalUsers] =
      await Promise.all([
        Transaction.aggregate(modelPipeline).allowDiskUse(true),
        Transaction.aggregate(dailyPipeline).allowDiskUse(true),
        Transaction.aggregate(creditsPipeline).allowDiskUse(true),
        Balance.aggregate(balancePipeline),
        User.countDocuments(),
      ]);

    if (!modelResults.length) {
      console.yellow(`No spend transactions found in the last ${DAYS} days.`);
      silentExit(0);
    }

    const totalSpent = modelResults.reduce((s, r) => s + Number(r.cost || 0), 0);
    const totalRequests = modelResults.reduce((s, r) => s + Number(r.requests || 0), 0);
    const totalSearches = modelResults.reduce((s, r) => s + Number(r.searches || 0), 0);
    const creditsAdded = Number(creditResults[0]?.totalAdded || 0);
    const addedCount = Number(creditResults[0]?.addedCount || 0);
    const adjustmentCount = Number(creditResults[0]?.adjustmentCount || 0);
    const adjustmentCredited = Number(creditResults[0]?.adjustmentCredited || 0);
    const adjustmentDebited = Number(creditResults[0]?.adjustmentDebited || 0);
    const currentBalance = Number(balanceResults[0]?.total || 0);
    const usersWithBalance = Number(balanceResults[0]?.users || 0);
    const dailyAvg = dailyResults.length ? totalSpent / dailyResults.length : 0;
    const daysLeft = dailyAvg > 0 ? currentBalance / dailyAvg : Infinity;
    const depletionDate = Number.isFinite(daysLeft)
      ? new Date(Date.now() + daysLeft * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      : 'N/A';

    // ── Summary ──────────────────────────────────────────────────────────────
    printSection('Summary');
    console.table([
      { Metric: 'Period', Value: `${DAYS} days` },
      { Metric: 'Total requests', Value: totalRequests.toLocaleString() },
      { Metric: 'Total searches', Value: totalSearches.toLocaleString() },
      { Metric: 'Total spent (credits)', Value: fmt(totalSpent) },
      { Metric: 'Total spent (USD)', Value: `$${creditsToUSD(totalSpent)}` },
      { Metric: 'Daily avg (credits)', Value: fmt(dailyAvg) },
      { Metric: 'Daily avg (USD)', Value: `$${creditsToUSD(dailyAvg)}` },
      { Metric: 'Credits added', Value: `${fmt(creditsAdded)} (${addedCount} rows)` },
      { Metric: 'Adjustment credits (panel)', Value: fmt(adjustmentCredited) },
      { Metric: 'Adjustment debits (panel)', Value: fmt(adjustmentDebited) },
      { Metric: 'Adjustment rows (panel)', Value: adjustmentCount.toLocaleString() },
      { Metric: 'Current balance (credits)', Value: fmt(currentBalance) },
      {
        Metric: 'Current balance (USD)',
        Value: `$${creditsToUSD(currentBalance)}`,
      },
      {
        Metric: 'Users with balance',
        Value: `${usersWithBalance} / ${totalUsers}`,
      },
      {
        Metric: 'Est. days remaining',
        Value: Number.isFinite(daysLeft) ? fmt(daysLeft) : 'N/A',
      },
      { Metric: 'Est. depletion date', Value: depletionDate },
    ]);

    // ── Per-model table ───────────────────────────────────────────────────────
    printSection('Cost by AI Model');
    console.table(
      modelResults.map((r) => ({
        Model: r.model,
        Credits: fmt(r.cost),
        USD: `$${creditsToUSD(r.cost)}`,
        '% of Total': `${totalSpent > 0 ? ((Number(r.cost) / totalSpent) * 100).toFixed(1) : '0.0'}%`,
        Requests: Number(r.requests || 0),
        Searches: Number(r.searches || 0),
        'Input Tokens': Number(fmt(r.totalInputTokens)),
        'Write Tokens': Number(fmt(r.totalWriteTokens)),
        'Read Tokens': Number(fmt(r.totalReadTokens)),
      })),
    );

    // ── Daily breakdown ───────────────────────────────────────────────────────
    printSection('Daily Spend');
    console.table(
      dailyResults.map((d) => ({
        Date: new Date(d.date).toISOString().slice(0, 10),
        Credits: fmt(d.cost),
        USD: `$${creditsToUSD(d.cost)}`,
        Requests: Number(d.requests || 0),
        Searches: Number(d.searches || 0),
      })),
    );

    silentExit(0);
  } catch (err) {
    console.error('Error generating cost report:', err);
    process.exit(1);
  }
}

Promise.resolve()
  .then(() => runWithTenantCli(process.argv[2], generateCostReport))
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
