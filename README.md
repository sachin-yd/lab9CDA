# Customer welcome notifier

The Commerce customer-save handler sends the event's `created_at` value to the
simulated welcome service. Updates are skipped. Delivery history uses App Builder
Database Storage, independently of the Commerce app-management State records.

## Stage setup

1. Add **App Builder Data Services API** with OAuth Server-to-Server credentials
   to the project's **Stage** workspace before downloading/importing its updated
   workspace configuration. Refresh the OAuth token after adding the API.
2. Select that workspace in the AIO CLI. Do not commit credentials.
3. Set `WELCOME_CUSTOMER_KEY_SECRET` in the deployment environment to a stable,
   cryptographically random secret of at least 32 characters. For example, generate
   one locally using `openssl rand -hex 32`, then save it securely. Do not rotate
   it casually: rotation changes the customer history lookup keys.
4. Run `npm ci`, then `aio app deploy`. Database auto-provisioning and all runtime
   connections use **amer**. The application manifest includes a private setup
   action so the application's post-deployment hook can create the indexes.
   The existing generated Commerce extension hooks are unchanged.

   For GitHub deployments, the Deploy step must map the `IMSORGID` environment
   secret to `AIO_PROJECT_ORG_IMS__ORG__ID`. The numeric `AIO_PROJECT_ORG_ID` is a
   different value and cannot replace it. The App Management post-deployment hook
   uses the IMS organization value to send the required `x-gw-ims-org-id` header.
   The Deploy step also passes `WELCOME_CUSTOMER_KEY_SECRET` to the notifier.
   The complete deployment configuration is validated before authentication and
   deployment without printing values.

   The App Management upgrade request requires organization name, project title,
   and workspace title in addition to the identifiers. Add these **Environment
   variables** (not credentials) under GitHub Settings > Environments:

   | Variable | Stage value from the workspace export |
   | --- | --- |
   | `AIO_PROJECT_ORG_NAME` | `project.org.name` |
   | `AIO_PROJECT_TITLE` | `project.title` |
   | `AIO_PROJECT_WORKSPACE_TITLE` | `project.workspace.title` |

   Configure them in `stage`, and in `stage-deploy` before switching to the
   reviewer-gated workflow. Production must use its own exact metadata when a
   release is authorized; do not populate or execute Production for this lab.
   Titles may differ from names, so the workflows require the exact values rather
   than substituting IDs or guessed labels. Keep the existing 15 credential
   settings as **Environment secrets**.

   The workflows use Node 24, `npm ci`, and CLI 11.2.0. They retain the supported
   Adobe 1.3.0 setup and 4.1.0 app actions. Those actions internally declare Node 20;
   GitHub currently runs them on Node 24 and can still report a deprecation warning.
   That warning is separate from the missing-metadata deployment failure.

   A workflow rerun uses its original commit. After correcting workflow inputs,
   deploy a newly reviewed commit through CI rather than rerunning the old failed
   commit. A failed post-deployment hook may leave actions already deployed, so
   verify Stage setup and installation after the successful replacement run.

The post-deployment hook invokes `welcome-storage/setup` using the selected CLI
workspace. The setup action and notifier both inject IMS credentials using
`include-ims-credentials: true`. The generated app-management installation action
does not open Database Storage and is not modified.

Auto-provisioning does not run with `aio app run` or `aio app dev`. For local
development, first provision the workspace database with
`aio app db provision --region amer`. That command can set `auto-provision: false`
in the manifest; retain `true` for automatic deployment provisioning.
After deploying the setup action, indexes can also be initialized with:

```sh
aio runtime action invoke welcome-storage/setup --blocking --result
aio app db index list welcome_delivery_attempts
aio app db index list welcome_delivery_outcomes
```

Index or authentication failures fail setup rather than reporting success.
Re-running setup with identical index definitions is safe.

## Immutable history and delivery guarantees

- The CloudEvents `source` and `id` form the event idempotency key. Both are
  required; there is no generated-ID or handler-time fallback.
- `welcome_delivery_attempts` stores one immutable `received` claim per attempt.
  Its `_id` is the SHA-256 digest of the event identity and is unique by the
  database's built-in `_id` index. An atomic insert claims the event before any
  outbound call.
- `welcome_delivery_outcomes` stores at most one immutable `delivered` or `failed`
  outcome with that same `_id`. Both collections index
  `{ customer_key: 1, event_at: -1 }`. Read the outcome when present; otherwise the
  attempt remains `received`.
- Documents contain only the deterministic ID, HMAC-SHA-256 customer key, status,
  event time, completion time, external capture ID, and bounded error category
  as applicable. Names, emails, raw event IDs, and upstream responses are not
  stored or logged. The HMAC includes the source and normalized email; the email
  is sent only to the welcome service.
- Redeliveries return the existing attempt/outcome without another capture
  session, notification, or history entry. Delivered responses include the
  `capture_id`; duplicate responses also include `duplicate: true`.
- Failed or interrupted attempts are **never resent**. A crash or uncertain
  database write can leave an attempt `received`, including when the external
  call succeeded but recording its outcome failed. This deliberately prioritizes
  avoiding duplicate sends over guaranteed delivery; it is not exactly-once
  delivery. Non-idempotent outbound POST requests are not automatically retried.

The existing customer-creation check compares `created_at` and `updated_at` and
also rejects an explicit `_isNew: false` if supplied. Equal timestamps alone
cannot distinguish an update within the same timestamp resolution; verify the
Commerce event's creation signal before relying on that check in production.
Malformed events and missing CloudEvents identity are rejected explicitly.
No database access or outbound call occurs for skipped updates.

Verify a simulated notification by fetching
`https://aisenseapi.com/services/v1/webhook_capture/{capture_id}`.

## Validation

```sh
npm test
npm run typecheck
aio app test
aio app build --no-web-assets
```

Tests use mocked Database Storage and HTTP clients, not live customer data.
The application and extension test hooks run the existing Node test suite through
`aio app test`; they do not substitute an empty Jest test directory.
