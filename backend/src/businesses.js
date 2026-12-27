const { Router } = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { authenticate } = require('./auth');
const { AuditLog, Business } = require('./models');
const { fail } = require('./http');
const phone = require('./phone');

const router = Router();
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const fields = '_id businessCode name phone address timezone status createdAt updatedAt';
const details = z.strictObject({
  name: z.string().trim().min(1).max(120),
  address: z.string().trim().min(1).max(400),
  phone,
  status: z.enum(['active', 'disabled']).optional()
});
const create = details.extend({
  businessCode: z.string().trim().toLowerCase().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
});
const patch = details.partial().refine(body => Object.keys(body).length > 0);

router.use(authenticate, (req, res, next) => {
  if (req.user.role !== 'platform_admin') fail(403, 'Platform admin required');
  next();
});

router.post('/:id/owner-invitations', require('./staff').inviteOwner);
router.use('/:id/whatsapp', require('./whatsapp'));

router.get('/', async (req, res) => {
  const { before } = z.strictObject({ before: id.optional() }).parse(req.query);
  const data = await Business.find(before ? { _id: { $lt: before } } : {})
    .select(fields).sort({ _id: -1 }).limit(50);
  res.json({ data });
});

// Commit the audit record and the business together. Only log changed field names and status.
async function save(req, businessId, input) {
  return mongoose.connection.transaction(async session => {
    const business = businessId
      ? await Business.findById(businessId).select(fields).session(session)
      : new Business();
    if (!business) fail(404, 'Restaurant not found');
    const previousStatus = businessId ? business.status : undefined;
    business.set(input);
    const changed = Object.keys(input).filter(field => business.isModified(field));
    if (!business.isNew && !changed.length) return business;
    await business.save({ session });
    await new AuditLog({
      businessId: business._id, entityId: business._id, actorId: req.user._id,
      action: businessId ? 'business.updated' : 'business.created',
      fields: changed, previousStatus, status: business.status
    }).save({ session });
    return Business.findById(business._id).select(fields).session(session);
  });
}

router.post('/', async (req, res) => {
  const data = await save(req, null, create.parse(req.body));
  res.status(201).json({ data });
});

router.patch('/:id', async (req, res) => {
  const data = await save(req, id.parse(req.params.id), patch.parse(req.body));
  res.json({ data });
});

module.exports = router;
