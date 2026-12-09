export type DeliveryAttempt = {
  attempt_id: string;
  status: "received" | "delivered" | "failed";
  event_at: string;
  completed_at?: string;
  capture_id?: string;
  error_category?: string;
};
export type HistoryPage = { items: DeliveryAttempt[]; next_cursor: string | null };

export function selectedCustomerId(ids: unknown): string {
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" ||
      !/^[1-9]\d{0,15}$/.test(ids[0]) || !Number.isSafeInteger(Number(ids[0]))) {
    throw new Error("Select exactly one valid customer.");
  }
  return ids[0];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function date(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}
const categories = new Set([
  "upstream_rejected", "upstream_unavailable", "timeout", "network", "invalid_capture_response", "notification_error",
]);
export function parseHistoryPage(value: unknown): HistoryPage {
  if (!object(value) || !Array.isArray(value.items) || value.items.length > 20 ||
      value.history_coverage !== "linked_attempts_only" ||
      (value.next_cursor !== null && (typeof value.next_cursor !== "string" ||
        value.next_cursor.length > 512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value.next_cursor)))) {
    throw new Error("Invalid delivery history response.");
  }
  const items = value.items.map((item: unknown): DeliveryAttempt => {
    if (!object(item) || typeof item.attempt_id !== "string" || !/^[a-f0-9]{64}$/.test(item.attempt_id) ||
        !date(item.event_at) || typeof item.status !== "string" ||
        !["received", "delivered", "failed"].includes(item.status) ||
        (item.status !== "received" && !date(item.completed_at))) {
      throw new Error("Invalid delivery history response.");
    }
    const common = { attempt_id: item.attempt_id, event_at: item.event_at };
    if (item.status === "delivered" && typeof item.capture_id === "string" &&
        /^[A-Za-z0-9_.-]{1,256}$/.test(item.capture_id) && date(item.completed_at)) {
      return { ...common, status: "delivered", completed_at: item.completed_at, capture_id: item.capture_id };
    }
    if (item.status === "failed" && typeof item.error_category === "string" &&
        categories.has(item.error_category) && date(item.completed_at)) {
      return { ...common, status: "failed", completed_at: item.completed_at, error_category: item.error_category };
    }
    if (item.status === "received") return { ...common, status: "received" };
    throw new Error("Invalid delivery history response.");
  });
  return { items, next_cursor: value.next_cursor };
}

export async function requestHistory(options: {
  endpoint: string; customerId: string; imsToken: string; imsOrgId: string;
  cursor?: string; signal: AbortSignal;
}): Promise<HistoryPage> {
  selectedCustomerId([options.customerId]);
  const url = new URL(options.endpoint);
  if (url.protocol !== "https:" || !/^[a-z0-9-]+\.(adobeio-static|adobeioruntime)\.net$/.test(url.hostname) ||
      url.pathname !== "/api/v1/web/welcome-history/delivery-history" ||
      url.username || url.password || url.search || url.hash || url.port ||
      !options.imsToken || !options.imsOrgId) {
    throw new Error("Delivery history connection is not configured.");
  }
  const response = await fetch(url, {
    method: "POST", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(15000)]),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.imsToken}`,
      "x-gw-ims-org-id": options.imsOrgId,
    },
    body: JSON.stringify({ customer_id: options.customerId, limit: 20,
      ...(options.cursor ? { cursor: options.cursor } : {}) }),
  });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403
    ? "You do not have permission to view delivery history." : "Unable to load delivery history. Try again.");
  return parseHistoryPage(await response.json());
}

export async function closeHistory(host: { close: () => Promise<void> } | null): Promise<void> {
  if (!host) throw new Error("The Admin host connection is unavailable.");
  try {
    await host.close();
  } catch {
    throw new Error("Unable to close the view. Try again.");
  }
}
