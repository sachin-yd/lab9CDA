const CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';
const TIMEOUT_MS = 5000;

/** @typedef {'upstream_rejected' | 'upstream_unavailable' | 'timeout' | 'network' | 'invalid_capture_response'} ErrorCategory */

export class WelcomeServiceError extends Error {
  /**
   * @param {ErrorCategory} category
   * @param {number} [status]
   */
  constructor(category, status) {
    super('Welcome service request failed');
    this.name = 'WelcomeServiceError';
    this.category = category;
    this.status = status;
  }
}

/** @param {unknown} value */
function captureUpdateUrl(value) {
  if (typeof value !== 'string') throw new WelcomeServiceError('invalid_capture_response');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== 'aisenseapi.com' ||
      url.username || url.password || url.port ||
      !url.pathname.startsWith('/services/v1/webhook_capture/') ||
      url.search || url.hash) {
    throw new WelcomeServiceError('invalid_capture_response');
  }
  return url.href;
}

/**
 * @param {string} url
 * @param {RequestInit} options
 * @param {boolean} [readJson]
 */
async function post(url, options, readJson = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST', ...options, redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) {
      throw new WelcomeServiceError(
        response.status >= 500 ? 'upstream_unavailable' : 'upstream_rejected', response.status,
      );
    }
    return readJson ? await response.json() : undefined;
  } catch (error) {
    if (error instanceof WelcomeServiceError) throw error;
    if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
      throw new WelcomeServiceError('timeout');
    }
    throw new WelcomeServiceError(error instanceof SyntaxError ? 'invalid_capture_response' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} email
 * @param {string} createdAt
 */
export async function notifyWelcome(email, createdAt) {
  const session = await post(CAPTURE_URL, {}, true);
  if (!session || typeof session !== 'object' ||
      !('capture_id' in session) || typeof session.capture_id !== 'string' ||
      !session.capture_id || session.capture_id.length > 256 ||
      !('update_url' in session) || typeof session.update_url !== 'string') {
    throw new WelcomeServiceError('invalid_capture_response');
  }
  let updateUrl;
  try {
    updateUrl = captureUpdateUrl(session.update_url);
  } catch {
    throw new WelcomeServiceError('invalid_capture_response');
  }

  await post(updateUrl, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, created_at: createdAt }),
  });
  return session.capture_id;
}
