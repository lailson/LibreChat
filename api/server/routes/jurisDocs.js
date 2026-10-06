const express = require('express');
const { proxyJurisDocument } = require('@librechat/api');
const { jurisDocsLimiter } = require('~/server/middleware/limiters');

const router = express.Router();

/**
 * Mount at `/api/juris`; document URLs become `/api/juris/docs/<doc-id>/inteiro-teor`.
 * Mounted with `use` (no wildcard route) so the router never decodes the path: the handler
 * decodes and validates each segment itself, and a malformed escape fails as a plain 400.
 */
router.use('/docs', jurisDocsLimiter, proxyJurisDocument);

module.exports = router;
