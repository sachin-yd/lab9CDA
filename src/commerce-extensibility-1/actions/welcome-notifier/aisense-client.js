const CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 5000;

function captureUpdateUrl(value) {
  if (typeof value !== 'string') throw new Error('Invalid capture response');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== 'aisenseapi.com' ||
      url.username || url.password || url.port ||
      !url.pathname.startsWith('/services/v1/webhook_capture/') ||
      url.search || url.hash) {
    throw new Error('Invalid capture response');
  }
  return url.href;
}

function isTransient(error) {
  return (typeof error.status === 'number' && error.status >= 500 && error.status <= 599) ||
    error.name === 'AbortError' || error.name === 'TimeoutError' ||
    error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' ||
    error.name === 'TypeError';
}

async function post(url, options, operation, captureId) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(url, { method: 'POST', ...options, signal: controller.signal });
      if (!response.ok) {
        const error = new Error('Remote request failed');
        error.status = response.status;
        throw error;
      }
      return response;
    } catch (error) {
      console.error('welcome_notifier_http_error', {
        operation, attempt, capture_id: captureId,
        errorType: error?.name ?? 'UnknownError', status: error?.status,
      });
      if (attempt === MAX_ATTEMPTS || !isTransient(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function notifyWelcome(email, createdAt) {
  const sessionResponse = await post(CAPTURE_URL, {}, 'create_capture');
  let session;
  try {
    session = await sessionResponse.json();
    if (typeof session?.capture_id !== 'string' || !session.capture_id ||
        typeof session.update_url !== 'string') {
      throw new Error('Invalid capture response');
    }
    session.update_url = captureUpdateUrl(session.update_url);
  } catch (error) {
    console.error('welcome_notifier_http_error', {
      operation: 'parse_capture', errorType: error?.name ?? 'UnknownError',
    });
    throw error;
  }

  await post(session.update_url, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, created_at: createdAt }),
  }, 'send_welcome', session.capture_id);
  return session.capture_id;
}
