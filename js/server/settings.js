// Settings and the USD/TWD refresh.

import * as db from '../db.js';
import { route } from './router.js';
import { fetchUSDTWDRate } from './market.js';
import { HttpError, badRequest, body, persistRate, storedUSDTWDRate } from './util.js';

async function refreshRate() {
  let r;
  try {
    r = await fetchUSDTWDRate();
  } catch (e) {
    throw new HttpError(502, 'fetch forex: ' + e.message);
  }
  const previous = storedUSDTWDRate();
  return { usd_twd_rate: r.rate, usd_twd_rate_updated_at: persistRate(r.rate, r.at), previous };
}

function updateSettings(req) {
  const s = body(req);
  if (s === null || typeof s !== 'object' || Array.isArray(s)) throw badRequest('invalid JSON: expected object');
  for (const [k, v] of Object.entries(s)) {
    // Values are stored as strings, but the settings form sends usd_twd_rate as a number
    if (v !== null && typeof v === 'object') throw badRequest(`invalid JSON: value of ${k} must be a string`);
    db.setSetting(k, v == null ? '' : String(v));
  }
  return { status: 'updated' };
}

route('GET', '/api/settings', () => db.allSettings());
route('PUT', '/api/settings', updateSettings);
route('POST', '/api/settings/refresh-rate', refreshRate);
