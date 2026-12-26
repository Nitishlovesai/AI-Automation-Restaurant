const { z } = require('zod');

const mock = {
  mode: 'mock',
  async send({ id }) {
    return { status: 'simulated', providerMessageId: 'mock-' + id };
  }
};

function provider(env, request = fetch) {
  if (!env.MESSAGING_MODE || env.MESSAGING_MODE === 'off') return null;
  if (env.MESSAGING_MODE === 'mock') return mock;
  const digits = z.string().regex(/^\d+$/);
  const config = z.object({
    MESSAGING_MODE: z.literal('meta_test'),
    META_TEST_APPROVED: z.literal('yes'),
    META_GRAPH_VERSION: z.string().regex(/^v\d+\.0$/),
    META_TEST_RECIPIENT: z.string().regex(/^\+[1-9]\d{7,14}$/),
    META_PHONE_NUMBER_ID: digits, META_WABA_ID: digits,
    META_TEMPLATE: z.string().regex(/^[a-z0-9_]+$/),
    META_LANGUAGE: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
    META_ACCESS_TOKEN: z.string().min(1),
    META_APP_SECRET: z.string().min(16),
    META_VERIFY_TOKEN: z.string().min(16)
  }).parse(env);

  return {
    mode: 'meta_test',
    recipient: config.META_TEST_RECIPIENT,
    permits(business, campaign) {
      return business.whatsapp?.phoneNumberId === config.META_PHONE_NUMBER_ID &&
        business.whatsapp.businessAccountId === config.META_WABA_ID &&
        campaign.templateName === config.META_TEMPLATE && !campaign.mediaUrl;
    },
    async send({ phone, code, business, campaign }) {
      if (phone !== config.META_TEST_RECIPIENT || !this.permits(business, campaign)) {
        return { status: 'suppressed', errorCategory: 'configuration' };
      }
      const url = 'https://graph.facebook.com/' + config.META_GRAPH_VERSION +
        '/' + config.META_PHONE_NUMBER_ID + '/messages';
      const response = await request(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + config.META_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: phone.slice(1), type: 'template',
          template: { name: config.META_TEMPLATE, language: { code: config.META_LANGUAGE },
            components: [{ type: 'body', parameters: [{ type: 'text', text: code }] }] }
        })
      });
      if (response.status === 429) return { status: 'retry', errorCategory: 'throttled' };
      if (response.status >= 500 || response.status === 408) return { status: 'uncertain' };
      if (!response.ok) return { status: 'failed', errorCategory: 'rejected' };
      const id = (await response.json()).messages?.[0]?.id;
      return typeof id === 'string' && id ? { status: 'accepted', providerMessageId: id }
        : { status: 'uncertain' };
    }
  };
}
module.exports = { provider, mock };
