const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const mongoose = require('mongoose');
const { z } = require('zod');
const { authenticate } = require('./auth');
const { Coupon, Redemption } = require('./models');
const { fail } = require('./http');
const { quote, hash, paise } = require('./offers');

const router = Router();
router.use(authenticate, (req, res, next) => {
  if (!req.user.businessId || !['owner','cashier'].includes(req.user.role)) fail(403, 'Staff only');
  next();
}, rateLimit({ windowMs: 60000, limit: 60, message: { error: 'Too many coupon requests' } }));

const input = z.strictObject({ code: z.string().trim().regex(/^[a-f0-9]{20}$/i), subtotalPaise: paise });
const bill = input.extend({ billReference: z.string().trim().min(1).max(100) });

async function available(req, code, session) {
  const coupon = await Coupon.findOne({
    businessId: req.user.businessId, uniqueCodeHash: hash(code)
  }).session(session ?? null);
  if (!coupon) fail(404, 'Coupon not found');
  if (coupon.status !== 'issued') fail(409, 'Already redeemed');
  if (coupon.expiresAt <= new Date()) fail(410, 'Coupon expired');
  return coupon;
}

router.post('/verify', async (req, res) => {
  const { code, subtotalPaise } = input.parse(req.body);
  const coupon = await available(req, code);
  res.json({ data: { ...quote(coupon, subtotalPaise), terms: coupon.terms, expiresAt: coupon.expiresAt } });
});

router.post('/redeem', async (req, res) => {
  const { code, subtotalPaise, billReference } = bill.parse(req.body);
  const data = await mongoose.connection.transaction(async session => {
    const coupon = await available(req, code, session);
    const { businessId, campaignId, customerId, _id: couponId } = coupon;
    const totals = quote(coupon, subtotalPaise);
    const redeemedAt = new Date();
    const result = await Coupon.updateOne({
      businessId, _id: couponId, status: 'issued', expiresAt: { $gt: redeemedAt }
    }, { status: 'redeemed', redeemedAt }, { session });
    if (!result.modifiedCount) fail(409, 'Coupon no longer available');
    await new Redemption({
      businessId, campaignId, customerId, couponId, cashierId: req.user._id,
      billReference, redeemedAt, ...totals
    }).save({ session });
    return { billReference, redeemedAt, ...totals };
  });
  res.status(201).json({ data });
});

module.exports = router;
