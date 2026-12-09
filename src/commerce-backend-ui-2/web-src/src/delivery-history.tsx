import { useEffect, useState } from "react";
import { useHostConnection, useIms, useMassActionContext } from "@adobe/aio-commerce-lib-admin-ui/web";
import actionUrls from "./config.json";
import { closeHistory, requestHistory, selectedCustomerId, type HistoryPage } from "./history-client";

export function DeliveryHistory() {
  const selection = useMassActionContext();
  const ims = useIms();
  const host = useHostConnection();
  const [cursor, setCursor] = useState<string>();
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState<HistoryPage>();
  const [error, setError] = useState("");
  const [closeError, setCloseError] = useState("");
  const [loading, setLoading] = useState(true);
  const [closing, setClosing] = useState(false);
  let customerId = "";
  let contextError = "";
  try {
    customerId = selectedCustomerId(selection.data?.selectedIds);
    if (selection.error || ims.error) contextError = "Open this view from the Customers grid with one customer selected.";
  } catch {
    contextError = "Select exactly one valid customer.";
  }
  const imsToken = ims.data?.imsToken ?? "";
  const imsOrgId = ims.data?.imsOrgId ?? "";
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setPage(undefined);
    if (contextError) {
      setError(contextError);
      setLoading(false);
      return () => controller.abort();
    }
    requestHistory({
      endpoint: actionUrls["welcome-history/delivery-history"], customerId, imsToken, imsOrgId, cursor,
      signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Unable to load delivery history. Check your access and try again.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [customerId, contextError, imsToken, imsOrgId, cursor, reload]);

  async function close() {
    setClosing(true);
    setCloseError("");
    try {
      await closeHistory(host.actions);
    } catch {
      setCloseError("Unable to close the view. Check the Admin host connection and try again.");
    } finally {
      setClosing(false);
    }
  }
  return <main className="delivery-history">
    <h1>Welcome Delivery History</h1>
    <p>Newest attempts first. This view contains delivery-tracking information only.</p>
    <p role="note">Only linked attempts are shown. Older history without a verified customer link is not included.</p>
    {loading && <p role="status">Loading delivery history...</p>}
    {error && <p role="alert">{error}</p>}
    {page && page.items.length === 0 && <p role="status">{cursor ? "No more attempts." : "No attempts yet in linked history."}</p>}
    {page && page.items.length > 0 && <table>
      <caption>Welcome notification attempts</caption>
      <thead><tr><th>Event time (UTC)</th><th>Status</th><th>Completed (UTC)</th><th>Capture ID</th><th>Error category</th><th>Attempt ID</th></tr></thead>
      <tbody>{page.items.map(item => <tr key={item.attempt_id}>
        <td>{item.event_at}</td><td>{item.status}</td><td>{item.completed_at ?? "-"}</td>
        <td>{item.capture_id ?? "-"}</td><td>{item.error_category ?? "-"}</td><td>{item.attempt_id}</td>
      </tr>)}</tbody>
    </table>}
    <div className="history-controls">
      <button disabled={loading} onClick={() => { setCursor(undefined); setReload(value => value + 1); }}>Refresh / first page</button>
      <button disabled={loading || !page?.next_cursor} onClick={() => setCursor(page?.next_cursor ?? undefined)}>Next page</button>
      <button disabled={closing} onClick={close}>{closing ? "Closing..." : "Close"}</button>
    </div>
    {closeError && <p role="alert">{closeError}</p>}
  </main>;
}
