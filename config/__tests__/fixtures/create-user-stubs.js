/**
 * Preloaded (`node -r`) into a real create-user.js process: stubs the database
 * and registerUser, and reports what reached registerUser and what the process's
 * own command line holds, as one JSON line on stderr.
 */
const fs = require('fs');
const Module = require('module');

let registered = false;
const stubs = {
  './connect': async () => {},
  '@librechat/api': { runWithTenantCli: (_tenant, task) => task() },
  '@librechat/data-schemas': {
    createModels: () => ({
      User: { findOne: async () => (registered ? { emailVerified: true } : null) },
    }),
  },
  '~/server/services/AuthService': {
    registerUser: async (user) => {
      registered = true;
      const cmdline = fs.existsSync('/proc/self/cmdline')
        ? fs.readFileSync('/proc/self/cmdline', 'utf8')
        : process.argv.join('\0');
      process.stderr.write(
        JSON.stringify({ password: user.password, cmdline: cmdline.split('\0') }) + '\n',
      );
      return { status: 200 };
    },
  },
};

const load = Module._load;
Module._load = function (request, ...rest) {
  return request in stubs ? stubs[request] : load.call(this, request, ...rest);
};
