'use strict';

const limit = 16384;
const fields = ['app', 'title', 'subtitle', 'body', 'notification_at', 'received_at'];

function validDate(value) {
  const match = /^(\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || value.startsWith('0000')) return false;
  const local = Date.parse(match[1] + 'Z');
  return Number.isFinite(local) && new Date(local).toISOString().startsWith(match[1]);
}

function validId(id) {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)-[1-9]\d{8}$/.exec(id);
  if (!parts) return false;
  const [, year, month, day, hour, minute, second] = parts;
  return validDate(year + '-' + month + '-' + day + 'T' + hour + ':' + minute + ':' + second + 'Z');
}

function normalize(data, allowLegacy) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string' || !value.isWellFormed()) return null;
    if (!fields.includes(key) && key !== 'event_id' && key !== 'subtitle ') return null;
  }
  if ('subtitle ' in data && 'subtitle' in data && data.subtitle !== data['subtitle ']) return null;
  const result = {};
  for (const key of fields) {
    const value = key === 'subtitle' ? data.subtitle ?? data['subtitle '] : data[key];
    if (typeof value !== 'string') return null;
    result[key] = value;
  }
  if (result.app !== '토스' || (!result.title.trim() && !result.body.trim())) return null;
  if (!validDate(result.notification_at) || !validDate(result.received_at)) return null;
  if ('event_id' in data) {
    if (!validId(data.event_id)) return null;
    result.event_id = data.event_id;
  } else if (!allowLegacy) return null;
  return result;
}

module.exports = { limit, normalize };
