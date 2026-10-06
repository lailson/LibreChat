const express = require('express');
const rateLimit = require('express-rate-limit');
const {
  limiterCache,
  removePorts,
  getJurisDocsUpstream,
  proxyJurisDocument,
} = require('@librechat/api');

const router = express.Router();

/** Public and unauthenticated: per-IP, on the shared limiter store like every other limiter. */
const jurisDocsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: removePorts,
  store: limiterCache('juris_docs_limiter'),
  handler: (_req, res) =>
    res.status(429).set('retry-after', '10').json({ message: 'Too many document requests' }),
});

function requireJurisDocsConfigured(_req, res, next) {
  if (!getJurisDocsUpstream()) {
    return res.status(404).json({ message: 'Document proxy is not configured' });
  }

  return next();
}

function requireGet(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).set('allow', 'GET, HEAD').json({ message: 'Method not allowed' });
  }

  return next();
}

/**
 * Mount at `/api/juris`; document URLs become `/api/juris/docs/<doc-id>/inteiro-teor`.
 * Mounted with `use` (no wildcard route) so the router never decodes the path: the handler
 * decodes and validates each segment itself, and a malformed escape fails as a plain 400.
 */
router.use('/docs', requireGet, requireJurisDocsConfigured, jurisDocsLimiter, proxyJurisDocument);

module.exports = router;
