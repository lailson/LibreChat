const rateLimit = require('express-rate-limit');
const { ViolationTypes } = require('librechat-data-provider');
const { limiterCache, removePorts } = require('@librechat/api');
const logViolation = require('~/cache/logViolation');

const getEnvironmentVariables = () => {
  const TITLE_IP_MAX = parseInt(process.env.TITLE_IP_MAX) || 30;
  const TITLE_IP_WINDOW = parseInt(process.env.TITLE_IP_WINDOW) || 1;
  const TITLE_USER_MAX = parseInt(process.env.TITLE_USER_MAX) || 10;
  const TITLE_USER_WINDOW = parseInt(process.env.TITLE_USER_WINDOW) || 1;
  const TITLE_VIOLATION_SCORE = process.env.TITLE_VIOLATION_SCORE;

  const titleIpWindowMs = TITLE_IP_WINDOW * 60 * 1000;
  const titleIpMax = TITLE_IP_MAX;
  const titleIpWindowInMinutes = titleIpWindowMs / 60000;

  const titleUserWindowMs = TITLE_USER_WINDOW * 60 * 1000;
  const titleUserMax = TITLE_USER_MAX;
  const titleUserWindowInMinutes = titleUserWindowMs / 60000;

  return {
    titleIpWindowMs,
    titleIpMax,
    titleIpWindowInMinutes,
    titleUserWindowMs,
    titleUserMax,
    titleUserWindowInMinutes,
    titleViolationScore: TITLE_VIOLATION_SCORE,
  };
};

const createTitleHandler = (ip = true) => {
  const {
    titleIpMax,
    titleUserMax,
    titleViolationScore,
    titleIpWindowInMinutes,
    titleUserWindowInMinutes,
  } = getEnvironmentVariables();

  return async (req, res) => {
    const type = ViolationTypes.TITLE_LIMIT;
    const errorMessage = {
      type,
      max: ip ? titleIpMax : titleUserMax,
      limiter: ip ? 'ip' : 'user',
      windowInMinutes: ip ? titleIpWindowInMinutes : titleUserWindowInMinutes,
    };

    await logViolation(req, res, type, errorMessage, titleViolationScore);
    res.status(429).json({ message: 'Too many requests. Try again later' });
  };
};

/**
 * Rate limiters for on-demand title regeneration, which triggers an LLM call per request.
 * Mirrors the fork limiter pattern but with a tighter per-user budget.
 */
const createTitleLimiters = () => {
  const { titleIpWindowMs, titleIpMax, titleUserWindowMs, titleUserMax } =
    getEnvironmentVariables();

  const ipLimiterOptions = {
    windowMs: titleIpWindowMs,
    max: titleIpMax,
    handler: createTitleHandler(),
    keyGenerator: removePorts,
    store: limiterCache('title_ip_limiter'),
  };
  const userLimiterOptions = {
    windowMs: titleUserWindowMs,
    max: titleUserMax,
    handler: createTitleHandler(false),
    keyGenerator: function (req) {
      return req.user?.id;
    },
    store: limiterCache('title_user_limiter'),
  };

  const titleIpLimiter = rateLimit(ipLimiterOptions);
  const titleUserLimiter = rateLimit(userLimiterOptions);
  return { titleIpLimiter, titleUserLimiter };
};

module.exports = { createTitleLimiters };
