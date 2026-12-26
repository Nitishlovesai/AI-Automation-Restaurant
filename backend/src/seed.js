const mongoose = require('mongoose');
const { z } = require('zod');
const { connect, config } = require('./db');
const { Business, User } = require('./models');
const { hashPassword } = require('./auth');

async function seed() {
  const password = z.string().min(12).max(128).parse(process.env.SEED_OWNER_PASSWORD);
  const { MONGODB_URI } = config.parse(process.env);
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/town_kitchen_dev(\?replicaSet=[\w-]+)?$/.test(MONGODB_URI)) {
    throw new Error('Local demo only');
  }
  await connect(MONGODB_URI);
  const business = await Business.findOneAndUpdate(
    { businessCode: 'town-kitchen' },
    { $setOnInsert: { name: 'Town Kitchen', address: 'Demo Lane, Gopalganj', phone: '+910000000000' } },
    { upsert: true, returnDocument: 'after' }
  );
  const email = 'owner@town-kitchen.example';
  const result = await User.updateOne(
    { email, businessId: business._id, role: 'owner' },
    { $setOnInsert: { name: 'Demo Owner', passwordHash: await hashPassword(password) } },
    { upsert: true }
  );
  console.log(result.upsertedCount ? 'Created demo owner' : 'Demo owner already exists, password unchanged');
}

if (require.main === module) {
  seed().catch(() => {
    console.error('Check local demo URI, MongoDB and SEED_OWNER_PASSWORD (12-128 characters).');
    process.exitCode = 1;
  }).finally(() => mongoose.disconnect());
}
module.exports = seed;

