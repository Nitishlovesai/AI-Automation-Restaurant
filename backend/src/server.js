const { config, connect } = require('./db');
const app = require('./app');

async function start() {
  const { MONGODB_URI, PORT, HOST } = config.parse(process.env);
  const adapter = require('./providers').provider(process.env);
  await connect(MONGODB_URI);
  const server = app.listen(PORT, HOST, err => {
    if (err) {
      console.error('Cannot listen on configured port');
      process.exit(1);
    }
    const stopWorker = require('./worker').startWorker(adapter);
    console.log('API listening on ' + HOST + ':' + PORT);
    async function shutdown() {
      const timeout = setTimeout(() => process.exit(1), 20000);
      timeout.unref();
      const drained = new Promise(resolve => server.close(resolve));
      await Promise.all([drained, stopWorker()]);
      await require('mongoose').disconnect();
    }
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  });
}

start().catch(err => {
  const fields = err.issues?.map(issue => issue.path.join('.'));
  console.error('Startup failed. Check', fields?.join(', ') || 'MongoDB connectivity and indexes');
  process.exit(1);
});

