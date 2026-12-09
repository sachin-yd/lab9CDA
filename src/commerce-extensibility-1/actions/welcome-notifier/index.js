import { notifyWelcome, WelcomeServiceError } from './aisense-client.js';
import { entityCustomerKey, linkCustomerAttempt, validateCustomerId } from './customer-history.js';
import {
  ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION, attemptId, connectHistory, customerKey,
} from './delivery-store.js';

/**
 * @typedef {import('@adobe/aio-lib-core-auth').TokenParams & {
 *   id?: string,
 *   source?: string,
 *   data?: { value?: { entity_id?: string | number, email?: string, created_at?: string, updated_at?: string, _isNew?: boolean } },
 *   WELCOME_CUSTOMER_KEY_SECRET?: string
 * }} WelcomeParams
 * @typedef {import('./delivery-store.js').DeliveryRecord} DeliveryRecord
 */

/** @param {WelcomeParams} params */
export async function main(params) {
  const value = params?.data?.value;
  const { email, created_at: createdAt, updated_at: updatedAt } = value ?? {};
  if (typeof email !== 'string' || !email.trim() ||
      typeof createdAt !== 'string' || !createdAt.trim() ||
      typeof updatedAt !== 'string' || !updatedAt.trim()) {
    console.error('welcome_notifier_invalid_payload');
    return { statusCode: 400, body: { error: 'invalid_payload' } };
  }
  if (value?._isNew === false || createdAt !== updatedAt) {
    return { statusCode: 200, body: { skipped: true, reason: 'customer_updated' } };
  }
  let customerId;
  try {
    customerId = value?.entity_id === undefined ? undefined : validateCustomerId(value.entity_id);
  } catch {
    console.error('welcome_notifier_invalid_customer_id');
    return { statusCode: 400, body: { error: 'invalid_customer_id' } };
  }

  const eventAt = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(createdAt)
    ? `${createdAt.replace(' ', 'T')}Z` : createdAt);
  if (!Number.isFinite(eventAt.getTime()) ||
      typeof params.id !== 'string' || !params.id.trim() ||
      typeof params.source !== 'string' || !params.source.trim()) {
    console.error('welcome_notifier_invalid_event_identity_or_timestamp');
    return { statusCode: 400, body: { error: 'invalid_event_identity_or_timestamp' } };
  }
  const secret = params.WELCOME_CUSTOMER_KEY_SECRET;
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    console.error('welcome_notifier_missing_customer_key_secret');
    return { statusCode: 500, body: { error: 'customer_key_secret_not_configured' } };
  }

  /** @type {DeliveryRecord} */
  const attempt = {
    _id: attemptId(params.source, params.id),
    customer_key: customerKey(params.source, email, secret),
    status: 'received',
    event_at: eventAt,
  };
  if (customerId === undefined) {
    console.warn('welcome_notifier_customer_link_missing', { attempt_id: attempt._id });
  }
  let client;
  let result;
  try {
    client = await connectHistory(params);
    result = await deliver(client, attempt, email, createdAt,
      customerId === undefined ? undefined : entityCustomerKey(customerId, secret));
  } catch {
    console.error('welcome_delivery_history_failed', { attempt_id: attempt._id });
    result = { statusCode: 503, body: { error: 'delivery_history_unavailable', attempt_id: attempt._id } };
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        console.error('welcome_database_close_failed', { attempt_id: attempt._id });
        result = { statusCode: 503, body: { error: 'delivery_history_unavailable', attempt_id: attempt._id } };
      }
    }
  }
  return result;
}

/**
 * @param {import('@adobe/aio-lib-db').DbClient} client
 * @param {DeliveryRecord} attempt
 * @param {string} email
 * @param {string} createdAt
 * @param {string | undefined} key
 */
async function deliver(client, attempt, email, createdAt, key) {
  const attempts = client.collection(ATTEMPTS_COLLECTION);
  const outcomes = client.collection(OUTCOMES_COLLECTION);
  try {
    await attempts.insertOne(attempt);
  } catch (error) {
    // An ambiguous insert must never be followed by another outbound notification.
    const existing = await attempts.findOne({ _id: attempt._id });
    if (!existing) throw error;
    if (existing.customer_key !== attempt.customer_key) throw new Error('customer_link_conflict');
    if (key !== undefined) await linkCustomerAttempt(client, existing, key);
    const outcome = await outcomes.findOne({ _id: attempt._id });
    const record = outcome ?? existing;
    return {
      statusCode: 200,
      body: {
        attempt_id: attempt._id, duplicate: true, status: record.status,
        ...(record.capture_id ? { capture_id: record.capture_id } : {}),
        ...(record.error_category ? { error_category: record.error_category } : {}),
      },
    };
  }
  if (key !== undefined) await linkCustomerAttempt(client, attempt, key);

  let captureId;
  try {
    captureId = await notifyWelcome(email, createdAt);
  } catch (error) {
    const category = error instanceof WelcomeServiceError ? error.category : 'notification_error';
    await outcomes.insertOne({
      ...attempt, status: 'failed', completed_at: new Date(), error_category: category,
    });
    console.error('welcome_notifier_failed', { attempt_id: attempt._id, category });
    return { statusCode: 502, body: { error: 'welcome_notification_failed', attempt_id: attempt._id } };
  }

  await outcomes.insertOne({
    ...attempt, status: 'delivered', capture_id: captureId, completed_at: new Date(),
  });
  return {
    statusCode: 200,
    body: { capture_id: captureId, attempt_id: attempt._id, status: 'delivered' },
  };
}
