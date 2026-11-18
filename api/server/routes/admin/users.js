const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { webcrypto } = require('node:crypto');
const {
  createAdminUsersHandlers,
  revokeUserCodeEnvironmentWorkers,
  deleteAllSharedLinksWithCleanup,
  checkEmailConfig,
} = require('@librechat/api');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const {
  drainAgentTriggerDeliveriesForUser,
  prepareAgentTriggerUserPurge,
  cancelAgentTriggerUserPurge,
  purgeAgentTriggerDeliveriesForUser,
} = require('~/server/services/Agents/triggers');
const db = require('~/models');
const { getAppConfig, invalidateCodeEnvironmentConfigCache } = require('~/server/services/Config');
const { sendEmail } = require('~/server/utils');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadUsers = requireCapability(SystemCapabilities.READ_USERS);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);

const handlers = createAdminUsersHandlers({
  findUsers: db.findUsers,
  countUsers: db.countUsers,
  beginAgentTriggerUserDeletion: db.beginAgentTriggerUserDeletion,
  cancelAgentTriggerUserDeletion: db.cancelAgentTriggerUserDeletion,
  drainAgentTriggerDeliveriesForUser,
  prepareAgentTriggerUserPurge,
  cancelAgentTriggerUserPurge,
  purgeAgentTriggerDeliveriesForUser,
  // A cascata de dados não remove os links compartilhados:
  // sem isto, os links compartilhados do usuário excluído CONTINUAM servindo
  // o conteúdo (a resolução de share não checa se o dono existe). O
  // auto-delete usa a mesma função. Erros são engolidos de propósito: este
  // wrapper roda dentro do try/catch do handler e lançar aqui desligaria a
  // limpeza de code envs logo abaixo.
  revokeUserCodeEnvironmentWorkers: async (userId) => {
    try {
      await deleteAllSharedLinksWithCleanup(userId);
    } catch (err) {
      logger.error('[adminUsers] falha ao apagar shared links do usuário:', userId, err);
    }
    await revokeUserCodeEnvironmentWorkers({
      mongoose,
      userId,
      appConfig: await getAppConfig({ baseOnly: true }),
    });
  },
  deleteUserById: db.deleteUserWithDependencies,
  markUserDeletionRetryable: db.markUserDeletionRetryable,
  deleteUserCodeEnvironments: db.deleteUserCodeEnvironments,
  invalidateCodeEnvironmentConfigCache,
  deleteConfig: db.deleteConfig,
  deleteAclEntries: db.deleteAclEntries,
  revokeUserShareOffers: db.revokeUserShareOffers,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/', requireReadUsers, handlers.listUsers);
router.get('/search', requireReadUsers, handlers.searchUsers);

/**
 * O guard de auto-exclusão do handler compara a STRING crua: um ObjectId em
 * CAIXA ALTA passa por ele e o cast do mongoose normaliza depois — o admin
 * se auto-excluiria apesar do 403 documentado. Normalizar na borda fecha a
 * brecha.
 */
const bloqueiaAutoExclusao = (req, res, next) => {
  const alvo = String(req.params?.id ?? '').toLowerCase();
  const eu = String(req.user?._id?.toString() ?? req.user?.id ?? '').toLowerCase();
  if (alvo && alvo === eu) return res.status(403).json({ error: 'Cannot delete your own account' });
  next();
};

router.delete('/:id', requireManageUsers, bloqueiaAutoExclusao, handlers.deleteUser);

/**
 * TASK-473: reset de senha de OUTRO usuário pelo admin — emite o link de
 * redefinição do "esqueci minha senha" (token de 15 min; quem completa é o
 * dono da conta, escolhendo a senha nova). Sem e-mail configurado na
 * instância, o link volta na resposta para o operador entregar por outro
 * canal. Nunca define senha direta: nada transita em claro e o usuário não
 * fica com senha escolhida por outrem.
 */
const PASSWORD_RESET_TYPE = 'password_reset';
const RESET_TOKEN_TTL_SECONDS = 900;

router.post('/:id/password-reset', requireManageUsers, async (req, res) => {
  try {
    const id = String(req.params?.id ?? '').toLowerCase();
    const eu = String(req.user?._id?.toString() ?? req.user?.id ?? '').toLowerCase();
    if (id === eu) {
      return res
        .status(400)
        .json({ error: 'Para a própria conta, use o "esqueci minha senha" da tela de login' });
    }
    // Escopo de tenant como o convite e a exclusão: em host multi-app o user
    // pool é compartilhado e o admin só alcança usuários da própria marca
    const tenantId = req.user?.tenantId ?? null;
    const user = await db.findUser({ _id: id, tenantId }, 'email name username');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    // um link por vez: os tokens de reset anteriores do usuário caem (o mesmo
    // reset do AuthService faz)
    await db.deleteTokens({ userId: user._id, type: PASSWORD_RESET_TYPE });

    const token = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const hash = bcrypt.hashSync(token, 10);
    await db.createToken({
      userId: user._id,
      type: PASSWORD_RESET_TYPE,
      token: hash,
      expiresIn: RESET_TOKEN_TTL_SECONDS,
    });

    const link = `${process.env.DOMAIN_CLIENT}/reset-password?token=${token}&userId=${user._id}`;

    if (checkEmailConfig()) {
      const appName = process.env.APP_TITLE || 'LibreChat';
      await sendEmail({
        email: user.email,
        subject: 'Redefinição de senha solicitada',
        payload: {
          appName,
          name: user.name || user.username || user.email,
          link,
          year: new Date().getFullYear(),
        },
        template: 'requestPasswordReset.handlebars',
      });
      logger.info(`[adminUsers] reset link emailed [user: ${user._id}] [by: ${req.user?.id}]`);
      return res.json({
        message: 'Link de redefinição enviado para o e-mail do usuário (expira em 15 min)',
        emailSent: true,
      });
    }
    logger.info(`[adminUsers] reset link issued [user: ${user._id}] [by: ${req.user?.id}]`);
    return res.json({
      message:
        'E-mail não configurado — entregue o link ao usuário por outro canal (expira em 15 min)',
      emailSent: false,
      link,
    });
  } catch (err) {
    logger.error('[adminUsers] falha ao emitir link de redefinição:', err);
    res.status(500).json({ error: 'Failed to issue password reset link' });
  }
});

module.exports = router;
