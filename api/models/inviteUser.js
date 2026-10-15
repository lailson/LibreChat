const mongoose = require('mongoose');
const { logger, hashToken, getRandomValues } = require('@librechat/data-schemas');
const { createToken, findToken } = require('~/models');
const { Token } = require('~/db/models');

/**
 * @module inviteUser
 * @description This module provides functions to create and get user invites
 */

/**
 * `findToken` and `deleteTokens` trim and lowercase the email they query by, while the shared
 * Token schema has no setter. An address stored in any other form could never be looked up
 * again, so invite write sites normalize here rather than in the schema, which is merged from
 * upstream and shared with every other token type.
 */
const normalizeEmail = (email) => email.trim().toLowerCase();

const INVITE_NOT_FOUND = 'Invite not found or email does not match';

/**
 * @function createInvite
 * @description This function creates a new user invite
 * @param {string} email - The email of the user to invite, stored trimmed and lowercased
 * @param {string} [tenantId] Tenant de quem convida. Um host multi-app serve
 *   várias marcas sobre UM mongo e um user pool (docker-compose.yml.j2: "several
 *   branded apps over one backend"), então sem isto o convite fica sem dono e
 *   aparece no painel de todas elas.
 * @returns {Promise<{ encodedToken: string, invite: { createdAt: Date, expiresAt: Date } } | { message: string }>}
 *   The token for the link and the stored record — the caller needs its `createdAt` and
 *   `expiresAt` and should not read the invite back — or `{ message }` on failure.
 */
const createInvite = async (email, tenantId) => {
  try {
    const token = await getRandomValues(32);
    const hash = await hashToken(token);
    const encodedToken = encodeURIComponent(token);

    const fakeUserId = new mongoose.Types.ObjectId();

    const invite = await createToken({
      userId: fakeUserId,
      email: normalizeEmail(email),
      token: hash,
      type: 'invite',
      tenantId,
      createdAt: Date.now(),
      expiresIn: 604800,
    });

    return { encodedToken, invite: { createdAt: invite.createdAt, expiresAt: invite.expiresAt } };
  } catch (error) {
    logger.error('[createInvite] Error creating invite', error);
    return { message: 'Error creating invite' };
  }
};

/**
 * @function getInvite
 * @description This function retrieves a user invite
 * @param {string} encodedToken - The token of the invite to retrieve
 * @param {string} email - The email of the user to validate
 * @returns {Promise<Object>} A promise that resolves to the retrieved invite document
 * @throws {Error} If there is an error retrieving the invite, if the invite does not exist, or if the email does not match
 */
const getInvite = async (encodedToken, email) => {
  try {
    if (!email) {
      throw new Error(INVITE_NOT_FOUND);
    }

    const token = decodeURIComponent(encodedToken);
    const hash = await hashToken(token);
    const invite = await findToken({ token: hash, email });

    if (!invite) {
      throw new Error(INVITE_NOT_FOUND);
    }

    return invite;
  } catch (error) {
    logger.error('[getInvite] Error getting invite:', error);
    return { error: true, message: error.message };
  }
};

/**
 * @function listInvites
 * @description Returns the pending invite tokens of ONE tenant.
 * @param {string} [tenantId] Sem ele, casa `null`/ausente — os convites de um
 *   host single-app, que nunca tiveram dono. Nunca os de outra marca: o filtro
 *   é fail-closed de propósito, porque o campo carrega e-mail de terceiro.
 * @returns {Promise<Array>} Throws on query failure: the caller (the admin
 *   route) answers 500, and the panel treats any non-array as an upstream
 *   error — never as "no invites". Swallowing it into `[]` here showed a DB
 *   outage as an empty list, which reads as revoked.
 */
const listInvites = async (tenantId) => {
  return await Token.find(
    { type: 'invite', tenantId: tenantId ?? null },
    '_id email createdAt expiresAt',
  ).lean();
};

module.exports = {
  normalizeEmail,
  createInvite,
  getInvite,
  listInvites,
};
