const mongoose = require('mongoose');
const { z } = require('zod');
const { config, connect } = require('./db');
const { User, AuditLog } = require('./models');
const { hashPassword } = require('./auth');

const input = z.object({
  ADMIN_NAME: z.string().trim().min(1).max(100),
  ADMIN_EMAIL: z.string().trim().toLowerCase().max(254).email(),
  ADMIN_PASSWORD: z.string().max(128).refine(value => value.trim().length >= 12)
});

async function initialize(env) {
  const { ADMIN_NAME: name, ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = input.parse(env);
  if (await User.exists({ role: 'platform_admin' })) return false;
  const passwordHash = await hashPassword(password);
  return mongoose.connection.transaction(async session => {
    const admin = await new User({ name, email, passwordHash, role: 'platform_admin' }).save({ session });
    await new AuditLog({
      actorId: admin._id, entityId: admin._id, action: 'admin.initialized'
    }).save({ session });
    return true;
  });
}

async function main() {
  const { MONGODB_URI } = config.parse(process.env);
  await connect(MONGODB_URI);
  if (await initialize(process.env)) {
    console.log('Platform admin created.');
  } else {
    console.error('A platform admin already exists. No changes made.');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(err => {
    const fields = err.issues?.map(issue => issue.path.join('.'));
    console.error('Admin setup failed. Check', fields?.join(', ') ||
      (err.code === 11000 ? 'existing admin or email' : 'database and transaction support'));
    process.exitCode = 1;
  }).finally(() => mongoose.disconnect());
}

module.exports = initialize;
