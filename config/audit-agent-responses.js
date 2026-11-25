const { MongoClient } = require('mongodb');
const { modelRequiresResponsesApi } = require('librechat-data-provider');

/** Read-only cross-tenant audit: the guarantee comes from this code, because the
 * fleet has no read-only Mongo user. Native-driver reads avoid model index writes.
 * Usage: MONGO_URI=mongodb://host/database node config/audit-agent-responses.js
 * No environment/config connection is auto-loaded. Only explicit false is listed. */
async function auditAgentResponses(db) {
  if (!(await db.listCollections({ name: 'agents' }, { nameOnly: true }).hasNext())) {
    throw new Error('The agents collection does not exist');
  }
  const agents = db.collection('agents');
  if (!(await agents.findOne({}, { projection: { _id: 1 } }))) {
    throw new Error('The agents collection is empty');
  }
  const result = [];
  const cursor = agents.find(
    { 'model_parameters.useResponsesApi': false },
    { projection: { _id: 0, id: 1, tenantId: 1, model: 1, provider: 1 } },
  );
  for await (const agent of cursor) {
    if (modelRequiresResponsesApi(agent.model, agent.provider)) result.push(agent);
  }
  return result;
}

function auditDatabaseName(uri) {
  // Accept multi-host Mongo URIs without treating credentials as URL path data.
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]+\/([^?]+)(?:\?.*)?$/.exec(uri ?? '');
  if (!match || !match[1] || match[1].includes('/')) {
    throw new Error('MONGO_URI must include an explicit database name');
  }
  return decodeURIComponent(match[1]);
}

async function main() {
  const database = auditDatabaseName(process.env.MONGO_URI);
  const client = new MongoClient(process.env.MONGO_URI);
  try {
    await client.connect();
    const agents = await auditAgentResponses(client.db(database));
    process.stdout.write(`${JSON.stringify(agents, null, 2)}\n`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch(() => {
    // Connection errors may include credentials; never print their payload.
    process.stderr.write(
      'Agent audit failed; check the database name, connection and nonempty agents collection.\n',
    );
    process.exitCode = 1;
  });
}

module.exports = { auditAgentResponses, auditDatabaseName };
