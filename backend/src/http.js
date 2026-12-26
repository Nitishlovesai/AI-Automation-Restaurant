const { ZodError } = require('zod');

function fail(status, message) {
  throw Object.assign(new Error(message), { publicStatus: status });
}

function errors(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err.publicStatus) return res.status(err.publicStatus).json({ error: err.message });
  if (err instanceof ZodError) return res.status(400).json({
    error: 'Invalid input', fields: err.issues.map(issue => issue.path.join('.') || 'request')
  });
  if (err.code === 11000) return res.status(409).json({ error: 'Record already exists' });
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: 'Invalid request body' });
  }
  console.error('Request failed', err.name);
  res.status(500).json({ error: 'Internal server error' });
}

module.exports = { fail, errors };
