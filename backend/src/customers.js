const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const { parsePhoneNumberFromString } = require('libphonenumber-js/max');
const { z } = require('zod');
const { Business, Customer } = require('./models');
const { authenticate, ownerOnly } = require('./auth');
const { fail } = require('./http');

const router = Router();
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const registration = z.strictObject({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(30).transform((value, ctx) => {
    const phone = parsePhoneNumberFromString(value, { defaultCountry: 'IN', extract: false });
    if (!phone?.isValid() || phone.ext) {
      ctx.addIssue({ code: 'custom', message: 'Invalid phone' });
      return z.NEVER;
    }
    return phone.number;
  }),
  birthday: z.iso.date().refine(date => date <= new Date().toISOString().slice(0, 10)).optional(),
  optIn: z.boolean().default(false)
});

function optIn(source) {
  return { marketingConsentStatus: 'opted_in', consentSource: source,
    consentVersion: 'whatsapp-v1', consentAt: new Date() };
}

async function register(body, businessId, source) {
  const { name, phone, birthday, optIn: agreed } = registration.parse(body);
  return Customer.create({
    businessId, name, phoneE164: phone, birthday,
    ...(agreed ? optIn(source) : { marketingConsentStatus: 'unknown', consentSource: source })
  });
}

router.post('/public/:businessCode/register', rateLimit({
  windowMs: 60000, limit: 20, message: { error: 'Too many registrations' }
}), async (req, res) => {
  const businessCode = z.string().regex(/^[a-z0-9-]{1,60}$/).parse(req.params.businessCode);
  const business = await Business.findOne({ businessCode, status: 'active' });
  if (!business) fail(404, 'Restaurant unavailable');
  await register(req.body, business._id, 'qr');
  res.status(201).json({ data: { registered: true } });
});

router.use('/customers', authenticate, ownerOnly);
router.post('/customers', async (req, res) => {
  const customer = await register(req.body, req.user.businessId, 'staff');
  res.status(201).json({ data: customer });
});

router.get('/customers', async (req, res) => {
  const { before } = z.strictObject({ before: id.optional() }).parse(req.query);
  const filter = { businessId: req.user.businessId };
  if (before) filter._id = { $lt: before };
  const data = await Customer.find(filter).sort({ _id: -1 }).limit(50);
  res.json({ data });
});

router.patch('/customers/:id/consent', async (req, res) => {
  const filter = { businessId: req.user.businessId, _id: id.parse(req.params.id) };
  const { action } = z.strictObject({ action: z.enum(['STOP', 'OPT_IN']) }).parse(req.body);
  const stop = action === 'STOP';
  const update = stop
    ? { marketingConsentStatus: 'opted_out', optOutSource: 'STOP', optedOutAt: new Date() }
    : optIn('staff');
  const changed = await Customer.findOneAndUpdate(
    { ...filter, marketingConsentStatus: { $ne: update.marketingConsentStatus } },
    { $set: update }, { returnDocument: 'after', runValidators: true }
  );
  // Repeating STOP must preserve the first withdrawal time.
  const customer = changed || await Customer.findOne(filter);
  if (!customer) fail(404, 'Customer not found');
  res.json({ data: customer });
});

module.exports = router;

