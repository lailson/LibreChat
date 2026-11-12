const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { runWithTenantCli } = require('@librechat/api');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { registerUser } = require('~/server/services/AuthService');
const { passwordSchema } = require('~/strategies/validators');
const { askSilentQuestion, createPrompter, silentExit } = require('./helpers');
const connect = require('./connect');

/** Opts back into a password in argv; see `main`. */
const ARGV_OPT_IN = 'CREATE_USER_ALLOW_ARGV';

/**
 * Errors and warnings go to stderr, apart from the progress on stdout. Ansible's
 * `no_log` hides both: to diagnose a failed create-admin, match a known message
 * in `stderr` (as its `failed_when` does with "already exists") rather than
 * lifting `no_log`, which would print the password piped on stdin.
 */
const printError = (/** @type {string} */ message) => console.error('\x1b[31m%s\x1b[0m', message);

const printUsage = () => {
  console.orange(
    'Usage: npm run create-user -- <email> <name> <username> [--email-verified=false]',
  );
  console.orange('Note: if you do not pass in the arguments, you will be prompted for them.');
  console.orange(
    'To script the password, pipe it on stdin: printf %s "$PASSWORD" | npm run create-user -- <email> <name> <username>',
  );
  console.orange(
    'Piped, an empty stdin exits 1 instead of generating a password. At a terminal, a blank password generates one.',
  );
  console.orange(
    `A 4th argument as the password is refused: it lands in the process table. ${ARGV_OPT_IN}=1 accepts it.`,
  );
  console.orange('Set LIBRECHAT_CLI_TENANT_ID to the tenant ID before running this command.');
  console.orange('Use --email-verified=false to set emailVerified to false. Default is true.');
  console.purple('--------------------------');
};

/**
 * The password comes from stdin, never argv: argv is world-readable in the
 * process table of whoever runs this, and `docker compose exec` puts it in the
 * HOST's table, not only the container's. Piped, stdin answers every question
 * the arguments left open, one line each, in prompt order — so with
 * `<email> <name> <username>` given, it carries just the password. A 4th
 * argument is refused unless `CREATE_USER_ALLOW_ARGV=1` is in the environment.
 * @param {string[]} [argv]
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} [input]
 * @param {NodeJS.ProcessEnv} [env]
 */
async function main(argv = process.argv, input = process.stdin, env = process.env) {
  // Parse command line arguments
  let email, password, name, username, emailVerified, provider, help;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--help' || argv[i] === '-h') {
      help = true;
      continue;
    }

    if (argv[i].startsWith('--email-verified=')) {
      emailVerified = argv[i].split('=')[1].toLowerCase() !== 'false';
      continue;
    }

    if (argv[i].startsWith('--provider=')) {
      provider = argv[i].split('=')[1];
      continue;
    }

    if (email === undefined) {
      email = argv[i];
    } else if (name === undefined) {
      name = argv[i];
    } else if (username === undefined) {
      username = argv[i];
    } else if (password === undefined) {
      password = argv[i];
    }
  }

  console.purple('--------------------------');
  console.purple('Create a new user account!');
  console.purple('--------------------------');

  // Refused before connecting: by now the secret is already in the process
  // table, and the caller has to learn that from a failure, not a warning.
  if (password !== undefined && env[ARGV_OPT_IN] !== '1') {
    printError(
      `Error: refusing a password passed as an argument, it lands in the process table. Pipe it on stdin, or set ${ARGV_OPT_IN}=1 to accept it.`,
    );
    silentExit(1);
  }

  if (help) {
    printUsage();
    silentExit(0);
  }

  if (password !== undefined) {
    // An unset "$PASSWORD" arrives as ''; registering that is no one's intent.
    if (!password) {
      printError('Error: the password argument is empty!');
      silentExit(1);
    }
    printError(
      `Warning: password passed in as argument (${ARGV_OPT_IN}=1), this is not secure! Pipe it on stdin instead.`,
    );
  }

  return runWithTenantCli(env.LIBRECHAT_CLI_TENANT_ID, async () => {
    const askQuestion = createPrompter(input);
    await connect();

    if (argv.length < 5) {
      printUsage();
    }

    if (email === undefined) {
      email = await askQuestion('Email:');
    }
    if (!email.includes('@')) {
      printError('Error: Invalid email address!');
      silentExit(1);
    }

    const defaultName = email.split('@')[0];
    if (name === undefined) {
      name = await askQuestion('Name: (default is: ' + defaultName + ')');
      if (!name) {
        name = defaultName;
      }
    }
    if (username === undefined) {
      username = await askQuestion('Username: (default is: ' + defaultName + ')');
      if (!username) {
        username = defaultName;
      }
    }
    if (password === undefined) {
      const query = 'Password: (leave blank, to generate one)';
      if (input.isTTY) {
        // Typed blind, a typo would register an account no one knows the password of.
        try {
          for (;;) {
            password = await askSilentQuestion('\x1b[36m' + query + '\n> \x1b[0m', input);
            if (!password) {
              break;
            }
            const checked = passwordSchema.safeParse(password);
            if (!checked.success) {
              console.red(`${checked.error.issues[0].message}! Please try again.`);
              continue;
            }
            const confirmation = await askSilentQuestion(
              '\x1b[36mConfirm password:\n> \x1b[0m',
              input,
            );
            if (password === confirmation) {
              break;
            }
            console.red('Passwords do not match! Please try again.');
          }
        } catch {
          // Ctrl-C or Ctrl-D at the prompt: a cancel, not a crash worth a stack trace.
          printError('Error: cancelled, no user was created.');
          silentExit(1);
        }
      } else {
        password = await askQuestion(query);
        // Scripted, a blank password is a broken pipe, not a request: generating one
        // would print the new admin's password into whatever logs the caller keeps.
        if (!password) {
          printError('Error: no password on stdin!');
          silentExit(1);
        }
      }
      if (!password) {
        password = crypto.randomBytes(16).toString('base64url');
        console.orange('Your password is: ' + password);
      }
    }

    // Only prompt for emailVerified if it wasn't set via CLI
    if (emailVerified === undefined) {
      const emailVerifiedInput = await askQuestion(`Email verified? (Y/n, default is Y):

If \`y\`, the user's email will be considered verified.
      
If \`n\`, and email service is configured, the user will be sent a verification email.

If \`n\`, and email service is not configured, you must have the \`ALLOW_UNVERIFIED_EMAIL_LOGIN\` .env variable set to true,
or the user will need to attempt logging in to have a verification link sent to them.`);

      const normalizedEmailVerifiedInput = emailVerifiedInput.trim().toLowerCase();

      emailVerified = true;

      if (normalizedEmailVerifiedInput === 'n') {
        emailVerified = false;
      }
    }

    const userExists = await User.findOne({ $or: [{ email }, { username }] });
    if (userExists) {
      printError('Error: A user with that email or username already exists!');
      silentExit(1);
    }

    const user = { email, password, name, username, confirm_password: password };
    const additionalData = { emailVerified, ...(provider !== undefined ? { provider } : {}) };
    let result;
    try {
      result = await registerUser(user, additionalData);
    } catch (error) {
      printError('Error: ' + error.message);
      silentExit(1);
    }

    if (result.status !== 200) {
      printError('Error: ' + result.message);
      silentExit(1);
    }

    const userCreated = await User.findOne({ $or: [{ email }, { username }] });
    if (userCreated) {
      console.green('User created successfully!');
      console.green(`Email verified: ${userCreated.emailVerified}`);
      silentExit(0);
    }
    printError('Error: the user was registered but could not be read back!');
    silentExit(1);
  });
}

if (require.main === module) {
  process.on('uncaughtException', (err) => {
    if (!err.message.includes('fetch failed')) {
      console.error('There was an uncaught error:');
      console.error(err);
    }

    if (err.message.includes('fetch failed')) {
      return;
    } else {
      process.exit(1);
    }
  });

  main().catch((err) => {
    console.error('There was an uncaught error:');
    console.error(err);
    process.exit(1);
  });
}

module.exports = { main };
