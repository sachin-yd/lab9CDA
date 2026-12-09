import { entityCustomerKey, linkCustomerAttempt, validateAttemptId, validateCustomerId } from '../welcome-notifier/customer-history.js';
import { ATTEMPTS_COLLECTION, connectHistory } from '../welcome-notifier/delivery-store.js';

/**
 * @param {import('@adobe/aio-lib-core-auth').TokenParams & {
 *   attempt_id?: unknown, customer_id?: unknown, WELCOME_CUSTOMER_KEY_SECRET?: string
 * }} params
 */
export async function main(params) {
  const secret = params.WELCOME_CUSTOMER_KEY_SECRET;
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    console.error('welcome_history_link_secret_not_configured');
    return { statusCode: 500, body: { error: 'customer_key_secret_not_configured' } };
  }
  let id, key;
  try {
    id = validateAttemptId(params.attempt_id);
    key = entityCustomerKey(validateCustomerId(params.customer_id), secret);
  } catch {
    console.error('welcome_history_link_invalid_request');
    return { statusCode: 400, body: { error: 'invalid_history_link' } };
  }
  let client, result;
  try {
    client = await connectHistory(params);
    const attempt = await client.collection(ATTEMPTS_COLLECTION).findOne(
      { _id: id }, { projection: { _id: 1, event_at: 1 } },
    );
    if (!attempt) {
      console.error('welcome_history_link_attempt_not_found');
      result = { statusCode: 404, body: { error: 'attempt_not_found' } };
    } else {
      await linkCustomerAttempt(client, { _id: id, event_at: attempt.event_at }, key);
      result = { statusCode: 200, body: { linked: true, attempt_id: id } };
    }
  } catch {
    console.error('welcome_history_link_failed');
    result = { statusCode: 503, body: { error: 'history_link_failed' } };
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        console.error('welcome_history_link_close_failed');
        result = { statusCode: 503, body: { error: 'history_link_failed' } };
      }
    }
  }
  return result;
}
