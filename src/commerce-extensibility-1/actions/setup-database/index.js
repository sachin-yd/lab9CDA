import { connectHistory, setupHistory } from '../welcome-notifier/delivery-store.js';

/** @param {import('@adobe/aio-lib-core-auth').TokenParams} params */
export async function main(params) {
  let client;
  try {
    client = await connectHistory(params);
    await setupHistory(client);
    return { statusCode: 200, body: { configured: true, region: 'amer' } };
  } catch {
    console.error('welcome_database_setup_failed', { category: 'storage_unavailable' });
    throw new Error('Welcome delivery database setup failed');
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        console.error('welcome_database_close_failed', { category: 'storage_unavailable' });
        throw new Error('Welcome delivery database connection cleanup failed');
      }
    }
  }
}
