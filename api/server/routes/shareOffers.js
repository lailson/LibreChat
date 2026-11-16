const express = require('express');
const {
  shareOfferResourceParam,
  requireShareOffersEnabled,
  createShareOffersDeploymentGate,
} = require('@librechat/api');
const { requireJwtAuth, checkBan, uaParser, configMiddleware } = require('~/server/middleware');
const { checkShareAccess } = require('~/server/middleware/checkSharePublicAccess');
const handlers = require('~/server/services/ShareOffers');

const router = express.Router();

router.use(createShareOffersDeploymentGate(handlers.isShareOffersDeployed));
router.use(requireJwtAuth);
router.use(checkBan);
router.use(uaParser);
router.use(configMiddleware);
router.use(requireShareOffersEnabled);

router.post('/', shareOfferResourceParam, checkShareAccess, handlers.send);
router.get('/inbox', handlers.inbox);
router.post('/:id/accept', handlers.accept);
router.post('/:id/decline', handlers.decline);
router.post('/:id/defer', handlers.defer);
router.delete('/:id', handlers.revoke);

module.exports = router;
