const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { execFileSync } = require('node:child_process');
const seed = require('./seed');
const app = require('./app');

let database;
async function demo() {
  const systemBinary = process.env.MONGOMS_SYSTEM_BINARY || execFileSync(
    process.platform === 'win32' ? 'where.exe' : 'which', ['mongod'], { encoding: 'utf8' }
  ).trim().split(/\r?\n/)[0];
  database = await MongoMemoryReplSet.create({
    replSet: { count: 1 }, binary: { systemBinary, version: '8.2.4' }
  });
  // Always isolate fictional demo data from the configured database.
  process.env.MONGODB_URI = database.getUri('town_kitchen_dev');
  await seed();
  const port = Number(process.env.DEMO_PORT || 3001);
  app.listen(port, '127.0.0.1', async error => {
    if (error) return shutdown();
    require('./worker').startWorker(require('./providers').mock);
    console.log('Temporary Town Kitchen demo listening on http://127.0.0.1:' + port);
  });
}

async function shutdown() {
  console.error('Demo failed. Check local mongod, SEED_OWNER_PASSWORD and demo port.');
  await mongoose.disconnect();
  await database?.stop();
  process.exitCode = 1;
}
demo().catch(shutdown);


