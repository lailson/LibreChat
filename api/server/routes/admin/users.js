const express = require('express');
const mongoose = require('mongoose');
const {
  createAdminUsersHandlers,
  revokeUserCodeEnvironmentWorkers,
  deleteAllSharedLinksWithCleanup,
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

module.exports = router;
