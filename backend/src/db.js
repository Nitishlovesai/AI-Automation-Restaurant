const mongoose = require('mongoose');
const models = require('./models');
const { z } = require('zod');

const config = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//)
    .default('mongodb://127.0.0.1:27017/town_kitchen_dev'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000)
});

async function connect(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await Promise.all(Object.values(models).map(model => model.init()));
}

module.exports = { config, connect };
