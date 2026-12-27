const express = require('express');
const { createHmac, timingSafeEqual } = require('node:crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const { Business, Customer, MessageLog, WebhookReceipt, HelloTest } = require('./models');
const { fail } = require('./http');

const router = express.Router();
const matches = (value, expected) => typeof value === 'string' && expected?.length >= 16 &&
  Buffer.byteLength(value) === Buffer.byteLength(expected) &&
  timingSafeEqual(Buffer.from(value), Buffer.from(expected));

router.get('/', (req, res) => {
  const query = req.query;
  if (query['hub.mode'] !== 'subscribe' || typeof query['hub.challenge'] !== 'string' ||
      !matches(query['hub.verify_token'], process.env.META_VERIFY_TOKEN)) fail(403, 'Verification failed');
  res.type('text').send(query['hub.challenge']);
});

const payload = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.object({
    id: z.string().min(1),
    changes: z.array(z.object({ field: z.string(), value: z.unknown() }))
  }))
});
const events = z.object({
  metadata: z.object({ phone_number_id: z.string().min(1) }),
  messages: z.array(z.object({
    id: z.string().min(1), from: z.string(), text: z.object({ body: z.string() }).optional()
  })).default([]),
  statuses: z.array(z.object({
    id: z.string().min(1), status: z.string(), biz_opaque_callback_data: z.string().optional(),
    errors: z.array(z.object({ code: z.number().optional() })).optional()
  })).default([])
});

async function stop(businessId, message) {
  if (message.text?.body.trim().toUpperCase() !== 'STOP' || !/^\d{8,15}$/.test(message.from)) return;
  try {
    await mongoose.connection.transaction(async session => {
      await new WebhookReceipt({ businessId, eventId: message.id }).save({ session });
      await Customer.updateOne({ businessId, phoneE164: '+' + message.from,
        marketingConsentStatus: { $ne: 'opted_out' } },
      { marketingConsentStatus: 'opted_out', optedOutAt: new Date(), optOutSource: 'STOP' }, { session });
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
}

const previous = new Map([
  ['sent', ['accepted']], ['delivered', ['accepted','sent']],
  ['read', ['accepted','sent','delivered']], ['failed', ['accepted','sent']]
]);

router.post('/', express.raw({ type: 'application/json', limit: '256kb', inflate: false }), async (req, res) => {
  const secret = process.env.META_APP_SECRET;
  if (!Buffer.isBuffer(req.body) || !secret || secret.length < 16) fail(403, 'Webhook unavailable');
  const signature = 'sha256=' + createHmac('sha256', secret).update(req.body).digest('hex');
  if (!matches(req.get('x-hub-signature-256'), signature)) fail(403, 'Invalid signature');
  let body;
  try { body = JSON.parse(req.body.toString()); } catch { fail(400, 'Invalid JSON'); }
  for (const entry of payload.parse(body).entry) {
    for (const change of entry.changes) {
      if (change.field !== 'messages') continue;
      const value = events.parse(change.value);
      const businesses = await Business.find({
        'whatsapp.phoneNumberId': value.metadata.phone_number_id,
        'whatsapp.businessAccountId': entry.id
      }).limit(2).select('_id');
      if (businesses.length !== 1) continue;
      const businessId = businesses[0]._id;
      for (const message of value.messages) await stop(businessId, message);
      for (const event of value.statuses) {
        if (!previous.has(event.status)) continue;
        // A signed callback may arrive before the send request returns its ID.
        const marker = /^hello:([a-f0-9]{24})$/.exec(event.biz_opaque_callback_data || '');
        const match = [{ providerMessageId: event.id }];
        if (marker) match.push({ _id: marker[1], providerMessageId: { $exists: false } });
        await HelloTest.updateOne({
          businessId, $or: match,
          status: { $in: ['sending', 'uncertain', ...previous.get(event.status)] }
        }, { status: event.status, providerMessageId: event.id, errorCode: event.errors?.[0]?.code });
        await MessageLog.updateOne({ businessId, provider: 'meta_test', providerMessageId: event.id,
          status: { $in: previous.get(event.status) } }, { status: event.status });
      }
    }
  }
  res.sendStatus(200);
});
module.exports = router;
