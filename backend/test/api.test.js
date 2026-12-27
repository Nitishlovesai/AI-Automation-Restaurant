const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../src/app');
const seed = require('../src/seed');
const { Business, User, Customer, Session } = require('../src/models');

const api = request(app);
const base = '/api/v1';
const password = randomBytes(24).toString('hex');
const email = 'owner@town-kitchen.example';
const customer = { name: 'Demo Guest', phone: '9876543210', optIn: true };
const login = async email => (await api.post(base + '/auth/login')
  .send({ email, password }).expect(200)).body.data.token;
let mongo, owner, other, cashier, second;

before(async () => {
  const systemBinary = process.env.MONGOMS_SYSTEM_BINARY || execFileSync(
    process.platform === 'win32' ? 'where.exe' : 'which', ['mongod'], { encoding: 'utf8' }
  ).trim().split(/\r?\n/)[0];
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { systemBinary, version: '8.2.4' } });
  process.env.MONGODB_URI = mongo.getUri('town_kitchen_dev');
  process.env.SEED_OWNER_PASSWORD = password;
  await seed();
  await seed();
  assert.equal(await User.countDocuments(), 1);
  second = await Business.create({ businessCode: 'second', name: 'Second', phone: '000', address: 'Demo' });
  const demo = await User.findOne({ email }).select('+passwordHash');
  for (const role of ['owner', 'cashier']) {
    await User.create({ name: 'Test', email: role + '@second.example', businessId: second._id,
      role, passwordHash: demo.passwordHash });
  }
  owner = await login(email);
  other = await login('owner@second.example');
  cashier = await login('cashier@second.example');
});

after(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

test('hosting requires explicit database and an exact optional frontend origin', () => {
  const { config } = require('../src/db');
  assert.equal(config.parse({}).HOST, '127.0.0.1');
  assert.throws(() => config.parse({ NODE_ENV: 'production' }));
  assert.throws(() => config.parse({ RAILWAY_ENVIRONMENT_ID: 'test' }));
  assert.throws(() => config.parse({ FRONTEND_ORIGIN: '*' }));
  assert.throws(() => config.parse({ FRONTEND_ORIGIN: 'https://demo.example/path' }));
});

test('Railway startup, health check and browser preflight', async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const probe = require('node:net').createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = 'https://dashboard.example';
  const [, ...args] = require('../railway.json').deploy.startCommand.split(' ');
  const child = spawn(process.execPath, args, {
    cwd: require('node:path').join(__dirname, '..'), windowsHide: true,
    env: { ...process.env, NODE_ENV: 'production', RAILWAY_ENVIRONMENT_ID: 'test',
      MONGODB_URI: process.env.MONGODB_URI, PORT: String(port), FRONTEND_ORIGIN: origin,
      MESSAGING_MODE: 'off' }
  });
  t.after(() => { child.kill(); });
  const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(20000) });
  assert.ok(output.toString().includes('0.0.0.0:' + port));
  const remote = request('http://127.0.0.1:' + port);
  await remote.get('/health').expect(200, { data: { ready: true } });
  await remote.options('/api/v1/customers').set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .expect('Access-Control-Allow-Origin', origin).expect(204);
  const denied = await remote.get('/health').set('Origin', 'https://other.example');
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
});

test('health, invalid credentials, protected profile and logout', async () => {
  await api.get('/health').expect(200, { data: { ready: true } });
  await api.post(base + '/auth/login').send({ email, password: 'wrong' }).expect(401);
  await api.get(base + '/customers').expect(401);
  const token = await login(email);
  const me = () => api.get(base + '/auth/me').auth(token, { type: 'bearer' });
  const { body } = await me().expect(200);
  assert.equal(body.data.email, email);
  assert.equal(body.data.passwordHash, undefined);
  await api.post(base + '/auth/logout').auth(token, { type: 'bearer' }).expect(204);
  await me().expect(401);
});

const list = token => api.get(base + '/customers').set('Authorization', 'Bearer ' + token);
const create = (token, body) => api.post(base + '/customers')
  .set('Authorization', 'Bearer ' + token).send(body);
const consent = (token, id, action) => api.patch(base + '/customers/' + id + '/consent')
  .set('Authorization', 'Bearer ' + token).send({ action });

test('cashier denied and tenant overrides rejected', async () => {
  await list(cashier).expect(403);
  await create(cashier, customer).expect(403);
  await create(owner, { ...customer, businessId: second.id }).expect(400);
  await list(owner).query({ businessId: second.id }).expect(400);
  await create(owner, { ...customer, phone: '123' }).expect(400);
  await create(owner, { ...customer, optIn: 'true' }).expect(400);
});

const { Coupon, Redemption, MessageLog } = require('../src/models');
const { quote } = require('../src/offers');
const post = (path, body = {}, token = owner) => api.post(base + path)
  .set('Authorization', 'Bearer ' + token).send(body);
const get = (path, token = owner) => api.get(base + path).set('Authorization', 'Bearer ' + token);
const offerRules = { discountType: 'percent', discountValue: 20, terms: 'Minimum INR 100', minSubtotalPaise: 10000 };
const draft = () => ({
  name: 'Monday offer', templateName: 'monday_offer', offerRules,
  scheduledAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 86400000).toISOString()
});
async function schedule(body = draft()) {
  const response = await post('/campaigns', body).expect(201);
  const path = '/campaigns/' + response.body.data._id;
  await post(path + '/approve').expect(200);
  await post(path + '/schedule').expect(200);
  return path;
}

test('integer paise, half-up rounding, fixed amount and discount caps', () => {
  assert.equal(quote({ ...offerRules, discountValue: 50 }, 10001).discountPaise, 5001);
  assert.equal(quote({ ...offerRules, maxDiscountPaise: 500 }, 60000).discountPaise, 500);
  assert.equal(quote({ discountType: 'fixed', discountValue: 5000 }, 4999).payablePaise, 0);
});

test('approval gates, tenant boundaries, scheduling and cancellation', async () => {
  await post('/campaigns', draft(), cashier).expect(403);
  await post('/campaigns', { ...draft(), offerRules: { ...offerRules, discountValue: 105 } }).expect(400);
  const result = await post('/campaigns', draft()).expect(201);
  const path = '/campaigns/' + result.body.data._id;
  await get(path, other).expect(404);
  await post(path + '/approve', {}, other).expect(404);
  await post(path + '/schedule').expect(409);
  await post(path + '/mock-dispatch').expect(409);
  await post(path + '/approve').expect(200);
  await post(path + '/schedule').expect(200);
  await post(path + '/cancel').expect(200);
  await post(path + '/mock-dispatch').expect(409);
  const future = await schedule({ ...draft(), scheduledAt: new Date(Date.now() + 3600000).toISOString() });
  await post(future + '/mock-dispatch').expect(409);
});

test('Town Kitchen: opt-in, simulated dispatch, concurrent cashier redemption, report and STOP', async () => {
  const demo = await User.findOne({ email }).select('+passwordHash');
  await User.create({ businessId: demo.businessId, role: 'cashier', name: 'Demo Cashier',
    email: 'cashier@town.example', passwordHash: demo.passwordHash });
  const staff = await login('cashier@town.example');
  const guest = (await create(owner, { ...customer, phone: '9876543211' }).expect(201)).body.data;
  await create(owner, { name: 'Unknown', phone: '9876543212' }).expect(201);
  const path = await schedule();
  const response = await post(path + '/mock-dispatch').expect(200);
  assert.equal(response.body.data.length, 1);
  const [{ code, customerId }] = response.body.data;
  assert.equal(customerId, guest._id);
  await post(path + '/mock-dispatch').expect(409);
  await post(path + '/cancel').expect(409);
  assert.equal(await MessageLog.countDocuments({ status: 'simulated' }), 1);
  const input = { code, subtotalPaise: 60000 };
  await post('/coupons/verify', input, cashier).expect(404);
  await post('/coupons/verify', { code, subtotalPaise: 9999 }, staff).expect(422);
  const preview = await post('/coupons/verify', input, staff).expect(200);
  assert.equal(preview.body.data.discountPaise, 12000);
  assert.equal(preview.body.data.payablePaise, 48000);
  const bill = { ...input, billReference: 'TK-100' };
  await post('/coupons/redeem', { ...bill, payablePaise: 0 }, staff).expect(400);
  const results = await Promise.all([staff, owner].map(token => post('/coupons/redeem', bill, token)));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal(await Redemption.countDocuments(), 1);
  await post('/coupons/redeem', bill, staff).expect(409);
  await get('/reports' + path, other).expect(404);
  await get('/reports/overview', staff).expect(403);
  for (const url of ['/reports' + path, '/reports/overview']) {
    await get(url).expect(200, { data: { issued: 1, redeemed: 1, redemptionRate: 1,
      attributedSalesPaise: 48000, discountPaise: 12000, messageCounts: { simulated: 1 } } });
  }
  const next = await schedule();
  await consent(owner, guest._id, 'STOP').expect(200);
  await post(next + '/mock-dispatch').expect(200, { data: [] });
});

test('expired coupons fail both verification and confirmation', async () => {
  const guest = (await create(owner, { ...customer, phone: '9876543213' }).expect(201)).body.data;
  const path = await schedule();
  const [{ code }] = (await post(path + '/mock-dispatch').expect(200)).body.data;
  await Coupon.updateOne({ customerId: guest._id }, { expiresAt: new Date(0) });
  const input = { code, subtotalPaise: 60000 };
  await post('/coupons/verify', input).expect(410);
  await post('/coupons/redeem', { ...input, billReference: 'expired' }).expect(410);
});

test('concurrent normalized duplicates conflict only within the restaurant', async () => {
  const responses = await Promise.all([create(owner, customer),
    create(owner, { ...customer, phone: '+91 98765 43210' })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const guest = responses.find(r => r.status === 201).body.data;
  assert.equal(guest.phoneE164, '+919876543210');
  assert.equal(guest.marketingConsentStatus, 'opted_in');
  assert.equal(guest.consentSource, 'staff');
  assert.ok(guest.consentAt && guest.consentVersion);
  await list(other).expect(200, { data: [] });
  await create(other, customer).expect(201);
  await consent(other, guest._id, 'STOP').expect(404);
  assert.equal((await list(owner)).body.data[0].marketingConsentStatus, 'opted_in');
});

test('QR registration defaults to unknown, explicit opt-in and repeated STOP', async () => {
  const register = body => api.post(base + '/public/town-kitchen/register').send(body);
  const guest = { name: 'QR Guest', phone: '9123456789' };
  await register(guest).expect(201, { data: { registered: true } });
  const record = await Customer.findOne({ phoneE164: '+919123456789' });
  assert.equal(record.consentSource, 'qr');
  assert.equal(record.marketingConsentStatus, 'unknown');
  assert.ok(!record.consentAt);
  await consent(owner, record.id, 'OPT_IN').expect(200);
  const stop = await consent(owner, record.id, 'STOP').expect(200);
  assert.equal(stop.body.data.marketingConsentStatus, 'opted_out');
  assert.equal(stop.body.data.consentSource, 'staff');
  assert.equal(stop.body.data.optOutSource, 'STOP');
  assert.ok(stop.body.data.optedOutAt && stop.body.data.consentAt);
  await register({ ...guest, optIn: true }).expect(409);
  await consent(owner, record.id, 'STOP').expect(200, stop.body);
  await register({ ...customer, phone: '9988776655' }).expect(201);
  assert.ok(await Customer.exists({ consentSource: 'qr', marketingConsentStatus: 'opted_in' }));
});

const { enqueue, deliver } = require('../src/worker');
const { provider, mock } = require('../src/providers');
const { createHmac } = require('node:crypto');

const webhook = base + '/webhooks/whatsapp';
const signed = (events, account = '222') => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: account,
    changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, ...events } }] }] });
  const signature = createHmac('sha256', process.env.META_APP_SECRET).update(body).digest('hex');
  return api.post(webhook).type('json').set('X-Hub-Signature-256', 'sha256=' + signature).send(body);
};

async function queueOne(adapter) {
  const result = await post('/campaigns', { ...draft(), automation: adapter.mode }, other).expect(201);
  const campaignId = result.body.data._id;
  const path = '/campaigns/' + campaignId;
  await post(path + '/approve', {}, other).expect(200);
  await post(path + '/schedule', {}, other).expect(200);
  await post(path + '/mock-dispatch', {}, other).expect(409);
  await Promise.all([enqueue(adapter), enqueue(adapter)]);
  assert.equal(await MessageLog.countDocuments({ campaignId }), 1);
  return () => MessageLog.findOne({ campaignId });
}

test('scheduled mock dispatch, one claim and valid coupon', async () => {
  const log = await queueOne(mock);
  let calls = 0;
  let code;
  const adapter = { ...mock, async send(input) {
    calls++;
    code = input.code;
    return mock.send(input);
  } };
  await Promise.all([deliver(adapter), deliver(adapter)]);
  assert.equal(calls, 1);
  assert.equal((await log()).status, 'simulated');
  await post('/coupons/verify', { code, subtotalPaise: 60000 }, cashier).expect(200);
});

test('throttle backoff, bounded retries and ambiguous transport failures', async () => {
  const log = await queueOne(mock);
  const throttle = { ...mock, send: async () => ({ status: 'retry' }) };
  await deliver(throttle);
  await deliver(throttle);
  assert.equal((await log()).attempts, 1);
  for (let i = 0; i < 2; i++) {
    await MessageLog.updateOne({ _id: (await log())._id }, { nextAttemptAt: new Date(0) });
    await deliver(throttle);
  }
  assert.equal((await log()).status, 'failed');
  assert.equal((await log()).attempts, 3);
  const pending = await queueOne(mock);
  await deliver({ ...mock, send: async () => { throw new Error('timeout'); } });
  await deliver(mock);
  assert.equal((await pending()).status, 'uncertain');
});

test('signed STOP suppresses queued sends and replay cannot undo fresh consent', async () => {
  process.env.META_APP_SECRET = randomBytes(24).toString('hex');
  process.env.META_VERIFY_TOKEN = randomBytes(24).toString('hex');
  await Business.updateOne({ _id: second._id }, { whatsapp: { phoneNumberId: '111', businessAccountId: '222' } });
  await api.get(webhook).query({ 'hub.mode': 'subscribe', 'hub.verify_token': process.env.META_VERIFY_TOKEN,
    'hub.challenge': '1234' }).expect(200, '1234');
  await api.get(webhook).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong',
    'hub.challenge': '1234' }).expect(403);
  await api.post(webhook).send({}).expect(403);
  const log = await queueOne(mock);
  const guest = await Customer.findOne({ businessId: second._id });
  const event = { messages: [{ id: 'stop-1', from: guest.phoneE164.slice(1), text: { body: ' stop ' } }] };
  await signed(event).set('X-Hub-Signature-256', 'sha256=' + '0'.repeat(64)).expect(403);
  await signed(event, '333').expect(200);
  assert.equal((await Customer.findById(guest._id)).marketingConsentStatus, 'opted_in');
  await signed(event).expect(200);
  const stopped = await Customer.findById(guest._id);
  assert.equal(stopped.marketingConsentStatus, 'opted_out');
  await signed(event).expect(200);
  assert.equal((await Customer.findById(guest._id)).optedOutAt.getTime(), stopped.optedOutAt.getTime());
  assert.equal(await require('../src/models').WebhookReceipt.countDocuments({
    businessId: second._id, eventId: 'stop-1'
  }), 1);
  await deliver(mock);
  assert.equal((await log()).status, 'suppressed');
  assert.equal((await log()).attempts, 0);
  await consent(other, guest.id, 'OPT_IN').expect(200);
  await signed(event).expect(200);
  assert.equal((await Customer.findById(guest._id)).marketingConsentStatus, 'opted_in');
});

test('Meta test mode requires approval, restricts recipient and handles duplicate out-of-order statuses', async () => {
  assert.equal(provider({}), null);
  assert.throws(() => provider({ MESSAGING_MODE: 'meta_test' }));
  const guest = await Customer.findOne({ businessId: second._id });
  let calls = 0;
  const adapter = provider({
    META_APP_SECRET: process.env.META_APP_SECRET, META_VERIFY_TOKEN: process.env.META_VERIFY_TOKEN,
    MESSAGING_MODE: 'meta_test', META_TEST_APPROVED: 'yes', META_GRAPH_VERSION: 'v23.0',
    META_PHONE_NUMBER_ID: '111', META_WABA_ID: '222', META_TEMPLATE: 'monday_offer',
    META_LANGUAGE: 'en_US', META_ACCESS_TOKEN: randomBytes(16).toString('hex'), META_TEST_RECIPIENT: guest.phoneE164
  }, async (url, options) => {
    if (url.includes('/phone_numbers?')) return Response.json({ data: [{ id: '111' }] });
    if (url.includes('/message_templates?')) return Response.json({ data: [{
      name: 'monday_offer', language: 'en_US', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Your code is {{1}}' }]
    }] });
    calls++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.to, guest.phoneE164.slice(1));
    assert.equal(payload.template.name, 'monday_offer');
    return Response.json({ messages: [{ id: 'wamid.test' }] });
  });
  assert.equal((await adapter.send({ phone: '+10000000000' })).status, 'suppressed');
  const log = await queueOne(adapter);
  await deliver(adapter);
  assert.equal(calls, 1);
  assert.equal((await log()).status, 'accepted');
  for (const status of ['sent','delivered','read','read','sent','failed']) {
    await signed({ statuses: [{ id: 'wamid.test', status }] }).expect(200);
  }
  assert.equal((await log()).status, 'read');
});

test('first admin is unique, password hashed and role protected', async () => {
  const initialize = require('../src/init-admin');
  const input = { ADMIN_NAME: 'Test Admin', ADMIN_EMAIL: 'admin@demo.example', ADMIN_PASSWORD: password };
  await assert.rejects(initialize({ ...input, ADMIN_PASSWORD: 'short' }));
  const results = await Promise.allSettled([initialize(input),
    initialize({ ...input, ADMIN_EMAIL: 'alternate@demo.example' })]);
  assert.equal(results.filter(r => r.value === true).length, 1);
  assert.equal(await initialize(input), false);
  assert.equal(await User.countDocuments({ role: 'platform_admin' }), 1);
  const admin = await User.findOne({ role: 'platform_admin' }).select('+passwordHash');
  assert.notEqual(admin.passwordHash, password);
  assert.ok(!admin.businessId);
  await api.get(base + '/businesses').expect(401);
  for (const token of [owner, cashier]) {
    await get('/businesses', token).expect(403);
    await post('/businesses', {}, token).expect(403);
    await api.patch(base + '/businesses/' + second.id).auth(token, { type: 'bearer' })
      .send({ status: 'disabled' }).expect(403);
  }
});

test('invitation expiry, replacement, revocation and access checks', async () => {
  const { Invitation } = require('../src/models');
  const path = '/cashiers/invitations';
  const input = { name: 'Test Staff', email: 'staff-invite@example.com' };
  const accept = token => api.post(base + '/invitations/accept').send({ token, password });
  await post(path, input, cashier).expect(403);
  await post(path, { ...input, businessId: second.id }).expect(400);
  await post(path, { ...input, role: 'platform_admin' }).expect(400);
  await post(path, { ...input, email }).expect(409);
  const issue = async () => (await post(path, input).expect(201)).body.data;
  const first = await issue();
  const replacement = await issue();
  await accept(first.token).expect(410);
  const revoke = '/invitations/' + replacement.invitationId + '/revoke';
  await post(revoke, {}, other).expect(404);
  await post(revoke, {}, cashier).expect(403);
  await post(revoke).expect(204);
  await accept(replacement.token).expect(410);
  const expired = await issue();
  await Invitation.updateOne({ _id: expired.invitationId }, { expiresAt: new Date(0) });
  await accept(expired.token).expect(410);
  assert.equal(await User.countDocuments({ email: input.email }), 0);
});

let platformToken;
test('admin onboarding validates data, isolates secrets and audits service status', async () => {
  const { AuditLog } = require('../src/models');
  const admin = await User.findOne({ role: 'platform_admin' });
  const token = await login(admin.email);
  platformToken = token;
  const input = { name: 'Demo Cafe', businessCode: 'Demo-Cafe', address: 'Demo Lane', phone: '9876543210' };
  const add = body => post('/businesses', body, token);
  const edit = (id, body) => api.patch(base + '/businesses/' + id)
    .auth(token, { type: 'bearer' }).send(body);
  for (const invalid of [{ phone: '123' }, { businessCode: 'a/b' }, { name: ' ' },
    { address: '' }, { status: 'invalid' }, { whatsapp: {} }, { role: 'owner' }]) {
    await add({ ...input, ...invalid }).expect(400);
  }
  const cafe = (await add(input).expect(201)).body.data;
  assert.equal(cafe.phone, '+919876543210');
  assert.equal(cafe.businessCode, 'demo-cafe');
  assert.equal(cafe.status, 'active');
  await add({ ...input, businessCode: 'demo-cafe' }).expect(409);
  await add({ ...input, businessCode: 'town-kitchen' }).expect(409);
  await edit('invalid', { name: 'New' }).expect(400);
  await edit(new mongoose.Types.ObjectId(), { name: 'New' }).expect(404);
  for (const invalid of [{}, { businessCode: 'other' }, { whatsapp: {} }, { status: 'wrong' }]) {
    await edit(cafe._id, invalid).expect(400);
  }
  await Business.updateOne({ _id: cafe._id }, { 'whatsapp.credentialReference': 'private-reference' });
  const records = (await get('/businesses', token).expect(200)).body.data;
  assert.ok(records.some(b => b.businessCode === 'town-kitchen'));
  assert.ok(records.every(b => !b.whatsapp));
  const changed = await edit(cafe._id, { status: 'disabled', name: 'New Cafe' }).expect(200);
  assert.equal(changed.body.data.name, 'New Cafe');
  assert.equal(changed.body.data.whatsapp, undefined);
  await api.post(base + '/public/demo-cafe/register').send(customer).expect(404);
  await edit(cafe._id, { status: 'active' }).expect(200);
  await api.post(base + '/public/demo-cafe/register').send(customer).expect(201);
  const logs = await AuditLog.find({ businessId: cafe._id }).sort({ _id: 1 });
  assert.deepEqual(logs.map(log => log.status), ['active','disabled','active']);
  assert.ok(logs.every(log => log.actorId.equals(admin._id)));
  assert.equal(logs[1].previousStatus, 'active');
  assert.ok(!JSON.stringify(logs).includes(input.phone));
  await edit(second.id, { status: 'disabled' }).expect(200);
  await list(other).expect(401);
  await list(cashier).expect(401);
  await list(owner).expect(200);
});

test('WhatsApp mapping is admin-only, verified, unique and redacted', async t => {
  const { AuditLog } = require('../src/models');
  const settings = {
    MESSAGING_MODE: 'off', META_GRAPH_VERSION: 'v23.0', META_PHONE_NUMBER_ID: '55555',
    META_WABA_ID: '44444', META_TEMPLATE: 'hello_world', META_LANGUAGE: 'en_US',
    META_ACCESS_TOKEN: randomBytes(32).toString('hex')
  };
  const previous = { ...process.env };
  Object.assign(process.env, settings);
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  let state = 'expired';
  const requests = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    requests.push(opts.method);
    assert.equal(opts.method, 'GET');
    assert.equal(new URL(url).hostname, 'graph.facebook.com');
    assert.equal(opts.headers.Authorization, 'Bearer ' + settings.META_ACCESS_TOKEN);
    if (state === 'expired') return Response.json({ error: {
      code: 190, message: settings.META_ACCESS_TOKEN
    } }, { status: 401 });
    if (url.includes('/phone_numbers?')) return Response.json({
      data: [{ id: state === 'wrong' ? '999' : process.env.META_PHONE_NUMBER_ID }]
    });
    return Response.json({ data: [{ name: 'hello_world', language: 'en_US',
      status: 'APPROVED', components: [{ type: 'BODY', text: 'Hello World' }] }] });
  });
  const route = business => '/businesses/' + business.id + '/whatsapp';
  const town = await Business.findOne({ businessCode: 'town-kitchen' });
  const cafe = await Business.findOne({ businessCode: 'demo-cafe' });
  const path = route(town);
  const ids = { phoneNumberId: settings.META_PHONE_NUMBER_ID, businessAccountId: settings.META_WABA_ID };
  const bind = (url, input = ids, token = platformToken) =>
    api.patch(base + url).auth(token, { type: 'bearer' }).send(input);
  await api.get(base + path).expect(401);
  await get(path, owner).expect(403);
  await bind(path, ids, owner).expect(403);
  await bind(path, { ...ids, accessToken: 'forbidden' }).expect(400);
  await bind(path, { ...ids, phoneNumberId: '777' }).expect(422);
  await bind(route(second)).expect(409);
  process.env.MESSAGING_MODE = 'meta_test';
  await bind(path).expect(409);
  process.env.MESSAGING_MODE = 'off';
  assert.equal(requests.length, 0);
  const expired = await bind(path).expect(502);
  assert.ok(!expired.text.includes(settings.META_ACCESS_TOKEN));
  state = 'wrong';
  await bind(path).expect(422);
  assert.equal((await get(path, platformToken)).body.data.mapped, false);
  state = 'ok';
  const preview = await post(path + '/verify', {}, platformToken).expect(200);
  assert.equal(preview.body.data.template, 'static_only');
  assert.equal(preview.body.data.couponCompatible, false);
  await bind(path).expect(200);
  await bind(path).expect(200);
  await bind(route(cafe)).expect(409);
  const status = await get(path, platformToken).expect(200);
  assert.equal(status.body.data.matchesConfiguredSender, true);
  assert.ok(!status.text.includes(ids.phoneNumberId));
  process.env.META_PHONE_NUMBER_ID = '777';
  await bind(path, { ...ids, phoneNumberId: '777' }).expect(409);
  const mapped = await Business.findById(town._id);
  assert.equal(mapped.whatsapp.phoneNumberId, ids.phoneNumberId);
  assert.equal(mapped.whatsapp.credentialReference, 'env:META_ACCESS_TOKEN');
  const logs = await AuditLog.find({ businessId: town._id, action: 'whatsapp.mapped' });
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify([mapped, logs]).includes(settings.META_ACCESS_TOKEN));
  assert.ok(requests.every(method => method === 'GET'));
});

test('manual hello requires approval and sends once without coupons or marketing signup', async t => {
  const { HelloTest } = require('../src/models');
  const town = await Business.findOne({ businessCode: 'town-kitchen' });
  const path = '/businesses/' + town.id + '/whatsapp/hello-test';
  const input = { recipient: '+12025550123', consentForOneHello: true };
  const settings = {
    MESSAGING_MODE: 'off', META_TEST_APPROVED: 'no', META_GRAPH_VERSION: 'v23.0',
    META_PHONE_NUMBER_ID: '55555', META_WABA_ID: '44444', META_TEMPLATE: 'hello_world',
    META_LANGUAGE: 'en_US', META_ACCESS_TOKEN: randomBytes(32).toString('hex'),
    META_TEST_RECIPIENT: input.recipient, META_APP_SECRET: randomBytes(24).toString('hex'),
    META_VERIFY_TOKEN: randomBytes(24).toString('hex')
  };
  const previous = { ...process.env };
  Object.assign(process.env, settings);
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const outgoing = [];
  let approved = false;
  let timeout = false;
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.includes('/phone_numbers?')) return Response.json({ data: [{ id: '55555' }] });
    if (url.includes('/message_templates?')) return Response.json({ data: [{
      name: 'hello_world', language: 'en_US', status: approved ? 'APPROVED' : 'PENDING',
      components: [{ type: 'BODY', text: 'Hello World' }]
    }] });
    outgoing.push(JSON.parse(opts.body));
    if (timeout) throw new Error('Simulated network timeout');
    return Response.json({ messages: [{ id: 'wamid.hello' }] });
  });
  await post(path, input, owner).expect(403);
  await post(path, input, platformToken).expect(400);
  process.env.META_TEST_APPROVED = 'yes';
  await post(path, { ...input, consentForOneHello: false }, platformToken).expect(400);
  await post(path, { ...input, recipient: '+12025550124' }, platformToken).expect(403);
  await post(path, input, platformToken).expect(422);
  assert.equal(outgoing.length, 0);
  approved = true;
  const results = await Promise.all([1,2].map(() => post(path, input, platformToken)));
  assert.deepEqual(results.map(r => r.status).sort(), [202,409]);
  assert.equal(outgoing.length, 1);
  assert.deepEqual(outgoing[0].template, { name: 'hello_world', language: { code: 'en_US' } });
  assert.equal(outgoing[0].to, input.recipient.slice(1));
  assert.equal(await Customer.countDocuments({ phoneE164: input.recipient }), 0);
  const record = await HelloTest.findOne({ businessId: town._id });
  assert.equal(record.status, 'accepted');
  for (const status of ['sent', 'delivered', 'read', 'delivered']) {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '44444',
      changes: [{ field: 'messages', value: { metadata: { phone_number_id: '55555' },
        statuses: [{ id: 'wamid.hello', status, biz_opaque_callback_data: 'hello:' + record.id }] } }] }] });
    const signature = createHmac('sha256', settings.META_APP_SECRET).update(body).digest('hex');
    await api.post(webhook).type('json').set('X-Hub-Signature-256', 'sha256=' + signature).send(body).expect(200);
  }
  const result = await get(path, platformToken).expect(200);
  assert.equal(result.body.data.status, 'read');
  assert.ok(!result.text.includes(input.recipient));
  assert.ok(!result.text.includes('wamid.hello'));
  // Reset only this temporary fixture to exercise a separate timeout scenario.
  await HelloTest.deleteOne({ _id: record._id });
  timeout = true;
  const uncertain = await post(path, input, platformToken).expect(202);
  assert.equal(uncertain.body.data.status, 'uncertain');
  await post(path, input, platformToken).expect(409);
  assert.equal(outgoing.length, 2);
});

test('incompatible Meta templates stop before coupon creation or dispatch', async () => {
  const { templateStatus } = require('../src/meta-check');
  const settings = { META_TEMPLATE: 'offer', META_LANGUAGE: 'en_US' };
  const template = { name: 'offer', language: 'en_US', status: 'APPROVED', category: 'MARKETING',
    components: [{ type: 'BODY', text: 'Offer {{1}}' }] };
  const check = extra => templateStatus([{ ...template, ...extra }], settings);
  assert.equal(check({}), 'coupon_compatible');
  assert.equal(check({ status: 'PENDING' }), 'not_approved');
  assert.equal(check({ language: 'hi' }), 'name_or_language_missing');
  assert.equal(check({ category: 'UTILITY' }), 'unsupported');
  assert.equal(check({ components: [{ type: 'BODY', text: 'Offer {{1}} {{2}}' }] }), 'unsupported');
  const adapter = { mode: 'meta_test', verifyTemplate: async () => false,
    send: async () => assert.fail('Unexpected send') };
  const campaign = (await post('/campaigns', { ...draft(), automation: 'meta_test' }).expect(201)).body.data;
  const path = '/campaigns/' + campaign._id;
  await post(path + '/approve').expect(200);
  await post(path + '/schedule').expect(200);
  await enqueue(adapter);
  await deliver(adapter);
  assert.ok(await MessageLog.exists({ campaignId: campaign._id, errorCategory: 'template_incompatible' }));
  assert.equal(await Coupon.countDocuments({ campaignId: campaign._id }), 0);
});

test('admin invites owner, owner manages only own cashiers, disabling revokes old sessions', async () => {
  const { Invitation, AuditLog } = require('../src/models');
  const admin = await login((await User.findOne({ role: 'platform_admin' })).email);
  const cafe = await Business.findOne({ businessCode: 'demo-cafe' });
  const path = '/businesses/' + cafe.id + '/owner-invitations';
  const manager = { name: 'Cafe Owner', email: 'manager@cafe.example' };
  const employee = { name: 'Cafe Staff', email: 'cashier@cafe.example' };
  const accept = (token, extra = {}) => api.post(base + '/invitations/accept')
    .send({ token, password, ...extra });
  await post(path, manager, owner).expect(403);
  await post('/businesses/' + second.id + '/owner-invitations', manager, admin).expect(404);
  const invite = (await post(path, manager, admin).expect(201)).body.data;
  const stored = await Invitation.findById(invite.invitationId).select('+tokenHash');
  assert.notEqual(stored.tokenHash, invite.token);
  await accept(invite.token, { role: 'platform_admin' }).expect(400);
  await accept(invite.token, { password: 'short' }).expect(400);
  const attempts = await Promise.all([accept(invite.token), accept(invite.token)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 410]);
  const boss = await login(manager.email);
  const me = (await get('/auth/me', boss).expect(200)).body.data;
  assert.equal(me.businessId, cafe.id);
  assert.equal(me.role, 'owner');
  const issued = (await post('/cashiers/invitations', employee, boss).expect(201)).body.data;
  const joined = (await accept(issued.token).expect(201)).body.data;
  assert.equal(joined.role, 'cashier');
  const staff = await login(employee.email);
  await get('/cashiers', staff).expect(403);
  await list(staff).expect(403);
  const roster = (await get('/cashiers', boss).expect(200)).body.data;
  assert.deepEqual(roster.map(r => r._id), [joined._id]);
  assert.equal(roster[0].passwordHash, undefined);
  const change = (token, status, target = joined._id) => api.patch(base + '/cashiers/' + target)
    .auth(token, { type: 'bearer' }).send({ status });
  await change(owner, 'disabled').expect(404);
  await change(boss, 'disabled', me._id).expect(404);
  await change(staff, 'disabled').expect(403);
  await change(boss, 'disabled').expect(200);
  await get('/auth/me', staff).expect(401);
  await change(boss, 'active').expect(200);
  await get('/auth/me', staff).expect(401);
  assert.equal(await AuditLog.countDocuments({ entityId: joined._id, action: 'cashier.status' }), 2);
  for (const token of [admin, boss]) await post('/auth/logout', {}, token).expect(204);
});

test('disabled restaurant and expired sessions cannot access customers', async () => {
  await Business.updateOne({ _id: second._id }, { status: 'disabled' });
  await list(other).expect(401);
  await api.post(base + '/public/second/register').send(customer).expect(404);
  await Session.updateMany({}, { expiresAt: new Date(0) });
  await list(owner).expect(401);
});




