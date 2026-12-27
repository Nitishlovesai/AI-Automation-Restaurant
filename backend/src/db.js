const mongoose = require('mongoose');
const models = require('./models');
const { z } = require('zod');

const config = z.preprocess(env => {
  const hosted = Boolean(env.RAILWAY_ENVIRONMENT_ID || env.NODE_ENV === 'production');
  return {
    ...env,
    HOST: hosted ? '0.0.0.0' : '127.0.0.1',
    MONGODB_URI: env.MONGODB_URI ?? (hosted ? undefined : 'mongodb://127.0.0.1:27017/town_kitchen_dev')
  };
}, z.object({
  HOST: z.string(),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  FRONTEND_ORIGIN: z.union([z.literal(''), z.url({ protocol: /^https?$/ })
    .refine(value => new URL(value).origin === value)]).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000)
}));

async function connect(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await Promise.all(Object.values(models).map(model => model.init()));
}

module.exports = { config, connect };
