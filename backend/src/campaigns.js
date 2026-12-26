const { Router } = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { authenticate, ownerOnly } = require('./auth');
const { Campaign, Customer, Coupon, MessageLog, Redemption } = require('./models');
const { fail } = require('./http');
const { rules, generate, hash } = require('./offers');

const router = Router();
router.use(['/campaigns', '/reports'], authenticate, ownerOnly);
const instant = z.iso.datetime({ offset: true }).transform(value => new Date(value));
const draft = z.strictObject({
  automation: z.enum(['manual', 'mock', 'meta_test']).default('manual'),
  name: z.string().trim().min(1).max(100),
  audienceFilter: z.enum(['all_opted_in', 'birthday']).default('all_opted_in'),
  templateName: z.string().regex(/^[a-z0-9_]{1,100}$/),
  mediaUrl: z.url({ protocol: /^https$/ }).optional(),
  offerRules: rules, scheduledAt: instant, expiresAt: instant
}).refine(c => c.scheduledAt < c.expiresAt && c.expiresAt > new Date());

function scope(req) {
  return { businessId: req.user.businessId, _id: z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id) };
}

async function findCampaign(req) {
  const campaign = await Campaign.findOne(scope(req));
  if (!campaign) fail(404, 'Campaign not found');
  return campaign;
}

router.post('/campaigns', async (req, res) => {
  const body = draft.parse(req.body);
  if (body.automation === 'meta_test' && body.mediaUrl) fail(400, 'Test template supports text only');
  const data = await Campaign.create({ ...body, businessId: req.user.businessId });
  res.status(201).json({ data });
});
router.get('/campaigns', async (req, res) => {
  const data = await Campaign.find({ businessId: req.user.businessId }).sort({ _id: -1 });
  res.json({ data });
});
router.get('/campaigns/:id', async (req, res) => res.json({ data: await findCampaign(req) }));

// The schedule and terms are frozen before approval.
function transition(action, states, status) {
  router.post('/campaigns/:id/' + action, async (req, res) => {
    z.strictObject({}).parse(req.body ?? {});
    const filter = { ...scope(req), status: { $in: states } };
    if (status !== 'cancelled') filter.expiresAt = { $gt: new Date() };
    const update = { status };
    if (status === 'approved') update.approvedBy = req.user._id;
    const data = await Campaign.findOneAndUpdate(filter, update, { returnDocument: 'after' });
    if (!data) {
      await findCampaign(req);
      fail(409, 'Campaign expired or invalid transition');
    }
    res.json({ data });
  });
}
transition('approve', ['draft'], 'approved');
transition('schedule', ['approved'], 'scheduled');
transition('cancel', ['draft', 'approved', 'scheduled'], 'cancelled');

router.post('/campaigns/:id/mock-dispatch', async (req, res) => {
  z.strictObject({}).parse(req.body ?? {});
  const filter = scope(req);
  const data = await mongoose.connection.transaction(async session => {
    const now = new Date();
    const campaign = await Campaign.findOneAndUpdate({
      ...filter, automation: { $in: ['manual', null] }, status: 'scheduled', scheduledAt: { $lte: now }, expiresAt: { $gt: now }
    }, { status: 'dispatched', dispatchedAt: now }, { session, returnDocument: 'after' });
    if (!campaign) fail(409, 'Campaign unavailable or not due');
    const { businessId, _id: campaignId, expiresAt } = campaign;
    const audience = { businessId, marketingConsentStatus: 'opted_in' };
    if (campaign.audienceFilter === 'birthday') {
      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(now);
      audience.birthday = { $regex: day.slice(4) + '$' };
    }
    const customers = await Customer.find(audience).select('_id').limit(501).session(session);
    if (customers.length > 500) fail(422, 'Mock dispatch supports up to 500 recipients');
    const codes = customers.map(({ _id }) => ({ customerId: _id, code: generate() }));
    if (codes.length) {
      const coupons = await Coupon.insertMany(codes.map(({ customerId, code }) => ({
        businessId, campaignId, customerId, expiresAt, uniqueCodeHash: hash(code),
        ...campaign.offerRules.toObject()
      })), { session });
      await MessageLog.insertMany(coupons.map(({ _id, customerId }) => ({
        businessId, campaignId, customerId, couponId: _id, status: 'simulated',
        idempotencyKey: [businessId, campaignId, customerId].join(':')
      })), { session });
    }
    return codes;
  });
  res.json({ data });
});

router.get(['/reports/overview', '/reports/campaigns/:id'], async (req, res) => {
  const match = { businessId: req.user.businessId };
  if (req.params.id) match.campaignId = (await findCampaign(req))._id;
  const issued = await Coupon.countDocuments(match);
  const [sales] = await Redemption.aggregate([{ $match: match }, { $group: {
    _id: null, redeemed: { $sum: 1 }, discountPaise: { $sum: '$discountPaise' },
    attributedSalesPaise: { $sum: '$payablePaise' }
  } }]);
  const messages = await MessageLog.aggregate([{ $match: match },
    { $group: { _id: '$status', count: { $sum: 1 } } }]);
  const redeemed = sales?.redeemed ?? 0;
  res.json({ data: {
    issued, redeemed, redemptionRate: issued ? redeemed / issued : null,
    discountPaise: sales?.discountPaise ?? 0, attributedSalesPaise: sales?.attributedSalesPaise ?? 0,
    messageCounts: Object.fromEntries(messages.map(m => [m._id, m.count]))
  } });
});
module.exports = router;


