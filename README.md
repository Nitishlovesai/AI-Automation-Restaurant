# AI-Automation-Restaurant

See the [post-deployment checklist](POST_DEPLOYMENT_PLAN.md) for onboarding, WhatsApp testing, the dashboard and the first pilot.

Restaurant WhatsApp Automation | Phases 1 to 3

Local Express and MongoDB API for Town Kitchen. External messaging is disabled by default.

## Railway staging deployment

Use one Railway service for the API. Connect this GitHub repository on `main`.
Set both paths in the service settings before deploying. The config file path is
relative to the repository root even when the build runs inside `backend`.

| Setting | Value |
| --- | --- |
| Root Directory | `/backend` |
| Railway Config File | `/backend/railway.json` |
| Watch Paths | `/backend/**` (defined in railway.json) |
| Builder | Railpack, automatic Node install |
| Start command | `node src/server.js` (defined in railway.json) |
| Health check | `/health` (defined in railway.json) |

Set service variables in Railway. Keep secrets out of source control.

- Set `NODE_ENV=production` and `MESSAGING_MODE=off` for the first deployment.
- Set `MONGODB_URI` to a private connection string for a dedicated MongoDB Atlas staging database. Include the database name, grant the app database read/write and index creation access, and allow the service's outbound connection in Atlas. Transactions require a replica set. Localhost points to the Railway container.
- Leave `PORT` to Railway. The API listens on all interfaces in hosted mode. Use a single replica for the in-process rate limits and worker.
- Leave `FRONTEND_ORIGIN` unset until a browser dashboard needs cross-origin access. Then supply its exact origin, e.g. `https://dashboard.example.com`, without a path or trailing slash.
- Leave Meta credentials and seed passwords unset for initial health checks. The demo and seed scripts are for local use only.

Generate an HTTPS domain in Railway Networking and open `/health`. Expect HTTP 200 and `{"data":{"ready":true}}` after database connection and index setup. This check does not create a restaurant or owner. Provision accounts separately before testing login. A future sibling frontend can deploy independently from the same repo.

See [Railway monorepo configuration](https://docs.railway.com/deployments/monorepo).

## Platform admin and restaurant onboarding

Use a MongoDB replica set. Business changes and audit records commit together.
From the backend directory, verify that `MONGODB_URI` points to the intended database.
For staging, use the same database as the Railway service. The local demo database is separate.

1. Set `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` privately for the one-time command. Use a unique password of 12 to 128 characters. The command can read the ignored backend/.env file. Keep the password out of command arguments, Git and chat.
2. Run `npm run admin:init` once. Remove the three admin variables afterwards. This command refuses repeat initialization and never resets a password. Starting the API does not run it.
3. In Postman, send `POST /api/v1/auth/login` with JSON fields `email` and `password`. Use the returned `data.token` as a Bearer token for the following requests. Confirm `GET /api/v1/auth/me` shows `platform_admin`.
4. Send `POST /api/v1/businesses` with fictional details such as the following. Do not call or message the example number.

```json
{
  "name": "Town Kitchen",
  "businessCode": "town-kitchen",
  "address": "Demo Lane, Gopalganj",
  "phone": "+12025550123"
}
```

5. Expect 201. Save `data._id`. Codes are unique, lowercased and fixed after creation to preserve QR links. Phone numbers default to India and are stored in international format.
6. Send `GET /api/v1/businesses` for up to 50 restaurants. Use `?before=<last_id>` for the next page.
7. Send `PATCH /api/v1/businesses/<id>` with `{"status":"disabled"}` to suspend access or `{"status":"active"}` to restore it. Name, address and phone are also editable. This blocks staff access while disabled. Existing unexpired sessions can resume after reactivation.

Restaurant creation does not provision staff accounts or link WhatsApp credentials. The public signup form only registers customers.

## Owner and cashier invitations

Use the API base path `/api/v1` and a Bearer token except when accepting an invitation.

| Caller | Method and path | Request |
| --- | --- | --- |
| Platform admin | POST /businesses/:id/owner-invitations | name and email |
| Owner | POST /cashiers/invitations | name and email |
| Original issuing role | POST /invitations/:id/revoke | empty body |
| Invitee | POST /invitations/accept | token and password |
| Owner | GET /cashiers | optional before cursor for the next 50 |
| Owner | PATCH /cashiers/:id | status of active or disabled |

1. Send a JSON body such as `{"name":"Demo Owner","email":"owner@demo.example"}`. The server fixes the role and restaurant. An email can belong to only one account.
2. The issuer receives `invitationId`, `token` and `expiresAt`. Store the ID for revocation. The token grants access to create the account. Deliver it privately to the verified recipient. There is no automatic email delivery. Keep tokens out of URLs, logs, shared Postman collections and chat.
3. Within 24 hours the invitee submits the token and their own password (12 to 128 characters) in the JSON request body. Acceptance consumes the token. Reissuing the same pending invitation replaces the token. Revoked, expired or used tokens return 410.
4. Sign in through `POST /auth/login` and check `GET /auth/me`. Owners can repeat the invitation flow for cashiers. Disabling a cashier revokes their sessions. Reactivation requires a fresh login.

## Run locally in PowerShell

Use Node.js 22.13+ and MongoDB Community Server 8 with mongod on PATH. Start the local MongoDB service for the demo.

```powershell
Set-Location backend
npm.cmd ci
Copy-Item .env.example .env
notepad .env
```

Set SEED_OWNER_PASSWORD to a unique demo password of 12 to 128 characters. Keep .env private. Only copy the example on first setup.

```powershell
npm.cmd run seed
npm.cmd start
```

The seed only accepts the local town_kitchen_dev database. It creates Town Kitchen and owner@town-kitchen.example. Repeating it leaves the password unchanged. You can remove SEED_OWNER_PASSWORD after seeding. Check GET http://127.0.0.1:3000/health for readiness.

Run `npm.cmd test` from backend. Tests launch a temporary local mongod with its own data directory and port. If needed, set MONGOMS_SYSTEM_BINARY to the full path of mongod. Tests generate their own credentials and ignore the demo database.

## Try the API in Postman

Use http://127.0.0.1:3000/api/v1 as the base URL. Select raw JSON for request bodies.

1. POST /auth/login with email and password. Use the demo email and the password you set. Copy data.token into Postman's Bearer Token field for protected routes. Sessions last eight hours. GET /auth/me returns the profile and POST /auth/logout revokes the token.
2. As owner, POST /customers with the following fictional test payload.

```json
{"name":"Demo Guest","phone":"9876543210","birthday":"1998-04-12","optIn":true}
```

3. GET /customers lists up to 50 records, newest IDs first. Pass ?before=<last_id> for the next page. Duplicate numbers within one restaurant return 409. Indian numbers are the default. Use international format for other countries.
4. PATCH /customers/<customer_id>/consent with `{"action":"STOP"}` to record withdrawal. Send `{"action":"OPT_IN"}` only after fresh explicit permission. Repeated STOP preserves the withdrawal timestamp.
5. For QR signup, POST /public/town-kitchen/register without authentication using a different phone number and the same fields. The public response omits customer details. Phone ownership verification is outside this local demo.

Birthday and optIn are optional. Use an unchecked checkbox for whatsapp-v1 with the wording "I agree to receive marketing offers from Town Kitchen on WhatsApp. I can opt out by replying STOP." Substitute the restaurant name for other tenants. Only send true after the customer agrees. Missing or false means unknown. Only opted_in is eligible for future promotions. The current status determines eligibility, while optedOutAt records the most recent withdrawal.

The API derives restaurant access from the signed-in owner. Cashiers and platform admins cannot use owner routes. Passwords use salted scrypt hashes. Session tokens are stored as hashes. The server listens on loopback and rate limits login and public registration in memory. Use fictional data only. STOP can be recorded manually or via the signed webhook described below.

## Code layout

- backend/src/server.js, db.js, app.js and http.js handle startup, configuration, routing and errors.
- backend/src/models.js defines collections and indexes.
- backend/src/auth.js and customers.js implement authentication, access control and registration.
- backend/src/seed.js creates the fictional demo. backend/test/api.test.js exercises the API.



## Phase 2 | Try the full coupon flow

From backend, run `npm.cmd run demo` with SEED_OWNER_PASSWORD set in .env. This starts a temporary single-node replica set using your installed mongod, seeds the owner and listens at http://127.0.0.1:3001. The demo ignores MONGODB_URI. It starts empty each time and loses data when stopped. Use port 3001 for all requests below, including login.

For persistent development, `npm.cmd run dev` watches source files and uses the configured database and PORT (default 3000). Stop the old server before reusing the port. Mock dispatch and redemption require a MongoDB replica set for transactions. A standalone MongoDB server only supports the earlier registration flow and nontransactional routes. The seed command is restricted to the local demo database. Never run mock dispatch against real customer data.

1. Log in, configure Bearer auth and register an opted-in guest as above. Use /api/v1 as the prefix for all routes.
2. POST /campaigns with the following JSON. Replace the two example timestamps with a start just before now and a future end for immediate testing. Include the UTC offset or Z.

```json
{
  "name": "Monday offer",
  "templateName": "monday_offer",
  "audienceFilter": "all_opted_in",
  "scheduledAt": "2027-01-04T00:00:00+05:30",
  "expiresAt": "2027-01-05T00:00:00+05:30",
  "offerRules": {
    "discountType": "percent",
    "discountValue": 20,
    "minSubtotalPaise": 10000,
    "terms": "Minimum bill INR 100"
  }
}
```

3. Use data._id in POST /campaigns/<id>/approve then POST /campaigns/<id>/schedule. Both accept empty bodies. The draft already contains the schedule. To change terms or dates, cancel before dispatch with POST /campaigns/<id>/cancel and create a replacement. GET /campaigns and GET /campaigns/<id> show state.
4. Once due, POST /campaigns/<id>/mock-dispatch with an empty body. Save a code from data immediately. Codes are returned once and stored only as hashes. This owner-only simulation issues up to 500 coupons in one transaction and rejects larger audiences. It checks current opt-in and optionally matches birthday month and day in Asia/Kolkata when audienceFilter is birthday. No messages are sent or template approvals verified.
5. As owner or cashier, POST /coupons/verify with `{"code":"REPLACE_WITH_CODE","subtotalPaise":60000}`. Confirm the returned terms. Free text is for staff review. The API enforces the minimum, optional maxDiscountPaise, expiry and single use. Percent values are whole percentages rounded to the nearest paise, half up. For fixed discounts, use fixed and enter discountValue in paise. Discounts cannot exceed the bill.
6. POST /coupons/redeem with the same body plus `"billReference":"TK-100"`. The server recalculates the bill. Expect 12000 paise off and 48000 payable. A second attempt returns 409.
7. GET /reports/overview or /reports/campaigns/<id> as owner. redemptionRate is redeemed divided by issued, null when none issued. attributedSalesPaise sums recorded payable amounts. It cannot establish incremental sales or profit. Simulated messages are counted separately.
8. Record STOP using the consent route above. Future dispatches exclude this guest. Previously issued coupons remain valid until redeemed or expired.

Campaign and report routes live in src/campaigns.js. See src/offer-models.js for schemas, src/offers.js for calculations, src/coupons.js for cashier routes and src/demo.js for the isolated demo.

## Phase 3 | Scheduled messaging

Use npm.cmd run demo for fictional data. The demo always runs a mock worker. Its port defaults to 3001. To choose another port in PowerShell, set `$env:DEMO_PORT='3002'` before starting. Existing processes need a restart to load new code.

1. Follow the Phase 2 login and registration steps on the same demo port. Add `"automation":"mock"` to the campaign draft. Pick a scheduledAt a minute ahead and a later expiresAt.
2. Approve and schedule normally. Do not call mock-dispatch. Cancel before the worker claims the campaign if needed.
3. Check GET /api/v1/reports/campaigns/<id>. Once due, the worker changes the campaign to dispatched and records one job per eligible recipient. Dispatched means the audience has been queued. Look at messageCounts for outcomes. The mock provider records simulated and discards the plaintext code. Use the Phase 2 manual flow for a code you can enter at checkout.

With npm.cmd start or npm.cmd run dev the default MESSAGING_MODE is off. Set it to mock in a fictional replica-set database to enable the mock worker. Only campaigns explicitly created for the matching mode run. Existing manual campaigns stay manual. Use a single worker process for the MVP. It polls every second and handles one recipient per tick. Job claims and retry times persist in MongoDB. The demo database itself is temporary.

The worker checks business status, offer validity, birthday in India if relevant, and current consent before sending. HTTP 429 gets up to three total attempts with 30 and 60 second delays. Timeouts, unclear responses, server errors and abandoned claims become uncertain for manual review to prevent duplicate sends. Check the provider before taking any action. A coupon record can exist even when delivery failed. Issued counts are not delivery counts.

### WhatsApp sender mapping (phase 3.5D)

Use the platform admin's Bearer token and the existing restaurant ID. Start with
`MESSAGING_MODE=off` and a replica set. The temporary demo has a separate database.
Run `npm test` to exercise this flow offline with fake Graph responses.

| Method and path | Result |
| --- | --- |
| GET /api/v1/businesses/:id/whatsapp | Local mapping and sender configuration flags. No network request to Meta. |
| POST /api/v1/businesses/:id/whatsapp/verify | Empty JSON body. Reads the configured sender and template from Meta without writing or sending. |
| PATCH /api/v1/businesses/:id/whatsapp | Verifies the sender with Meta and saves the binding and audit event atomically. |

For the PATCH body use the two numeric IDs as strings, e.g. `{"phoneNumberId":"111","businessAccountId":"222"}`.
They must match META_PHONE_NUMBER_ID and META_WABA_ID. Never submit a token in the body.
Use the server environment for META_GRAPH_VERSION, META_ACCESS_TOKEN, META_TEMPLATE and META_LANGUAGE.
The status endpoint checks the settings needed for these read-only Graph requests. It does not verify webhook credentials, recipient consent or delivery.

The same mapping can be submitted again. A sender phone ID cannot be shared, even when a restaurant is disabled. A different sender cannot overwrite an existing mapping. Only the IDs and a fixed credential reference are saved. The MVP uses a single configured sender.

Sender verification and coupon eligibility are separate. A verified sender can be linked with a static template. Only an approved MARKETING template with one positional body parameter ({{1}}) and supported text components qualifies for the coupon worker. A static template such as hello_world cannot carry a coupon. The worker fails closed when the verification request fails. Check the configuration before scheduling any delivery.

### One authorized hello_world test

The manual connectivity test is separate from coupon campaigns. Keep the campaign worker disabled with `MESSAGING_MODE=off`. Only enable `META_TEST_APPROVED=yes` for an authorized test. Configure the mapped sender, webhook secrets, a single E.164 test recipient and the approved `hello_world` template in `en_US`.

Use the platform admin Bearer token at `/api/v1/businesses/:id/whatsapp/hello-test`.

- GET checks the attempt status and lists missing or invalid configuration keys. It never sends a message.
- POST sends a real WhatsApp message. Only after the recipient explicitly agrees to this single test, supply their exact configured number in `recipient` and `consentForOneHello: true` as JSON. The server checks template approval, sender mapping and recipient before claiming one attempt per business.
- HTTP 202 refers to the test operation. Inspect the returned status and poll GET for signed delivery updates. Accepted is not proof of delivery. An uncertain result must be reconciled without resending. A second attempt returns 409.
- Set `META_TEST_APPROVED=no` afterwards. This flow never creates a marketing subscription, a coupon or campaign sales records.

### Authorized Meta test setup only

Keep MESSAGING_MODE=off until an authorized test number, opted-in test recipient and approved text template are available. No production bulk messaging mode is provided. Configure all META_ fields in .env.example privately in the actual environment. Use a supported Graph version in vNN.0 format, E.164 recipient, language code and a template with one positional body parameter for the coupon code. Use separate app secret and webhook verify token values of at least 16 characters. Never paste credentials into chat or commit them.

Use the admin mapping API above before enabling test sends. Configure a public HTTPS callback through an authorized reverse proxy to /api/v1/webhooks/whatsapp and subscribe to messages. Preserve the original JSON bytes and X-Hub-Signature-256. Avoid logging callback queries or payloads. GET verifies the challenge. POST checks the signature and maps both account and phone IDs. STOP is deduplicated by inbound ID. Status updates match provider ID within the restaurant and cannot regress read to sent. Webhooks require a replica set for transactional STOP processing.

Only after approval, use META_TEST_APPROVED=yes and MESSAGING_MODE=meta_test. Explicitly create a new meta_test campaign with the allowlisted template. Scheduling it can send a real message to the configured test recipient. Report accepted means Meta returned a message ID. Further statuses depend on callbacks. No n8n connection is needed for the in-process worker. Commercial licensing and workflow approval remain prerequisites for n8n integration.

- src/providers.js contains the mock and test-only Cloud API adapters.
- src/worker.js manages the queue and throttling.
- src/webhook.js verifies callback signatures, applies STOP and updates delivery status.
- npm.cmd test exercises these paths with a temporary replica set and stubbed HTTP responses.
