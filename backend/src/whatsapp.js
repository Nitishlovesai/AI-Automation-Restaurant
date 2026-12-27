const { Router } = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { Business, AuditLog } = require('./models');
const { fail } = require('./http');
const { identifier, metaSettings, inspect } = require('./meta-check');

// Mounted only under the platform-admin middleware in businesses.js.
const router = Router({ mergeParams: true });
const mapping = z.strictObject({ phoneNumberId: identifier, businessAccountId: identifier });
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const empty = z.strictObject({});

function matches(business, settings) {
  return Boolean(business.whatsapp?.phoneNumberId &&
    business.whatsapp.phoneNumberId === settings.META_PHONE_NUMBER_ID &&
    business.whatsapp.businessAccountId === settings.META_WABA_ID);
}

router.use(async (req, res, next) => {
  const business = await Business.findById(id.parse(req.params.id)).select('status whatsapp');
  if (!business) fail(404, 'Restaurant not found');
  req.restaurant = business;
  next();
});

router.get('/', (req, res) => {
  const result = metaSettings.safeParse(process.env);
  res.json({ data: {
    mapped: Boolean(req.restaurant.whatsapp?.phoneNumberId),
    matchesConfiguredSender: matches(req.restaurant, process.env),
    missingOrInvalid: result.success ? [] : result.error.issues.map(issue => issue.path[0]),
    sendingOff: (process.env.MESSAGING_MODE || 'off') === 'off',
    manualTestApproved: process.env.META_TEST_APPROVED === 'yes'
  } });
});

router.use('/hello-test', require('./hello'));

router.post('/verify', async (req, res) => {
  empty.parse(req.body ?? {});
  const result = await inspect(process.env);
  res.json({ data: { ...result, matchesConfiguredSender: matches(req.restaurant, process.env) } });
});

router.patch('/', async (req, res) => {
  const input = mapping.parse(req.body);
  if ((process.env.MESSAGING_MODE || 'off') !== 'off') fail(409, 'Turn messaging off before mapping');
  if (req.restaurant.status !== 'active') fail(409, 'Restaurant disabled');
  const config = metaSettings.parse(process.env);
  if (input.phoneNumberId !== config.META_PHONE_NUMBER_ID ||
      input.businessAccountId !== config.META_WABA_ID) fail(422, 'Sender configuration mismatch');
  // External requests stay outside transactions. A static test template can verify
  // the sender but does not qualify for automated coupon delivery.
  const result = await inspect(config);
  const businessId = req.restaurant._id;
  await mongoose.connection.transaction(async session => {
    const business = await Business.findById(businessId).session(session);
    if (!business || business.status !== 'active') fail(409, 'Restaurant unavailable');
    if (matches(business, config)) return;
    if (business.whatsapp?.phoneNumberId || business.whatsapp?.businessAccountId) {
      fail(409, 'A different sender is already mapped');
    }
    business.whatsapp = { ...input, credentialReference: 'env:META_ACCESS_TOKEN' };
    await business.save({ session });
    await new AuditLog({ businessId, actorId: req.user._id, entityId: businessId,
      action: 'whatsapp.mapped', fields: ['whatsapp.phoneNumberId', 'whatsapp.businessAccountId']
    }).save({ session });
  });
  res.json({ data: { mapped: true, ...result } });
});

module.exports = router;
