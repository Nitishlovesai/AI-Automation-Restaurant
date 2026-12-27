const { z } = require('zod');
const { parsePhoneNumberFromString } = require('libphonenumber-js/max');

module.exports = z.string().trim().max(30).transform((value, ctx) => {
  const phone = parsePhoneNumberFromString(value, { defaultCountry: 'IN', extract: false });
  if (!phone?.isValid() || phone.ext) {
    ctx.addIssue({ code: 'custom', message: 'Invalid phone' });
    return z.NEVER;
  }
  return phone.number;
});
