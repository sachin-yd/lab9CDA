import { createHmac } from 'node:crypto';

export const CUSTOMER_LINKS_COLLECTION = 'welcome_delivery_customer_links';

/** @param {unknown} value */
export function validateCustomerId(value) {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) {
    throw new Error('invalid_customer_id');
  }
  return id;
}

/** @param {unknown} value */
export function validateAttemptId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('invalid_attempt_id');
  return value;
}

/** @param {string} id @param {string} secret */
export function entityCustomerKey(id, secret) {
  return createHmac('sha256', secret).update(JSON.stringify(['customer-entity-v1', validateCustomerId(id)])).digest('hex');
}

/**
 * @param {import('@adobe/aio-lib-db').DbClient} client
 * @param {import('@adobe/aio-lib-db').Document} attempt
 * @param {string} key
 */
export async function linkCustomerAttempt(client, attempt, key) {
  const link = { _id: validateAttemptId(attempt._id), customer_key: key, event_at: attempt.event_at };
  if (!(link.event_at instanceof Date) || !Number.isFinite(link.event_at.getTime())) {
    throw new Error('invalid_history_record');
  }
  const links = client.collection(CUSTOMER_LINKS_COLLECTION);
  try {
    await links.insertOne(link);
  } catch (error) {
    const existing = await links.findOne({ _id: link._id });
    if (!existing) throw error;
    if (existing.customer_key !== key || !(existing.event_at instanceof Date) ||
        existing.event_at.getTime() !== link.event_at.getTime()) {
      throw new Error('customer_link_conflict');
    }
  }
}

/** @param {import('@adobe/aio-lib-db').Document} link @param {string} key @param {string} secret */
export function historyCursor(link, key, secret) {
  if (!(link.event_at instanceof Date) || !Number.isFinite(link.event_at.getTime())) throw new Error('invalid_history_record');
  const payload = Buffer.from(JSON.stringify([1, link.event_at.toISOString(), validateAttemptId(link._id)])).toString('base64url');
  const signature = createHmac('sha256', secret).update(JSON.stringify(['history-page-v1', key, payload])).digest('base64url');
  return `${payload}.${signature}`;
}

/** @param {unknown} value @param {string} key @param {string} secret */
export function parseHistoryCursor(value, key, secret) {
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new Error('invalid_history_cursor');
  }
  const [payload] = value.split('.');
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid_history_cursor');
  }
  if (!Array.isArray(data) || data.length !== 3 || data[0] !== 1 ||
      typeof data[1] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data[1])) {
    throw new Error('invalid_history_cursor');
  }
  const date = new Date(data[1]);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== data[1]) throw new Error('invalid_history_cursor');
  const link = { _id: validateAttemptId(data[2]), event_at: date };
  if (historyCursor(link, key, secret) !== value) throw new Error('invalid_history_cursor');
  return link;
}
