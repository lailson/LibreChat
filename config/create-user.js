const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { registerUser } = require('~/server/services/AuthService');
const { askSilentQuestion, createPrompter, silentExit } = require('./helpers');
const connect = require('./connect');

/**
 * The password comes from stdin, never argv: argv is world-readable in the
 * process table of whoever runs this, and `docker compose exec` puts it in the
 * HOST's table, not only the container's. Piped, stdin answers every question
 * the arguments left open, one line each, in prompt order — so with
 * `<email> <name> <username>` given, it carries just the password.
 * @param {string[]} [argv]
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} [input]
 */
async function main(argv = process.argv, input = process.stdin) {
  const askQuestion = createPrompter(input);
  await connect();

  console.purple('--------------------------');
  console.purple('Create a new user account!');
  console.purple('--------------------------');

  if (argv.length < 5) {
    console.orange(
      'Usage: npm run create-user -- <email> <name> <username> [--email-verified=false]',
    );
    console.orange('Note: if you do not pass in the arguments, you will be prompted for them.');
    console.orange(
      'To script the password, pipe it on stdin: printf %s "$PASSWORD" | npm run create-user -- <email> <name> <username>',
    );
    console.orange(
      'A 4th argument is still read as the password, but it lands in the process table (deprecated).',
    );
    console.orange('Use --email-verified=false to set emailVerified to false. Default is true.');
    console.purple('--------------------------');
  }

  // Parse command line arguments
  let email, password, name, username, emailVerified, provider;
  for (let i = 2; i < argv.length; i++) {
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
      console.red(
        'Warning: password passed in as argument, this is not secure! Pipe it on stdin instead.',
      );
      password = argv[i];
    }
  }

  if (email === undefined) {
    email = await askQuestion('Email:');
  }
  if (!email.includes('@')) {
    console.red('Error: Invalid email address!');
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
    password = input.isTTY
      ? await askSilentQuestion('\x1b[36m' + query + '\n> \x1b[0m', input)
      : await askQuestion(query);
    // Scripted, a blank password is a broken pipe, not a request: generating one
    // would print the new admin's password into whatever logs the caller keeps.
    if (!password && !input.isTTY) {
      console.red('Error: no password on stdin!');
      silentExit(1);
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
    console.red('Error: A user with that email or username already exists!');
    silentExit(1);
  }

  const user = { email, password, name, username, confirm_password: password };
  const additionalData = { emailVerified, ...(provider !== undefined ? { provider } : {}) };
  let result;
  try {
    result = await registerUser(user, additionalData);
  } catch (error) {
    console.red('Error: ' + error.message);
    silentExit(1);
  }

  if (result.status !== 200) {
    console.red('Error: ' + result.message);
    silentExit(1);
  }

  const userCreated = await User.findOne({ $or: [{ email }, { username }] });
  if (userCreated) {
    console.green('User created successfully!');
    console.green(`Email verified: ${userCreated.emailVerified}`);
    silentExit(0);
  }
  console.red('Error: the user was registered but could not be read back!');
  silentExit(1);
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
