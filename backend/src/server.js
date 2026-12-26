const { config, connect } = require('./db');
const app = require('./app');

async function start() {
  const { MONGODB_URI, PORT } = config.parse(process.env);
  const adapter = require('./providers').provider(process.env);
  await connect(MONGODB_URI);
  app.listen(PORT, '127.0.0.1', err => {
    if (err) {
      console.error('Cannot listen on configured port');
      process.exit(1);
    }
    require('./worker').startWorker(adapter);
    console.log('API listening on http://127.0.0.1:' + PORT);
  });
}

start().catch(() => {
  console.error('Startup failed. Check PORT, MONGODB_URI MongoDB connectivity and messaging configuration.');
  process.exit(1);
});

