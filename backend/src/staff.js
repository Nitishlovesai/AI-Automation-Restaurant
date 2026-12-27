const { Router } = require('express');
const { randomBytes } = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const mongoose = require('mongoose');
const { z } = require('zod');
const { authenticate, ownerOnly, hashPassword, digest } = require('./auth');
const { Business, User, Session, Invitation, AuditLog } = require('./models');
const { fail } = require('./http');

const router = Router();
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const invite = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().max(254).email()
});
const acceptance = z.strictObject({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().max(128).refine(value => value.trim().length >= 12)
});
const fields = '_id name email role status createdAt';

async function issue(req, res, businessId, role) {
  const { name, email } = invite.parse(req.body);
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 3600000);
  const invitationId = await mongoose.connection.transaction(async session => {
    if (!await Business.exists({ _id: businessId, status: 'active' }).session(session)) {
      fail(404, 'Active restaurant not found');
    }
    if (await User.exists({ email }).session(session)) fail(409, 'Email unavailable');
    // Reissuing an invitation replaces the old token for this role and restaurant.
    const record = await Invitation.findOneAndUpdate({ businessId, role, email },
      { name, invitedBy: req.user._id, tokenHash: digest(token), expiresAt },
      { upsert: true, returnDocument: 'after', session, runValidators: true });
    await new AuditLog({ businessId, actorId: req.user._id, entityId: record._id,
      action: role + '.invited' }).save({ session });
    return record._id;
  });
  res.status(201).json({ data: { invitationId, token, expiresAt } });
}

// Mounted behind the admin guard in businesses.js.
function inviteOwner(req, res) {
  return issue(req, res, id.parse(req.params.id), 'owner');
}

router.post('/cashiers/invitations', authenticate, ownerOnly, (req, res) =>
  issue(req, res, req.user.businessId, 'cashier'));

router.post('/invitations/:id/revoke', authenticate, async (req, res) => {
  const filter = { _id: id.parse(req.params.id) };
  if (req.user.role === 'platform_admin') filter.role = 'owner';
  else if (req.user.role === 'owner') {
    filter.role = 'cashier';
    filter.businessId = req.user.businessId;
  } else fail(403, 'Invitation access denied');
  await mongoose.connection.transaction(async session => {
    const record = await Invitation.findOneAndDelete(filter, { session });
    if (!record) fail(404, 'Invitation not found');
    await new AuditLog({ businessId: record.businessId, actorId: req.user._id,
      entityId: record._id, action: 'invite.revoked' }).save({ session });
  });
  res.sendStatus(204);
});

router.post('/invitations/accept', rateLimit({
  windowMs: 900000, limit: 20, message: { error: 'Too many invitation attempts' }
}), async (req, res) => {
  const { token, password } = acceptance.parse(req.body);
  const valid = () => ({ tokenHash: digest(token), expiresAt: { $gt: new Date() } });
  const invalid = () => fail(410, 'Invitation unavailable or expired');
  if (!await Invitation.exists(valid())) invalid();
  const passwordHash = await hashPassword(password);
  const data = await mongoose.connection.transaction(async session => {
    // Consume the token and create the account in a single commit.
    const record = await Invitation.findOneAndDelete(valid(), { session });
    if (!record) invalid();
    const { businessId, role, name, email, invitedBy } = record;
    const issuer = role === 'owner' ? { role: 'platform_admin' } : { role: 'owner', businessId };
    if (!await User.exists({ _id: invitedBy, status: 'active', ...issuer }).session(session)) invalid();
    if (!await Business.exists({ _id: businessId, status: 'active' }).session(session)) invalid();
    const user = await new User({ businessId, role, name, email, passwordHash }).save({ session });
    await new AuditLog({ businessId, actorId: user._id, entityId: user._id,
      action: role + '.joined' }).save({ session });
    return { _id: user._id, role };
  });
  res.status(201).json({ data });
});

router.get('/cashiers', authenticate, ownerOnly, async (req, res) => {
  const { before } = z.strictObject({ before: id.optional() }).parse(req.query);
  const filter = { businessId: req.user.businessId, role: 'cashier' };
  if (before) filter._id = { $lt: before };
  const data = await User.find(filter).select(fields).sort({ _id: -1 }).limit(50);
  res.json({ data });
});

router.patch('/cashiers/:id', authenticate, ownerOnly, async (req, res) => {
  const { status } = z.strictObject({ status: z.enum(['active', 'disabled']) }).parse(req.body);
  const businessId = req.user.businessId;
  const filter = { _id: id.parse(req.params.id), businessId, role: 'cashier' };
  const data = await mongoose.connection.transaction(async session => {
    const cashier = await User.findOne(filter).select(fields).session(session);
    if (!cashier) fail(404, 'Cashier not found');
    const previousStatus = cashier.status;
    if (status === previousStatus) return cashier;
    cashier.status = status;
    await cashier.save({ session });
    if (status === 'disabled') await Session.deleteMany({ userId: cashier._id }, { session });
    await new AuditLog({ businessId, actorId: req.user._id, entityId: cashier._id,
      action: 'cashier.status', previousStatus, status }).save({ session });
    return cashier;
  });
  res.json({ data });
});

module.exports = { router, inviteOwner };
