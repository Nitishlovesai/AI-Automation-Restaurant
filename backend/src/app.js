const express = require('express');
const helmet = require('helmet');
const mongoose = require('mongoose');
const auth = require('./auth');
const customers = require('./customers');
const { errors } = require('./http');

const app = express();
app.use(helmet());
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api/v1/webhooks/whatsapp', require('./webhook'));
app.use(express.json({ limit: '16kb' }));
app.get('/health', (req, res) => {
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ data: { ready } });
});
app.use('/api/v1/auth', auth.router);
app.use('/api/v1', customers);
app.use('/api/v1', require('./campaigns'));
app.use('/api/v1/coupons', require('./coupons'));
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errors);
module.exports = app;

