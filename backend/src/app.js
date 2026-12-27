const express = require('express');
const helmet = require('helmet');
const mongoose = require('mongoose');
const auth = require('./auth');
const customers = require('./customers');
const { errors } = require('./http');

const app = express();
app.use(helmet());
if (process.env.RAILWAY_ENVIRONMENT_ID) {
  // Railway's public edge supplies X-Real-IP. Ignore client-provided proxy chains.
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const ip = req.get('x-real-ip');
    delete req.headers['x-forwarded-for'];
    if (require('node:net').isIP(ip)) req.headers['x-forwarded-for'] = ip;
    next();
  });
}
if (process.env.FRONTEND_ORIGIN) {
  app.use(require('cors')({
    origin: [process.env.FRONTEND_ORIGIN],
    methods: ['GET', 'POST', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization']
  }));
}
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
app.use('/api/v1/businesses', require('./businesses'));
app.use('/api/v1', require('./staff').router);
app.use('/api/v1', customers);
app.use('/api/v1', require('./campaigns'));
app.use('/api/v1/coupons', require('./coupons'));
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errors);
module.exports = app;

