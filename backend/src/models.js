const { Schema, model } = require('mongoose');

const required = { type: String, required: true, trim: true };
const businessRef = { type: Schema.Types.ObjectId, ref: 'Business', required: true };
const status = { type: String, enum: ['active', 'disabled'], default: 'active' };

const business = new Schema({
  name: required,
  businessCode: { ...required, lowercase: true, unique: true },
  phone: required,
  address: required,
  timezone: { type: String, default: 'Asia/Kolkata' },
  status,
  whatsapp: { phoneNumberId: String, businessAccountId: String, credentialReference: String }
}, { timestamps: true });
// A sender cannot belong to two tenants, even during concurrent onboarding.
business.index({ 'whatsapp.phoneNumberId': 1 }, {
  unique: true, partialFilterExpression: { 'whatsapp.phoneNumberId': { $type: 'string' } }
});

const user = new Schema({
  businessId: { ...businessRef, required() { return this.role !== 'platform_admin'; } },
  name: required,
  email: { ...required, lowercase: true, unique: true },
  passwordHash: { ...required, select: false },
  role: { ...required, enum: ['platform_admin', 'owner', 'cashier'] },
  status
}, { timestamps: true });
user.index({ businessId: 1, role: 1 });

const invitation = new Schema({
  businessId: businessRef,
  invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  name: required,
  email: { ...required, lowercase: true },
  role: { ...required, enum: ['owner', 'cashier'] },
  tokenHash: { ...required, unique: true, select: false },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true });
invitation.index({ businessId: 1, role: 1, email: 1 }, { unique: true });

const session = new Schema({
  tokenHash: { ...required, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  expiresAt: { type: Date, required: true, expires: 0 }
});

const customer = new Schema({
  businessId: businessRef,
  name: required,
  phoneE164: required,
  birthday: String,
  marketingConsentStatus: { ...required, enum: ['unknown', 'opted_in', 'opted_out'] },
  consentAt: Date,
  consentSource: { ...required, enum: ['staff', 'qr'] },
  consentVersion: String,
  optOutSource: String,
  optedOutAt: Date
}, { timestamps: true });
customer.index({ businessId: 1, phoneE164: 1 }, { unique: true });
customer.index({ businessId: 1, _id: -1 });

const audit = new Schema({
  businessId: { ...businessRef, required() { return this.action !== 'admin.initialized'; } },
  actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  entityId: { type: Schema.Types.ObjectId, required: true },
  action: { ...required, enum: ['admin.initialized', 'business.created', 'business.updated',
    'owner.invited', 'cashier.invited', 'invite.revoked', 'owner.joined', 'cashier.joined', 'cashier.status',
    'whatsapp.mapped'] },
  fields: [String],
  previousStatus: String,
  status: String,
  timestamp: { type: Date, default: Date.now }
});
audit.index({ businessId: 1, timestamp: -1 });
// Even simultaneous attempts to initialize the platform can only commit once.
audit.index({ action: 1 }, { unique: true, partialFilterExpression: { action: 'admin.initialized' } });

module.exports = {
  Invitation: model('Invitation', invitation),
  AuditLog: model('AuditLog', audit),
  ...require('./offer-models'),
  Business: model('Business', business),
  User: model('User', user),
  Session: model('Session', session),
  Customer: model('Customer', customer)
};

