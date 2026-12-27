const mongoose = require('mongoose');
const { Business, Campaign, Customer, Coupon, MessageLog } = require('./models');
const { generate, hash } = require('./offers');

function audience(campaign, adapter, now) {
  const filter = { businessId: campaign.businessId, marketingConsentStatus: 'opted_in' };
  if (adapter.recipient) filter.phoneE164 = adapter.recipient;
  if (campaign.audienceFilter === 'birthday') {
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(now);
    filter.birthday = { $regex: date.slice(4) + '$' };
  }
  return filter;
}

// Claim a due campaign and persist its audience together. No network I/O in transactions.
async function enqueue(adapter) {
  return mongoose.connection.transaction(async session => {
    const now = new Date();
    const campaign = await Campaign.findOneAndUpdate({
      automation: adapter.mode, status: 'scheduled', approvedBy: { $ne: null },
      scheduledAt: { $lte: now }, expiresAt: { $gt: now }
    }, { status: 'dispatched', dispatchedAt: now },
    { session, sort: { scheduledAt: 1 }, returnDocument: 'after' });
    if (!campaign) return;
    const { businessId, _id: campaignId } = campaign;
    const customers = await Customer.find(audience(campaign, adapter, now))
      .select('_id').session(session);
    if (customers.length) await MessageLog.insertMany(customers.map(({ _id: customerId }) => ({
      businessId, campaignId, customerId, provider: adapter.mode, status: 'queued',
      nextAttemptAt: now, idempotencyKey: [businessId, campaignId, customerId].join(':')
    })), { session });
  });
}

async function deliver(adapter) {
  const now = new Date();
  // An interrupted send may have reached Meta. Never automatically resend it.
  await MessageLog.updateMany({ provider: adapter.mode, status: 'sending',
    claimedAt: { $lt: new Date(now - 120000) } }, { status: 'uncertain', errorCategory: 'interrupted' });
  const job = await MessageLog.findOneAndUpdate({
    provider: adapter.mode, status: 'queued', nextAttemptAt: { $lte: now }
  }, { status: 'sending', claimedAt: now }, { sort: { nextAttemptAt: 1 }, returnDocument: 'after' });
  if (!job) return;
  const { businessId, customerId, campaignId } = job;
  const claim = { _id: job._id, businessId, status: 'sending', claimedAt: now };
  const finish = update => MessageLog.updateOne(claim, update);
  const business = await Business.findOne({ _id: businessId, status: 'active' });
  const campaign = await Campaign.findOne({ _id: campaignId, businessId, status: 'dispatched',
    automation: adapter.mode, approvedBy: { $ne: null }, expiresAt: { $gt: new Date() } });
  if (!business || !campaign || (adapter.permits && !adapter.permits(business, campaign))) {
    return finish({ status: 'suppressed', errorCategory: 'unavailable' });
  }
  // Check the remote template before issuing a coupon. The final customer
  // consent lookup must still happen after these network requests.
  if (adapter.verifyTemplate) {
    let compatible;
    try {
      compatible = await adapter.verifyTemplate();
    } catch {
      return finish({ status: 'failed', errorCategory: 'meta_verification' });
    }
    if (!compatible) return finish({ status: 'suppressed', errorCategory: 'template_incompatible' });
  }
  const code = generate();
  // A confirmed rejection can retry with a fresh code on the same coupon.
  const coupon = await Coupon.findOneAndUpdate({ businessId, customerId, campaignId, status: 'issued' },
    { uniqueCodeHash: hash(code), expiresAt: campaign.expiresAt, ...campaign.offerRules.toObject() },
    { upsert: true, returnDocument: 'after' });
  await finish({ couponId: coupon._id });
  const customer = await Customer.findOne({ ...audience(campaign, adapter, new Date()), _id: customerId });
  if (!customer || campaign.expiresAt <= new Date()) {
    await Coupon.deleteOne({ _id: coupon._id, businessId, status: 'issued' });
    return finish({ status: 'suppressed', errorCategory: 'ineligible', $unset: { couponId: 1 } });
  }

  let result;
  try {
    result = await adapter.send({ id: job.id, phone: customer.phoneE164, code, business, campaign });
  } catch {
    result = { status: 'uncertain', errorCategory: 'transport' };
  }
  const attempts = job.attempts + 1;
  if (result.status === 'retry') {
    result.status = attempts < 3 ? 'queued' : 'failed';
    result.nextAttemptAt = new Date(Date.now() + 30000 * 2 ** (attempts - 1));
  }
  await finish({ attempts, errorCategory: null, ...result });
}

function startWorker(adapter) {
  if (!adapter) return () => {};
  let stopped = false;
  let timer;
  let running;
  async function tick() {
    try { await enqueue(adapter); } catch { console.error('Campaign queue unavailable'); }
    if (stopped) return;
    try { await deliver(adapter); } catch { console.error('Message processing interrupted'); }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, 1000).unref();
  }
  running = tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
    return running;
  };
}
module.exports = { enqueue, deliver, startWorker };
