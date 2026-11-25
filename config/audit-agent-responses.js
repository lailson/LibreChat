const fs = require('node:fs');
const yaml = require('js-yaml');
const { MongoClient } = require('mongodb');
const { modelRequiresResponsesApi } = require('librechat-data-provider');

/** Read-only cross-tenant audit; uses the native driver to avoid model index creation.
 * Pass the rendered deployment YAML, not a template. Only explicit false is listed.
 * Usage: MONGO_URI=... node config/audit-agent-responses.js /path/to/librechat.yaml
 * Use a read-only Mongo credential. No environment/config connection is auto-loaded. */
async function auditAgentResponses(db, specs) {
  const result = [];
  const cursor = db
    .collection('agents')
    .find(
      { 'model_parameters.useResponsesApi': false },
      { projection: { _id: 0, id: 1, tenantId: 1, model: 1, provider: 1 } },
    );
  for await (const agent of cursor) {
    if (modelRequiresResponsesApi(agent.model, agent.provider, specs)) result.push(agent);
  }
  return result;
}

async function main() {
  const configPath = process.argv[2];
  if (!configPath || !process.env.MONGO_URI) {
    throw new Error('Provide a rendered YAML path and MONGO_URI');
  }
  const config = yaml.load(fs.readFileSync(configPath, 'utf8'));
  if (!Array.isArray(config?.modelSpecs?.list)) {
    throw new Error('The YAML must contain modelSpecs.list');
  }
  const client = new MongoClient(process.env.MONGO_URI);
  try {
    await client.connect();
    const agents = await auditAgentResponses(client.db(), config.modelSpecs.list);
    process.stdout.write(`${JSON.stringify(agents, null, 2)}\n`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch(() => {
    // Connection errors may include credentials; never print their payload.
    process.stderr.write('Agent audit failed; check the rendered YAML and read-only connection.\n');
    process.exitCode = 1;
  });
}

module.exports = { auditAgentResponses };
