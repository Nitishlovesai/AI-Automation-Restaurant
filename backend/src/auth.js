const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const { randomBytes, createHash, scrypt, timingSafeEqual } = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const { z } = require('zod');
const { Business, Session, User } = require('./models');
const { fail } = require('./http');

const router = Router();
const digest = token => createHash('sha256').update(token).digest('hex');
const key = (password, salt) => derive(password, salt, 64, {
  N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024
});

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await key(password, salt)).toString('hex');
}

async function active(user) {
  return user?.status === 'active' && (user.role === 'platform_admin' ||
    await Business.exists({ _id: user.businessId, status: 'active' }));
}

const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(1).max(128)
});

router.post('/login', rateLimit({
  limit: 10, windowMs: 900000, message: { error: 'Too many login attempts' }
}), async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const user = await User.findOne({ email }).select('+passwordHash');
  // Do the same password work for an unknown email.
  const [salt, expected] = user ? user.passwordHash.split(':') : ['0'.repeat(32), '0'.repeat(128)];
  const actual = await key(password, salt);
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !await active(user)) {
    fail(401, 'Invalid credentials');
  }
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 8 * 3600000);
  await Session.create({ tokenHash: digest(token), userId: user._id, expiresAt });
  res.json({ data: { token, expiresAt } });
});

async function authenticate(req, res, next) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization'))?.[1];
  if (!token) fail(401, 'Authentication required');
  const session = await Session.findOne({ tokenHash: digest(token), expiresAt: { $gt: new Date() } });
  const user = session && await User.findById(session.userId).select('name email businessId role status');
  if (!await active(user)) fail(401, 'Session invalid');
  req.user = user;
  req.sessionId = session._id;
  next();
}

function ownerOnly(req, res, next) {
  if (req.user.role !== 'owner' || !req.user.businessId) fail(403, 'Owner access required');
  next();
}

router.get('/me', authenticate, (req, res) => res.json({ data: req.user }));
router.post('/logout', authenticate, async (req, res) => {
  await Session.deleteOne({ _id: req.sessionId });
  res.status(204).end();
});

module.exports = { router, authenticate, ownerOnly, hashPassword, digest };
