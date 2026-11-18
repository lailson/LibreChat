const { residencySpeechGate } = require('@librechat/api');
const express = require('express');
const { speechToText } = require('~/server/services/Files/Audio');

const router = express.Router();

router.post('/', residencySpeechGate, speechToText);

module.exports = router;
