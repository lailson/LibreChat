const rateLimit = require('express-rate-limit');
const { limiterCache, removePorts, sendJurisError } = require('@librechat/api');

/** Public and unauthenticated document proxy: per IP, on the shared limiter store. */
const jurisDocsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: removePorts,
  store: limiterCache('juris_docs_limiter'),
  handler: (req, res) => {
    res.removeHeader('access-control-allow-origin');
    sendJurisError(req, res, 'rate');
  },
});

module.exports = jurisDocsLimiter;
