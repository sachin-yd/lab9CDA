import { notifyWelcome } from './aisense-client.js';

export async function main(params) {
  const value = params?.data?.value;
  const { email, created_at: createdAt, updated_at: updatedAt } = value ?? {};
  if (typeof email !== 'string' || !email.trim() ||
      typeof createdAt !== 'string' || !createdAt.trim() ||
      typeof updatedAt !== 'string' || !updatedAt.trim()) {
    return { statusCode: 200, body: { skipped: true, reason: 'invalid_payload' } };
  }
  if (createdAt !== updatedAt) {
    return { statusCode: 200, body: { skipped: true, reason: 'customer_updated' } };
  }

  try {
    const capture_id = await notifyWelcome(email, createdAt);
    return { statusCode: 200, body: { capture_id } };
  } catch (error) {
    console.error('welcome_notifier_failed', {
      operation: 'notify_welcome', errorType: error?.name ?? 'UnknownError',
      status: error?.status,
    });
    return { statusCode: 502, body: { error: 'welcome_notification_failed' } };
  }
}
