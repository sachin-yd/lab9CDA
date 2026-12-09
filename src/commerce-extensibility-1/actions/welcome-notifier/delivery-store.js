import { createHash, createHmac } from 'node:crypto';
import auth from '@adobe/aio-lib-core-auth';
import libDb from '@adobe/aio-lib-db';
import { CUSTOMER_LINKS_COLLECTION } from './customer-history.js';

/**
 * @typedef {{
 *   _id: string,
 *   customer_key: string,
 *   status: 'received' | 'delivered' | 'failed',
 *   event_at: Date,
 *   completed_at?: Date,
 *   capture_id?: string,
 *   error_category?: import('./aisense-client.js').ErrorCategory | 'notification_error'
 * }} DeliveryRecord
 */

export const DATABASE_REGION = 'amer';
export const ATTEMPTS_COLLECTION = 'welcome_delivery_attempts';
export const OUTCOMES_COLLECTION = 'welcome_delivery_outcomes';

/** @param {import('@adobe/aio-lib-core-auth').TokenParams} params */
export async function connectHistory(params) {
  const token = await auth.generateAccessToken(params);
  const database = await libDb.init({ token: token.access_token, region: DATABASE_REGION });
  return database.connect();
}

/**
 * @param {string} source
 * @param {string} eventId
 */
export function attemptId(source, eventId) {
  return createHash('sha256').update(JSON.stringify([source, eventId])).digest('hex');
}

/**
 * @param {string} source
 * @param {string} email
 * @param {string} secret
 */
export function customerKey(source, email, secret) {
  return createHmac('sha256', secret)
    .update(JSON.stringify([source, email.trim().toLowerCase()])).digest('hex');
}

/** @param {import('@adobe/aio-lib-db').DbClient} client */
export async function setupHistory(client) {
  for (const name of [ATTEMPTS_COLLECTION, OUTCOMES_COLLECTION]) {
    await client.collection(name).createIndex(
      { customer_key: 1, event_at: -1 },
      { name: 'customer_event_desc' },
    );
  }
  await client.collection(CUSTOMER_LINKS_COLLECTION).createIndex(
    { customer_key: 1, event_at: -1, _id: -1 },
    { name: 'customer_event_attempt_desc' },
  );
}
