const { createHash, randomBytes } = require('node:crypto');
const { z } = require('zod');
const { fail } = require('./http');

const paise = z.int().positive().max(1000000000);
const rules = z.strictObject({
  discountType: z.enum(['percent', 'fixed']),
  discountValue: paise,
  minSubtotalPaise: paise.or(z.literal(0)).default(0),
  maxDiscountPaise: paise.optional(),
  terms: z.string().trim().min(1).max(500)
}).refine(r => r.discountType !== 'percent' || r.discountValue <= 100);

function quote(offer, subtotalPaise) {
  if (subtotalPaise < offer.minSubtotalPaise) fail(422, 'Minimum bill amount required');
  const raw = offer.discountType === 'percent'
    ? Math.round(subtotalPaise * offer.discountValue / 100)
    : offer.discountValue;
  const discountPaise = Math.min(subtotalPaise, raw, offer.maxDiscountPaise ?? Infinity);
  return { subtotalPaise, discountPaise, payablePaise: subtotalPaise - discountPaise };
}

const generate = () => randomBytes(10).toString('hex').toUpperCase();
const hash = code => createHash('sha256').update(code.toUpperCase()).digest('hex');

module.exports = { paise, rules, quote, generate, hash };
