const rateLimit = require('express-rate-limit');
const { limiterCache, removePorts } = require('@librechat/api');

/** Public and unauthenticated document proxy: per IP, on the shared limiter store. */
const jurisDocsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: removePorts,
  store: limiterCache('juris_docs_limiter'),
  handler: (_req, res) =>
    res.status(429).set('retry-after', '10').json({ message: 'Too many document requests' }),
});

module.exports = jurisDocsLimiter;
