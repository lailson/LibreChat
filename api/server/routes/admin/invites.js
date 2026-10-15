const express = require('express');
const { User } = require('~/db/models');
const { Token } = require('~/db/models');
const { isValidObjectIdString } = require('@librechat/data-schemas');
const { finishInvite } = require('@librechat/api');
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

  const created = await createInvite(email, req.user?.tenantId);
  if (created?.message) {
    return res.status(500).json({ message: created.message });
  }
  const { encodedToken: token, invite } = created;

  const appName = process.env.APP_TITLE || 'LibreChat';
  const inviteLink = `${process.env.DOMAIN_CLIENT}/register?token=${token}`;

  const result = await finishInvite(
    { email, tenantId, invite },
    {
      sendInviteEmail: () =>
        sendEmail({
          email,
          subject: `Convite para participar do ${appName}!`,
          payload: { appName, inviteLink, year: new Date().getFullYear() },
          template: 'inviteUser.handlebars',
        }),
      deleteOtherInvites,
    },
  );

  res.json({ success: true, email, ...result });
});

router.delete('/:id', async (req, res) => {
  try {
    // Malformed id is the client's mistake: without the guard Mongo's CastError
    // turned it into a 500 "Failed to revoke invite" (the panel always sends a
    // 24-hex _id; this is for direct API consumers). Same shape as prompts.js.
    if (!isValidObjectIdString(req.params.id)) {
      return res.status(400).json({ message: 'Invalid invite ID format' });
    }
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
