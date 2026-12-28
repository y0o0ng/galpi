'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { authorized } = require('./credentials');
const { collect } = require('./store');
const { limit } = require('./input');

function register(app, getDb, enabled = process.env.LEDGER_NOTIFICATIONS_ENABLED === 'true') {
  const path = '/api/ledger/notifications';
  const parse = express.raw({ limit, type: 'application/json', inflate: false });
  const throttle = rateLimit({
    windowMs: 60000, limit: 60,
    keyGenerator: req => rateLimit.ipKeyGenerator(req.socket.remoteAddress),
    message: { error: 'RATE_LIMITED' },
  });
  app.post(path, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!enabled || req.originalUrl !== path) return res.status(404).json({ error: 'NOT_FOUND' });
    return next();
  }, throttle, (req, res) => {
    const fail = (status, error) => res.status(status).json({ error });
    const auth = () => authorized(getDb(), req.get('Authorization'));
    try {
      if (!auth()) return fail(401, 'UNAUTHORIZED');
      if (!req.is('application/json')) return fail(415, 'JSON_REQUIRED');
      parse(req, res, error => {
        if (error) return error.status === 413 ? fail(413, 'BODY_TOO_LARGE') : fail(400, 'INVALID_BODY');
        let data;
        try {
          data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(req.body));
        } catch { return fail(400, 'INVALID_JSON'); }
        try {
          const db = getDb();
          // 본문 수신 도중 폐기된 토큰도 저장 직전에 다시 확인한다.
          const result = db.transaction(() => auth() && collect(db, data)).immediate();
          if (!result) return fail(401, 'UNAUTHORIZED');
          const { status, id } = result;
          if (status === 'invalid') return fail(400, 'INVALID_INPUT');
          if (status === 'conflict') return fail(409, 'EVENT_ID_CONFLICT');
          return res.status(status === 'stored' ? 201 : 200).json({
            status: status === 'expired' ? 'discarded' : status, id,
          });
        } catch { return fail(500, 'STORAGE_ERROR'); }
      });
    } catch { return fail(500, 'STORAGE_ERROR'); }
  });
}

module.exports = { register };
