'use strict';

const { resolveTxt } = require('node:dns').promises;
const { dkimVerify, arc } = require('mailauth');

// Only query the Naver ARC key observed on both original statements. Never
// resolve message-supplied domains, sender DKIM keys, links or SPF records.
async function verifyNaver(raw, sender, lookup = resolveTxt) {
  let unavailable = false;
  const options = {
    arcOnly: true,
    async resolver(name, type) {
      if (name !== 'arc-20180730._domainkey.naver.com' || type !== 'TXT') throw new Error('UNTRUSTED_KEY');
      try {
        return await lookup(name);
      } catch (error) {
        unavailable = true;
        throw error;
      }
    },
  };
  try {
    const message = await dkimVerify(raw, options);
    const result = await arc(message.arc, options);
    if (result.i !== 1 || result.status.result !== 'pass') return false;
    const seal = result.chain[0]['arc-seal'].parsed;
    const signature = result.chain[0]['arc-message-signature'].parsed;
    const signed = signature.h.value.toLowerCase().split(':').map(s => s.trim());
    const auth = result.authenticationResults;
    const domain = sender.split('@')[1];
    return [seal, signature].every(h => h.d.value === 'naver.com' && h.s.value === 'arc-20180730'
        && h.a.value === 'rsa-sha256') && !signature.l
      && ['from', 'subject', 'message-id'].every(name => signed.includes(name))
      && auth.mta === 'mx.naver.com' && auth.dmarc?.result === 'pass' && auth.dmarc.header?.from === domain
      && auth.dkim?.some(d => d.result === 'pass' && d.header?.i === '@' + domain);
  } catch {
    return false;
  } finally {
    if (unavailable) throw new Error('LEDGER_DNS_UNAVAILABLE');
  }
}

module.exports = { verifyNaver };
