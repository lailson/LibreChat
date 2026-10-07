const express = require('express');
const { proxyJurisDocument } = require('@librechat/api');
const { jurisDocsLimiter } = require('~/server/middleware/limiters');

const router = express.Router();

/** Public pages for a person's browser, not an API: no other site may read them through here. */
function withoutCors(_req, res, next) {
  res.removeHeader('access-control-allow-origin');
  next();
}

/**
 * Mount at `/api/juris`; document URLs become `/api/juris/docs/<doc-id>/inteiro-teor`.
 * Mounted with `use` (no wildcard route) so the router never decodes the path: the handler
 * decodes and validates each segment itself, and a malformed escape fails as a plain 400.
 */
router.use('/docs', withoutCors, jurisDocsLimiter, proxyJurisDocument);

module.exports = router;
