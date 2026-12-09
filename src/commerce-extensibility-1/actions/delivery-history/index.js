import {
  CUSTOMER_LINKS_COLLECTION, entityCustomerKey, historyCursor, parseHistoryCursor,
  validateAttemptId, validateCustomerId,
} from '../welcome-notifier/customer-history.js';
import { ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION, connectHistory } from '../welcome-notifier/delivery-store.js';

const REQUEST_KEYS = new Set([
  'customer_id', 'limit', 'cursor', 'WELCOME_CUSTOMER_KEY_SECRET', '__ims_oauth_s2s', '__ims_env',
  '__ow_headers', '__ow_method', '__ow_path', '__ow_query', '__ow_body',
]);
const ERROR_CATEGORIES = new Set([
  'upstream_rejected', 'upstream_unavailable', 'timeout', 'network', 'invalid_capture_response', 'notification_error',
]);
const PROJECTION = {
  _id: 1, customer_key: 1, event_at: 1, completed_at: 1, status: 1, capture_id: 1, error_category: 1,
};
/**
 * @typedef {import('@adobe/aio-lib-core-auth').TokenParams & {
 *   customer_id?: unknown, limit?: unknown, cursor?: unknown, WELCOME_CUSTOMER_KEY_SECRET?: string,
 *   __ow_method?: string, __ow_headers?: Record<string, string>
 * }} HistoryParams
 */

/** @param {unknown} value */
function timestamp(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error('invalid_history_record');
  return value.toISOString();
}

/** @param {import('@adobe/aio-lib-db').Document} attempt @param {import('@adobe/aio-lib-db').Document | undefined} outcome */
function publicAttempt(attempt, outcome) {
  const record = outcome ?? attempt;
  if (attempt.status !== 'received' || typeof record.status !== 'string' ||
      !['received', 'delivered', 'failed'].includes(record.status) ||
      (outcome && (record._id !== attempt._id || record.customer_key !== attempt.customer_key ||
        timestamp(record.event_at) !== timestamp(attempt.event_at) || record.status === 'received'))) {
    throw new Error('invalid_history_record');
  }
  const result = {
    attempt_id: validateAttemptId(attempt._id), status: record.status, event_at: timestamp(attempt.event_at),
    ...(outcome ? { completed_at: timestamp(outcome.completed_at) } : {}),
  };
  if (record.status === 'delivered') {
    if (typeof record.capture_id !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(record.capture_id)) {
      throw new Error('invalid_history_record');
    }
    return { ...result, capture_id: record.capture_id };
  }
  if (record.status === 'failed') {
    if (typeof record.error_category !== 'string' || !ERROR_CATEGORIES.has(record.error_category)) {
      throw new Error('invalid_history_record');
    }
    return { ...result, error_category: record.error_category };
  }
  return result;
}

/** @param {HistoryParams} params */
export async function main(params) {
  const headers = Object.fromEntries(Object.entries(params.__ow_headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  const credentials = '__ims_oauth_s2s' in params ? params.__ims_oauth_s2s : undefined;
  const org = credentials && ('org_id' in credentials ? credentials.org_id : credentials.orgId);
  if (typeof headers.authorization !== 'string' || !/^Bearer \S+$/i.test(headers.authorization) ||
      typeof headers['x-gw-ims-org-id'] !== 'string') {
    console.error('welcome_history_unauthorized');
    return { statusCode: 401, body: { error: 'unauthorized' } };
  }
  if (!org || headers['x-gw-ims-org-id'].toLowerCase() !== org.toLowerCase()) {
    console.error('welcome_history_forbidden');
    return { statusCode: 403, body: { error: 'forbidden' } };
  }
  if (params.__ow_method?.toLowerCase() !== 'post') {
    console.error('welcome_history_method_not_allowed');
    return { statusCode: 405, headers: { Allow: 'POST' }, body: { error: 'method_not_allowed' } };
  }
  const secret = params.WELCOME_CUSTOMER_KEY_SECRET;
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    console.error('welcome_history_secret_not_configured');
    return { statusCode: 500, body: { error: 'customer_key_secret_not_configured' } };
  }
  let key, limit, cursor;
  try {
    if (Object.keys(params).some(name => !REQUEST_KEYS.has(name))) throw new Error('invalid_history_request');
    key = entityCustomerKey(validateCustomerId(params.customer_id), secret);
    const requestedLimit = params.limit ?? 20;
    if ((typeof requestedLimit !== 'number' && typeof requestedLimit !== 'string') ||
        !/^[1-9]\d?$/.test(String(requestedLimit))) throw new Error('invalid_history_limit');
    limit = Number(requestedLimit);
    if (limit > 50) throw new Error('invalid_history_limit');
    cursor = params.cursor === undefined ? undefined : parseHistoryCursor(params.cursor, key, secret);
  } catch {
    console.error('welcome_history_invalid_request');
    return { statusCode: 400, body: { error: 'invalid_history_request' } };
  }
  let client;
  let result;
  try {
    client = await connectHistory(params);
    const filter = {
      customer_key: key,
      ...(cursor ? { $or: [
        { event_at: { $lt: cursor.event_at } },
        { event_at: cursor.event_at, _id: { $lt: cursor._id } },
      ] } : {}),
    };
    const links = await client.collection(CUSTOMER_LINKS_COLLECTION).find(filter, {
      sort: { event_at: -1, _id: -1 }, limit: limit + 1,
      projection: { _id: 1, customer_key: 1, event_at: 1 }, maxTimeMS: 5000,
    }).toArray();
    const page = links.slice(0, limit);
    for (const link of page) {
      validateAttemptId(link._id);
      timestamp(link.event_at);
      if (link.customer_key !== key) throw new Error('invalid_history_record');
    }
    const ids = page.map(link => link._id);
    const attempts = ids.length ? await client.collection(ATTEMPTS_COLLECTION).find(
      { _id: { $in: ids } }, { projection: PROJECTION, limit: limit, maxTimeMS: 5000 },
    ).toArray() : [];
    const outcomes = ids.length ? await client.collection(OUTCOMES_COLLECTION).find(
      { _id: { $in: ids } }, { projection: PROJECTION, limit: limit, maxTimeMS: 5000 },
    ).toArray() : [];
    const items = page.map(link => {
      const attempt = attempts.find(record => record._id === link._id);
      if (!attempt || timestamp(attempt.event_at) !== timestamp(link.event_at)) throw new Error('invalid_history_record');
      return publicAttempt(attempt, outcomes.find(record => record._id === link._id));
    });
    result = {
      statusCode: 200, headers: { 'Cache-Control': 'no-store' },
      body: {
        items, next_cursor: links.length > limit ? historyCursor(page[page.length - 1], key, secret) : null,
        history_coverage: 'linked_attempts_only',
      },
    };
  } catch {
    console.error('welcome_history_storage_unavailable');
    result = { statusCode: 503, body: { error: 'delivery_history_unavailable' } };
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        console.error('welcome_history_close_failed');
        result = { statusCode: 503, body: { error: 'delivery_history_unavailable' } };
      }
    }
  }
  return result;
}
