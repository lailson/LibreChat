const express = require('express');
const { User } = require('~/db/models');
const { Token } = require('~/db/models');
const { hashToken, logger } = require('@librechat/data-schemas');
const { replacePendingInvites } = require('@librechat/api');
const { sendEmail } = require('~/server/utils');
const { deleteOtherInvites } = require('~/models');
const { createInvite, listInvites, normalizeEmail } = require('~/models/inviteUser');
const middleware = require('~/server/middleware');

const router = express.Router();

router.use(middleware.requireJwtAuth, middleware.checkAdmin);

router.get('/', async (req, res) => {
  try {
    const invites = await listInvites(req.user?.tenantId);
    res.json(invites);
  } catch {
    res.status(500).json({ message: 'Failed to list invites' });
  }
});

router.post('/', async (req, res) => {
  const rawEmail = req.body.email;

  if (!rawEmail || !rawEmail.includes('@')) {
    return res.status(400).json({ message: 'Invalid email address' });
  }

  const email = normalizeEmail(rawEmail);

  // Escopo de tenant em TODAS as consultas: num host multi-app o mongo e o user
  // pool sao compartilhados, entao sem isto (a) o 409 recusava convite por causa
  // de um usuario de outra marca e (b) o painel listava e-mail de terceiro.
  const tenantId = req.user?.tenantId ?? null;
  const userExists = await User.findOne({ email, tenantId });
  if (userExists) {
    return res.status(409).json({ message: 'User already exists' });
  }

  const token = await createInvite(email, req.user?.tenantId);
  if (token?.message) {
    return res.status(500).json({ message: token.message });
  }

  const appName = process.env.APP_TITLE || 'LibreChat';
  const inviteLink = `${process.env.DOMAIN_CLIENT}/register?token=${token}`;

  let emailSent = false;
  try {
    await sendEmail({
      email,
      subject: `Convite para participar do ${appName}!`,
      payload: { appName, inviteLink, year: new Date().getFullYear() },
      template: 'inviteUser.handlebars',
    });
    emailSent = true;
  } catch {
    // Email send failure is non-fatal — invite is still created
  }

  const replacement = await replacePendingInvites(
    { email, tenantId, keepToken: await hashToken(decodeURIComponent(token)), emailSent },
    { deleteOtherInvites },
  );
  if (!replacement.ok) {
    logger.error('[admin/invites] Failed to replace pending invites');
  }

  const invite = await Token.findOne(
    { email, type: 'invite', tenantId },
    '_id email createdAt expiresAt',
  )
    .sort({ createdAt: -1 })
    .lean();

  res.json({
    success: true,
    email,
    expiresAt: invite?.expiresAt,
    emailSent,
    replaced: replacement.ok ? replacement.replaced : 0,
    ...(replacement.ok ? {} : { replaceError: replacement.error.code }),
  });
});

router.delete('/:id', async (req, res) => {
  try {
    // findOneAndDelete com o tenant no filtro, nao findByIdAndDelete: por id
    // sozinho um admin revogava convite de outra marca do mesmo host.
    const deleted = await Token.findOneAndDelete({
      _id: req.params.id,
      type: 'invite',
      tenantId: req.user?.tenantId ?? null,
    });
    if (!deleted) {
      return res.status(404).json({ message: 'Invite not found' });
    }
    res.json({ success: true });
  } catch {
    res.status(500).json({ message: 'Failed to revoke invite' });
  }
});

module.exports = router;
