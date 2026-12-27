const { z } = require('zod');
const { fail } = require('./http');

const identifier = z.string().regex(/^\d{1,32}$/);
const metaSettings = z.object({
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.0$/),
  META_PHONE_NUMBER_ID: identifier,
  META_WABA_ID: identifier,
  META_TEMPLATE: z.string().regex(/^[a-z0-9_]{1,512}$/),
  META_LANGUAGE: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
  META_ACCESS_TOKEN: z.string().trim().min(1)
});

// Screen the approved template against the actual coupon payload, without sending it.
function templateStatus(templates, settings) {
  const template = templates.find(t => t.name === settings.META_TEMPLATE &&
    t.language === settings.META_LANGUAGE);
  if (!template) return 'name_or_language_missing';
  if (template.status !== 'APPROVED') return 'not_approved';
  const parts = template.components || [];
  const body = parts.find(part => part.type === 'BODY');
  if (!body || typeof body.text !== 'string') return 'unsupported';
  if (parts.some(part => part.type !== 'BODY' && !(
    ['HEADER', 'FOOTER'].includes(part.type) &&
    (!part.format || part.format === 'TEXT') && !part.text?.includes('{{')
  ))) return 'unsupported';
  const variables = body.text.match(/{{[^{}]*}}/g) || [];
  if (!variables.length) return 'static_only';
  if (template.category !== 'MARKETING' || template.parameter_format === 'NAMED' ||
      variables.length !== 1 || variables[0] !== '{{1}}') return 'unsupported';
  return 'coupon_compatible';
}

async function inspect(settings, request = fetch) {
  const config = metaSettings.parse(settings);
  async function read(path) {
    const url = 'https://graph.facebook.com/' + config.META_GRAPH_VERSION + '/' +
      config.META_WABA_ID + '/' + path;
    let response, json;
    try {
      response = await request(url, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + config.META_ACCESS_TOKEN }
      });
      json = await response.json();
    } catch {
      fail(502, 'Meta verification unavailable');
    }
    if (!response.ok || !Array.isArray(json?.data)) {
      if (json?.error?.code === 190) fail(502, 'Meta access token invalid or expired');
      fail(502, 'Meta verification failed');
    }
    return json;
  }
  const phones = await read('phone_numbers?fields=id&limit=100');
  if (!phones.data.some(phone => phone.id === config.META_PHONE_NUMBER_ID)) {
    if (phones.paging?.next) fail(502, 'Sender verification incomplete');
    fail(422, 'Sender not found on configured WhatsApp account');
  }
  const templates = await read('message_templates?fields=name,status,language,components,category,parameter_format&limit=100&name=' +
    encodeURIComponent(config.META_TEMPLATE));
  const template = templateStatus(templates.data, config);
  if (templates.paging?.next && template === 'name_or_language_missing') {
    fail(502, 'Template verification incomplete');
  }
  return { senderVerified: true, template, couponCompatible: template === 'coupon_compatible' };
}

module.exports = { identifier, metaSettings, inspect, templateStatus };
