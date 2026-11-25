const { createBalanceController } = require('@librechat/api');
const { findBalanceByUser } = require('~/models');

module.exports = createBalanceController({ findBalanceByUser });
