const { Router } = require('express');
const { z } = require('zod');
const { Business, HelloTest } = require('./models');
const { digest } = require('./auth');
const { fail } = require('./http');
const { metaSettings, inspect } = require('./meta-check');

// Mounted behind platform-admin authentication and restaurant lookup.
const router = Router();
const settings = metaSettings.extend({
  MESSAGING_MODE: z.literal('off'),
  META_TEST_APPROVED: z.literal('yes'),
  META_TEMPLATE: z.literal('hello_world'),
  META_LANGUAGE: z.literal('en_US'),
  META_TEST_RECIPIENT: z.string().regex(/^\+[1-9]\d{7,14}$/),
  META_APP_SECRET: z.string().min(16),
  META_VERIFY_TOKEN: z.string().min(16)
});

async function view(businessId) {
  const record = await HelloTest.findOne({ businessId })
    .select('-_id status createdAt updatedAt errorCode').lean();
  if (record?.status === 'sending' && Date.now() - record.createdAt.getTime() > 60000) {
    record.status = 'uncertain';
  }
  return record || { status: 'not_started' };
}

router.get('/', async (req, res) => {
  const config = settings.safeParse(process.env);
  res.json({ data: {
    ...await view(req.restaurant._id),
    missingOrInvalid: config.success ? [] : config.error.issues.map(issue => issue.path[0])
  } });
});

async function send(config, id) {
  const url = 'https://graph.facebook.com/' + config.META_GRAPH_VERSION +
    '/' + config.META_PHONE_NUMBER_ID + '/messages';
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + config.META_ACCESS_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to: config.META_TEST_RECIPIENT.slice(1),
      type: 'template', biz_opaque_callback_data: 'hello:' + id,
      template: { name: 'hello_world', language: { code: 'en_US' } }
    })
  });
  if (response.status >= 500 || response.status === 408) return { status: 'uncertain' };
  const body = await response.json();
  if (!response.ok) return { status: 'failed', errorCode: Number.isInteger(body.error?.code)
    ? body.error.code : response.status };
  const providerMessageId = body.messages?.[0]?.id;
  return typeof providerMessageId === 'string' && providerMessageId
    ? { status: 'accepted', providerMessageId } : { status: 'uncertain' };
}

router.post('/', async (req, res) => {
  const input = z.strictObject({
    recipient: z.string().max(16), consentForOneHello: z.literal(true)
  }).parse(req.body);
  const config = settings.parse(process.env);
  if (input.recipient !== config.META_TEST_RECIPIENT) fail(403, 'Recipient mismatch');
  const businessId = req.restaurant._id;
  if (await HelloTest.exists({ businessId })) fail(409, 'Test already attempted');
  const check = await inspect(config);
  if (check.template !== 'static_only') fail(422, 'Approved static hello_world required');
  if (!await Business.exists({
    _id: businessId, status: 'active',
    'whatsapp.phoneNumberId': config.META_PHONE_NUMBER_ID,
    'whatsapp.businessAccountId': config.META_WABA_ID
  })) fail(409, 'Active sender mapping required');

  // Claim once before any outbound POST. Even a timeout must not trigger a resend.
  const record = await HelloTest.create({
    businessId, actorId: req.user._id, recipientHash: digest(input.recipient),
    consentAt: new Date(), status: 'sending'
  });
  const result = await send(config, record.id).catch(() => ({ status: 'uncertain' }));
  await HelloTest.updateOne({ _id: record._id, businessId, status: 'sending' }, result);
  res.status(202).json({ data: await view(businessId) });
});

module.exports = router;
