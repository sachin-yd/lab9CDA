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
4. Run `npm ci`, then deploy the reviewed commit through the GitHub Stage workflow
   (not a local deployment). Database auto-provisioning and all runtime
   connections use **amer**. The application manifest includes a private setup
   action so the application's post-deployment hook can create the indexes.
   The existing generated Commerce extension hooks are unchanged.

   For GitHub deployments, the Deploy step must map the `IMSORGID` environment
   secret to `AIO_PROJECT_ORG_IMS__ORG__ID`. The numeric `AIO_PROJECT_ORG_ID` is a
   different value and cannot replace it. The SDK 2.1 post-deployment hook
   uses the IMS organization value in `x-org-id` headers when calling the
   Commerce App Management Service. The previous SDK 2.0 hook called the Runtime
   installation action directly using `x-gw-ims-org-id`.
   The Deploy step also passes `WELCOME_CUSTOMER_KEY_SECRET` to the notifier.
   The complete deployment configuration is validated before authentication and
   deployment without printing values.

   Deployment preflight also requires organization name, project title,
   and workspace title in addition to the identifiers. These labels fixed the
   previous SDK 2.0 upgrade request and remain validated deployment provenance.
   Add these **Environment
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

### Missing customer-key secret at runtime

`customer_key_secret_not_configured` means the notifier received a missing,
empty, or shorter-than-32-character `WELCOME_CUSTOMER_KEY_SECRET`. It stops
before database access or notification; it does not mean the customer account
was not saved.

GitHub Environment secrets are available to workflow steps, not to local CLI
commands. A later local deployment without that secret can overwrite the
Runtime action's default input with an empty value even after a successful CI
deployment. Both the application and Commerce extension now check the secret
in `pre-app-deploy`, including extension-only deployments, and fail before
changing Runtime. The check accepts the CLI's local `.env` or the workflow
environment without printing values.

For GitHub-only deployment, rerun the Stage workflow for the reviewed commit
using the existing stable `WELCOME_CUSTOMER_KEY_SECRET` in the job's GitHub
Environment. Then redeliver the failed event and inspect I/O Events Debug
Tracing. Do not generate a replacement secret or add it to the customer event:
changing the secret changes customer lookup keys. Runtime encrypts stored
action parameters; `aio runtime action get` can confirm a parameter name but
cannot verify the decrypted secret's length. Never paste action parameters,
credential exports, or real customer payloads into logs or chat.

The post-deployment hook invokes `welcome-storage/setup` using the selected CLI
workspace. The setup, notifier, history, and private migration actions inject IMS credentials using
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
aio app db index list welcome_delivery_customer_links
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
  is sent only to the welcome service. A separate immutable customer link uses an
  entity-ID-derived HMAC; neither the entity ID nor email is stored in that link.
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

## Admin delivery history

The Admin UI SDK adds **Welcome Delivery History** to Customers grid mass actions.
Select exactly one customer. `aclProtected: true` makes Commerce generate a
dedicated ACL for this action; grant it only to the intended Admin roles.
The view path is `#/delivery-history`, matching the SDK's hash router. Commerce
appends this to the extension entrypoint as `index.html#/delivery-history`.
A leading `/delivery-history` instead requests `index.html/delivery-history`
from the static server and returns 404 before the view can load.
The view uses the SDK's selected entity ID, IMS credentials, and host connection.
It sends a POST to the App Builder-generated `welcome-history/delivery-history`
URL with `Authorization: Bearer ...` and `x-gw-ims-org-id` headers. Tokens are kept
in memory only; the view neither displays nor logs them.

The web action requires Adobe authentication and IMS credentials, checks the
workspace organization, and rejects arbitrary filter objects or unknown inputs.
Runtime's `final` annotation protects configured credential/secret inputs against
request overrides. The action accepts a positive, canonical customer ID, a page
limit from 1 to 50 (default 20), and an optional signed cursor bound to that
customer. It derives the one-way lookup key server-side. Every query is assembled
from validated scalars with explicit projection and bounded result sizes.
Newest event time comes first, with descending attempt ID as a stable tie-breaker.

Only attempt ID, status, event/completion times, external capture ID, and bounded
error category are returned or rendered. A failed read or connection cleanup
returns an explicit 503, not an empty page. The UI separates loading, no linked
attempts, and errors, offers refresh and pagination, aborts stale requests, and
closes through the host connection. Commerce ACL protects the entry point;
the web endpoint's authentication is IMS/workspace-org based, not a separate
Commerce-role authorization check.

### Existing-history migration

Existing email/source-derived attempt and outcome keys remain unchanged.
`welcome_delivery_customer_links` adds one immutable document per attempt:
`{ _id: attemptId, customer_key: entityIdHmac, event_at }`.
It has the unique built-in `_id` index and the compound
`{ customer_key: 1, event_at: -1, _id: -1 }` index. Future new-account events must
include `data.value.entity_id`; the Commerce subscription now requests that field.
The notifier writes the link before sending. A link write failure stops delivery;
redelivery can resolve the link but never resends an already-claimed attempt.
While the manual upgrade is pending, older subscriptions and queued events can
omit `entity_id`. Those events retain the original notification and deduplication
behavior, emit a bounded missing-link warning, and remain unlinked rather than
guessing customer ownership. Malformed supplied entity IDs are still rejected.

An old HMAC cannot be reversed. Do not guess ownership from a customer's current
email. Only backfill an attempt when a trusted source proves its exact customer
entity ID. The private `welcome-storage/link-history` action adds that link
without changing history or sending a notification. It refuses conflicting
remappings. No mappings have been assumed or automatically applied.

After verifying the selected CLI workspace is **Stage**, place verified pairs
in a local JSON file outside the repository, containing only:

```json
[{"attempt_id":"<64-character lowercase attempt hash>","customer_id":"123"}]
```

Then run:

```sh
node scripts/link-history.cjs /absolute/path/to/verified-mappings.json
```

The runner validates the complete batch before invoking actions, stops on an
unconfirmed result, and prints only bounded progress/errors. Re-running confirmed
links is safe. The view always warns that unlinked legacy attempts are excluded;
an empty page means **no linked attempts**, not proof that no legacy delivery exists.
Use one Commerce customer-ID domain per App Builder workspace. Multiple Commerce
instances with overlapping entity IDs require a trusted tenant scope first.

### Stage activation and acceptance

1. Commit reviewed source, lockfile, and generated Commerce artifacts; deploy
   through the GitHub Stage workflow with the **existing** customer-key secret.
   Backend UI extension deployments are protected by the same secret guard.
2. Complete the Commerce Stage app upgrade so the subscription includes
   `entity_id` and the Admin UI/ACL configuration is refreshed. This feature is
   app version **1.1.1**, including the corrected hash-route registration.
   Deploying changed source under the same `metadata.version` is insufficient:
   the Adobe SDK returns `already-current` without updating the installed config.
   Check the post-deployment upgrade result, not only the Runtime deployment.
   Keep the existing association; do not uninstall the app just to refresh its UI.
   The app uses upgrade-capable SDK **2.1.0** and explicit **manual** upgrade mode.
   After Stage deployment, go to **Apps > App Management**, open the available
   upgrade for **Customer Welcome Notifier**, review the plan, and start it.
   Wait for completion before checking the Customers Actions dropdown.
3. Grant the generated Welcome Delivery History ACL to the intended Admin role.
   Check that a denied role cannot open the view.
4. Register a synthetic Stage customer, verify the capture ID, and open history
   from that customer in the grid. Check newest-first display, empty history for
   another customer, pagination, and host close. Verify denied/missing IMS tokens
   are rejected. Do not use real customer payloads in release evidence.

These are required live Stage checks; local mocks/builds do not prove Commerce
installation or role grants. No Production deployment or automatic backfill is
part of this change.

If the Customers Actions dropdown shows only standard entries, compare the live
app-config response with the installed configuration. Runtime can advertise the
new view while Commerce still has the old installation. Finish the versioned
upgrade, grant the generated ACL to the Admin role, sign out/in, and select exactly
one customer. CLI-generated `.aws.tmp.creds.json` contains temporary credentials
and must not be committed.

## Validation

```sh
npm test
npm run typecheck
aio app test
aio app build
npm run verify:artifacts
```

Tests use mocked Database Storage and HTTP clients, not live customer data.
The application and extension test hooks run the existing Node test suite through
`aio app test`; they do not substitute an empty Jest test directory.
The full build includes Admin web assets; `--no-web-assets` is not sufficient for
this feature. Browser acceptance can use a mocked Adobe host, but real Commerce
ACL/authentication and installation still require the Stage checks above.

The dependency audit currently reports 14 existing advisory findings (10 moderate,
4 high). Their package versions were unchanged by the Admin scaffold. This change
does not claim a clean dependency audit; handle those separately before release.

### CI artifact verification and secret scanning

Every pull request, push to `main`, and published release runs the shared
`secret_scan.yml` job before application checks or deployment. It installs
Gitleaks **8.30.1**, scans full Git history with redacted output, and fails on a
finding. The scan does not receive Stage or Production secrets, run application
code, or upload source or credential files. It also runs for fork pull requests.

Pull requests run `npm ci`, `npm test`, type checking, `aio app test`, the Adobe
Build action (`aio app build`), and `npm run verify:artifacts` without workspace
credentials. The existing Stage-authenticated matrix runs only for trusted,
same-repository pull requests after those checks pass. No PR job deploys.

After each build, `npm run verify:artifacts` runs the installed Adobe
`aio-commerce-lib-app generate all` command. It rejects generated manifest,
runtime action, extension configuration, or package import alias drift. New
generated files, including ignored files, must be included in the reviewed commit.
The verifier prints file paths, not raw diffs. It regenerates files in the
working tree: if it fails, inspect the changes, confirm they match
`app.commerce.config.ts`, and commit the reviewed generated output. Do not edit
generated files by hand. Stage and Production deployment cannot proceed if
either the scan or artifact verification fails.

For the same history scan locally, install the pinned Gitleaks version and run:

```sh
gitleaks git . --redact --no-banner --ignore-gitleaks-allow --log-opts="--all"
```

The history scan covers commits, not uncommitted files. Commit only reviewed
changes, scan before pushing, and never commit `.env`, `.aio`, or workspace
credential exports. These gates do not by themselves configure GitHub reviewers,
complete the separate `stage-deploy` environment, or authorize a Production run.
