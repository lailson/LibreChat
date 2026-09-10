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
 * @returns {Promise<Object>} A promise that resolves to the saved invite document
 * @throws {Error} If there is an error creating the invite
 */
const createInvite = async (email) => {
  try {
    const token = await getRandomValues(32);
    const hash = await hashToken(token);
    const encodedToken = encodeURIComponent(token);

    const fakeUserId = new mongoose.Types.ObjectId();

    await createToken({
      userId: fakeUserId,
      email: normalizeEmail(email),
      token: hash,
      type: 'invite',
      createdAt: Date.now(),
      expiresIn: 604800,
    });

    return encodedToken;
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
 * @description Returns all pending invite tokens
 * @returns {Promise<Array>}
 */
const listInvites = async () => {
  try {
    return await Token.find({ type: 'invite' }, '_id email createdAt expiresAt').lean();
  } catch (error) {
    logger.error('[listInvites] Error listing invites', error);
    return [];
  }
};

module.exports = {
  normalizeEmail,
  createInvite,
  getInvite,
  listInvites,
};
