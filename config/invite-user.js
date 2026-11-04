const path = require('path');
const mongoose = require('mongoose');
const { checkEmailConfig, createInvite, runWithTenantCli } = require('@librechat/api');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { askQuestion, silentExit, coloredConsole } = require('./helpers');
const { createToken, findToken } = require('../api/models');
const { sendEmail } = require('../api/server/utils');
const connect = require('./connect');

async function main(args = process.argv) {
  return runWithTenantCli(args[3], () => inviteUser(args));
}

async function inviteUser(args) {
  await connect();

  coloredConsole.purple('--------------------------');
  coloredConsole.purple('Invite a new user account!');
  coloredConsole.purple('--------------------------');

  if (args.length < 4) {
    coloredConsole.orange('Usage: npm run invite-user -- <email> <tenantId>');
    coloredConsole.orange(
      'Note: if you do not pass in the arguments, you will be prompted for them.',
    );
    coloredConsole.purple('--------------------------');
  }

  // Check if email service is enabled
  if (!checkEmailConfig()) {
    coloredConsole.red('Error: Email service is not enabled!');
    silentExit(1);
  }

  // Get the email of the user to be invited
  let email = '';
  if (args.length >= 3) {
    email = args[2];
  }
  if (!email) {
    email = await askQuestion('Email:');
  }
  /** `findToken` lowercases its email query, but the Token schema has no setter, so an
   * un-normalized address here is written verbatim and can never be looked up again. */
  email = email.trim().toLowerCase();
  // Validate the email
  if (!email.includes('@')) {
    coloredConsole.red('Error: Invalid email address!');
    silentExit(1);
  }

  // Check if the user already exists
  const userExists = await User.findOne({ email });
  if (userExists) {
    coloredConsole.red('Error: A user with that email already exists!');
    silentExit(1);
  }

  const token = await createInvite(email, { createToken, findToken });
  if (typeof token !== 'string') {
    coloredConsole.red('Error: Failed to create the invite token!');
    silentExit(1);
  }

  const inviteLink = `${process.env.DOMAIN_CLIENT}/register?token=${token}`;

  const appName = process.env.APP_TITLE || 'LibreChat';

  if (!checkEmailConfig()) {
    coloredConsole.green(`Send this link to the user: ${inviteLink}`);
    silentExit(0);
  }

  try {
    await sendEmail({
      email: email,
      subject: `Invite to join ${appName}!`,
      payload: {
        appName: appName,
        inviteLink: inviteLink,
        year: String(new Date().getFullYear()),
      },
      template: 'inviteUser.handlebars',
    });
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    silentExit(1);
  }

  // Done!
  coloredConsole.green('Invitation sent successfully!');
  silentExit(0);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
module.exports = { main };

if (require.main === module)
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
