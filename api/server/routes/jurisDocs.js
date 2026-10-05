const express = require('express');
const { getJurisDocsUpstream, proxyJurisDocument } = require('@librechat/api');

const router = express.Router();

function requireJurisDocsConfigured(_req, res, next) {
  if (!getJurisDocsUpstream()) {
    return res.status(404).json({ message: 'Document proxy is not configured' });
  }

  return next();
}

/** Mount at `/api/juris`; document URLs become `/api/juris/docs/<doc-id>/inteiro-teor`. */
router.get('/docs/*splat', requireJurisDocsConfigured, proxyJurisDocument);

module.exports = router;
