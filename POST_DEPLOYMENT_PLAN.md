# Railway staging to first restaurant pilot

This checklist extends PROJECT_SPEC.md. Unchecked items describe planned work. Use Town Kitchen and fictional data until the authorized recipient test. Record test results without customer details, tokens or coupon codes.

## 3.5A | Railway readiness

- [x] Operator observed `GET /health` returning `data.ready: true`. This checks the API's MongoDB connection at that moment.
- [ ] Confirm the intended staging database, `MESSAGING_MODE=off`, and the expiry of any temporary Atlas access rule. Restrict network access before adding real customer data.

## 3.5B | Platform admin and restaurant onboarding

- [x] Implement one-time `npm run admin:init` outside public HTTP routes. Test concurrent initialization.
- [x] Implement admin-only `POST /api/v1/businesses`, `GET /api/v1/businesses` and `PATCH /api/v1/businesses/:id`. Validate details and audit changes without secrets.
- [x] Verify Town Kitchen and a second fictional business in isolated tests. Duplicate codes return 409, anonymous access returns 401 and owners/cashiers receive 403.
- [x] Deploy the updated backend, initialize the staging admin and verify creation, listing and status updates on Railway using the [setup instructions](README.md#platform-admin-and-restaurant-onboarding).

## 3.5C | Owner and cashier accounts

- [x] Let the admin invite an owner to an existing business. Let an owner invite and disable cashiers in their own business. Use expiring, single-use invitations so users choose their own passwords.
- [x] Verify login, profile and logout for each role. Confirm that disabling a business or account blocks existing sessions and that neither restaurant can access the other's records.
- [x] Run a manual fictional campaign through the deployed API. Confirm a 20% discount on INR 600 leaves INR 480 payable, a second redemption fails and reports count one bill. This exercises database writes and transactions beyond the health check.

Railway verification for commit 91c1ebf passed on Town Kitchen QA. A timeout during the first run required a second fictional owner and cashier pair. One simulated coupon was issued and redeemed. Duplicate redemption returned 409. The cashier needed a new login after reactivation. The test guest opted out and the QA restaurant was disabled after testing. No real WhatsApp messages were sent.

## 3.5D | WhatsApp mapping and Railway variables

- [x] Implement the admin-only status, verification and mapping APIs locally. Test duplicate sender rejection, idempotent updates, redacted audit logging and access controls against a temporary replica set.
- [x] Exercise static, incompatible and approved coupon templates with mocked Graph responses. Block incompatible templates before coupon issuance.
- [ ] Bind the authorized WhatsApp Business Account ID and phone number ID to Town Kitchen through the admin API. Reject duplicate or ambiguous mappings. Store only identifiers and a credential reference on the business.
- [ ] Set the Meta variables from `backend/.env.example` privately in Railway. Local .env values are separate. Keep sending off during setup. The current adapter supports one test sender and one allowlisted recipient.
- [ ] Check the approved template name, language and parameters against the adapter. The current payload expects one positional coupon code in the body. A zero-parameter template such as hello_world needs a separate payload.

## 3.5E | Webhook before live sending

- [x] Meta confirmed the active Railway callback for App ending 0208, the messages field and the WABA subscription. The pre-existing app ending 4937 remains subscribed. Railway accepted the valid challenge and simulated signed POST and rejected invalid credentials.
- [x] Verify tenant routing, duplicate STOP events, suppression of queued mock sends and out-of-order delivery events in isolated tests.
- [x] Confirmed one real inbound STOP receipt for Town Kitchen. The unregistered sender did not have a customer consent record to change.

## 3.5F | One authorized WhatsApp test

- [x] Implement a separate admin-only static hello_world test with single-use protection. It does not activate campaigns or grant marketing consent.
- [ ] Verify live hello_world acceptance and delivery before any separate coupon pilot.
- [ ] Confirm explicit authorization, recipient consent, E.164 number and template approval. Review scheduled campaigns and pending jobs before enabling the worker. Stop if unrelated work could run.
- [ ] Enable `meta_test` for one approved test campaign and one recipient. Verify Meta acceptance and match the provider ID to delivery events. Record read status only if reported. Avoid resending an uncertain result.
- [ ] Confirm receipt, redeem the coupon once, then test an inbound STOP and verify suppression without sending another promotion. Restore `MESSAGING_MODE=off` and verify the change is active.

## 3.6 | Optional n8n integration

- [ ] Confirm commercial licensing and credential ownership before connecting client workflows. If unresolved, continue with the existing Node worker and start the dashboard independently.
- [ ] Start with a fictional daily report via a scoped, authenticated internal API. Test retries and access isolation. Keep consent, redemption and send deduplication in the backend. Assign one scheduler per workflow.

## 4 | Dashboard in the same repository

- [ ] After 3.5C, create a sibling `frontend/` React + Vite app. Use mock data while live integration is pending. Keep Railway's backend root at `/backend`.
- [ ] Build role-based login, admin onboarding, owner customer and campaign pages, reports and a mobile cashier verify/confirm screen.
- [ ] Deploy the dashboard separately. Set the exact `FRONTEND_ORIGIN` on the API. Verify browser login, role restrictions and the full fictional redemption flow on mobile. Keep Meta secrets server-side.

## 5 | Pilot decision

- [ ] Review tenant isolation, consent evidence, access restrictions, credential rotation, monitoring, backup restoration and rollback. Verify the emergency sending stop.
- [ ] Before expanding beyond the test recipient, implement per-restaurant credential resolution and approved production sending controls. Run one authorized restaurant pilot and reconcile recorded bills before expanding.
