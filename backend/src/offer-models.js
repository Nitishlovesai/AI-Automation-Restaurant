const { Schema, model } = require('mongoose');
const ref = name => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const text = { type: String, trim: true, required: true };
const money = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const tenant = { businessId: ref('Business') };
const recipient = { ...tenant, campaignId: ref('Campaign'), customerId: ref('Customer') };
const rules = {
  discountType: { ...text, enum: ['percent', 'fixed'] },
  discountValue: { ...money, min: 1 },
  minSubtotalPaise: money,
  maxDiscountPaise: { ...money, required: false, min: 1 },
  terms: text
};

const campaign = new Schema({
  automation: { type: String, enum: ['manual','mock','meta_test'], default: 'manual' },
  ...tenant, name: text, templateName: text, mediaUrl: String,
  audienceFilter: { ...text, enum: ['all_opted_in', 'birthday'] },
  offerRules: rules,
  scheduledAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  status: { type: String, enum: ['draft','approved','scheduled','dispatched','cancelled'], default: 'draft' },
  approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  dispatchedAt: Date
}, { timestamps: true });
campaign.index({ businessId: 1, status: 1, scheduledAt: 1 });

const coupon = new Schema({
  ...recipient, ...rules, uniqueCodeHash: { ...text, select: false },
  expiresAt: { type: Date, required: true },
  status: { type: String, enum: ['issued','redeemed'], default: 'issued' },
  redeemedAt: Date
}, { timestamps: true });
coupon.index({ businessId: 1, uniqueCodeHash: 1 }, { unique: true });
coupon.index({ businessId: 1, campaignId: 1, customerId: 1 }, { unique: true });

const redemption = new Schema({
  ...recipient, couponId: { ...ref('Coupon'), unique: true }, cashierId: ref('User'),
  billReference: text, subtotalPaise: money, discountPaise: money, payablePaise: money,
  redeemedAt: { type: Date, required: true }
});
redemption.index({ businessId: 1, campaignId: 1, redeemedAt: 1 });

const message = new Schema({
  ...recipient, couponId: { type: Schema.Types.ObjectId, ref: 'Coupon' }, idempotencyKey: { ...text, unique: true },
  provider: String, nextAttemptAt: Date, claimedAt: Date, providerMessageId: String, attempts: { type: Number, default: 0 }, errorCategory: String,
  status: { ...text, enum: ['simulated','queued','sending','suppressed','uncertain','accepted','sent','delivered','read','failed'] }
}, { timestamps: true });
message.index({ businessId: 1, campaignId: 1, status: 1 });

message.index({ provider: 1, status: 1, nextAttemptAt: 1 });
message.index({ businessId: 1, providerMessageId: 1 }, { unique: true, partialFilterExpression: { providerMessageId: { $type: 'string' } } });
campaign.index({ automation: 1, status: 1, scheduledAt: 1 });
const receipt = new Schema({ ...tenant, eventId: text });
receipt.index({ businessId: 1, eventId: 1 }, { unique: true });

// Keep the connectivity test out of marketing consent, campaigns and analytics.
const helloTest = new Schema({
  businessId: { ...ref('Business'), unique: true },
  actorId: ref('User'),
  recipientHash: { ...text, select: false },
  consentAt: { type: Date, required: true },
  providerMessageId: { type: String, select: false },
  status: { ...text, enum: ['sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'uncertain'] },
  errorCode: Number
}, { timestamps: true });

module.exports = {
  HelloTest: model('HelloTest', helloTest),
  WebhookReceipt: model('WebhookReceipt', receipt),
  Campaign: model('Campaign', campaign), Coupon: model('Coupon', coupon),
  Redemption: model('Redemption', redemption), MessageLog: model('MessageLog', message)
};

