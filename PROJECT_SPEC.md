# PROJECT_SPEC.md
# Restaurant WhatsApp Automation Platform

## 1. Project objective

Build a multi-tenant customer engagement platform for local restaurants in Gopalganj, India. Help restaurant owners bring existing customers back through consent-based WhatsApp campaigns, personalized offers and measurable coupon redemption.

Start with a single fictional restaurant and design for multiple restaurants later. Do not promise guaranteed sales. Prioritize low operating costs and simple cashier workflows.

## 2. Technology stack

- Frontend: React + Vite, responsive dashboard
- Backend: Node.js + Express.js (JavaScript)
- Database: MongoDB Atlas + Mongoose
- Authentication: Secure password hashing, sessions or JWT, role-based authorization
- Automation: n8n (already-hosted instance), subject to appropriate commercial licensing
- Messaging: Official Meta WhatsApp Business Cloud API
- Media: Cloudinary for images, posters and videos; store URLs/asset IDs in MongoDB
- Testing: Postman and automated backend tests
- Deployment: Docker Compose on a VPS when needed
- Timezone: Asia/Kolkata; store timestamps in UTC
- Currency: INR; monetary amounts stored as integer paise

## 3. Roles

Platform admin (developer):
- Onboard restaurants and manage service status.
- Monitor workflow health without exposing customer credentials.

Restaurant owner:
- Manage their own customers, campaigns, offers and reports.
- Approve campaign content and schedule.
- Manage cashier access.

Cashier:
- Verify and redeem coupons belonging to their restaurant.
- Record a bill reference and payable amount.
- Cannot access other restaurants or full customer exports.

Customer:
- Register by QR code or staff-assisted form.
- Explicitly opt in to restaurant WhatsApp marketing.
- Receive offers, redeem coupons and opt out.

## 4. MVP features

A. Restaurant onboarding
- Business name, address, contact details and restaurant ID.
- Owner and cashier authentication.
- Each restaurant uses its own verified WhatsApp Business number.
- Never ask for the owner's personal password.
- Store provider credentials in a secure secrets mechanism, such as n8n credentials; no plaintext credentials in customer documents.

B. Customer registration and import
- Name, normalized phone number, optional birthday, membership date.
- QR-based registration or controlled CSV import.
- Record consent status, timestamp, source and consent wording/version.
- Existing contact lists without proof of consent must not be treated as opted in.
- Prevent duplicate phone numbers within the same restaurant.
- Support withdrawal of consent (STOP) and suppress future promotions.

C. Campaigns and offers
- Create a campaign with title, offer, audience, schedule, validity and optional media.
- Examples: weekday discounts, festive offers, birthday coupons.
- Use approved WhatsApp marketing templates and eligible recipients.
- Owner approval before sending.
- Queue messages, throttle sends, retry transient failures safely and avoid duplicates.
- Recheck eligibility and opt-in immediately before sending.
- Support campaign cancellation before dispatch.

D. Coupon generation
- Generate unpredictable unique coupon codes for eligible recipients.
- Link each coupon to customer, restaurant and campaign.
- Store offer terms, expiry date, redemption status and discount rules.
- Each coupon is single-use unless explicitly configured otherwise.

E. Cashier redemption
- Customer presents coupon or QR code at the restaurant.
- Cashier scans/enters code in a lightweight dashboard.
- Backend validates restaurant, expiry, terms and unused status.
- Cashier enters bill reference and pre-discount total.
- Server computes the discount and payable amount.
- Confirm once using an atomic database update or transaction.
- Duplicate redemption must be rejected, including simultaneous requests.
- Existing POS software can remain unchanged.
- If a POS offers an authorized API, add integration in a later phase.

F. Analytics
- Campaign recipient counts and sent/delivered/read/failed status when reported by Meta.
- Unique coupons issued and redeemed.
- Discount amount and coupon-attributed billed sales.
- Redemption rate with a clear denominator.
- Distinguish attributed sales from incremental visits or profit.
- Never claim unrecorded redemptions prove zero sales.

## 5. Database collections

Business:
- name, businessCode, address, phone, timezone, status
- WhatsApp phoneNumberId, businessAccountId, credentialReference

User:
- businessId (nullable only for platform admin), name, email, passwordHash
- role: platform_admin | owner | cashier, status

Customer:
- businessId, name, phoneE164, optional birthday
- marketingConsentStatus, consentAt, consentSource, consentVersion
- optedOutAt, createdAt, updatedAt

Campaign:
- businessId, name, audienceFilter, templateName, offerRules
- mediaUrl, scheduledAt, expiresAt, status, approvedBy

Coupon:
- businessId, campaignId, customerId, uniqueCodeHash
- discountType, discountValue, terms, expiresAt
- status, redeemedAt

Redemption:
- businessId, couponId, campaignId, customerId, cashierId
- billReference, subtotalPaise, discountPaise, payablePaise, redeemedAt

MessageLog:
- businessId, campaignId, customerId, couponId
- idempotencyKey, providerMessageId, status, attempts, timestamps, errorCategory

AuditLog:
- businessId, actorId, action, entityId, timestamp

Use tenant-scoped queries and compound indexes. Unique constraints:
- Customer: businessId + phoneE164
- Coupon: businessId + uniqueCodeHash
- Redemption: couponId
- MessageLog: idempotencyKey

For MVP, use one database with tenant isolation enforced server-side. Design a migration path to separate databases for higher-risk or larger clients.

## 6. REST API plan

Authentication:
POST /api/v1/auth/login
POST /api/v1/auth/logout
GET  /api/v1/auth/me

Businesses (platform-admin protected):
POST /api/v1/businesses
GET  /api/v1/businesses
PATCH /api/v1/businesses/:id

Customers:
POST /api/v1/customers
GET  /api/v1/customers
POST /api/v1/customers/import
PATCH /api/v1/customers/:id/consent
POST /api/v1/public/:businessCode/register

Campaigns:
POST /api/v1/campaigns
GET  /api/v1/campaigns
GET  /api/v1/campaigns/:id
POST /api/v1/campaigns/:id/approve
POST /api/v1/campaigns/:id/schedule
POST /api/v1/campaigns/:id/cancel

Coupons:
POST /api/v1/coupons/verify
POST /api/v1/coupons/redeem

Reports:
GET /api/v1/reports/overview
GET /api/v1/reports/campaigns/:id

Integration endpoints:
- Authenticated internal campaign/job API for the automation worker.
- Verified Meta webhook for incoming messages and delivery status.
- Never trust an incoming businessId without authentication and ownership validation.

## 7. End-to-end example

Fictional restaurant: Town Kitchen.

1. A customer registers and opts in.
2. Owner creates a Monday offer: 20% off, valid for one day.
3. Backend saves the campaign and schedules dispatch.
4. Automation checks eligible opted-in customers.
5. Each customer receives an approved WhatsApp template with a unique coupon.
6. Customer visits and presents coupon.
7. Cashier verifies code; bill is ₹600.
8. Server computes ₹120 discount and ₹480 payable.
9. Cashier confirms once and records bill reference.
10. Dashboard shows one redemption and ₹480 coupon-attributed sales.
11. Second redemption is rejected.
12. If the customer replies STOP, future promotions are suppressed.

## 8. Automation architecture

React dashboard
    -> Express REST API
    -> MongoDB (source of truth)
    -> durable job queue / scheduled worker
    -> messaging adapter (n8n or direct Meta API)
    -> WhatsApp Business Cloud API

Meta webhook
    -> signature verification
    -> incoming message / status processing
    -> MongoDB
    -> dashboard reports

Proposed n8n workflows (after licensing check):
- Scheduled campaign: trigger -> obtain eligible jobs via internal API -> send approved template -> record result.
- Incoming message: verified webhook -> map business -> handle JOIN/STOP -> update consent or route enquiry.
- Delivery status: verified event -> deduplicate -> update MessageLog.
- Birthday reminder: daily schedule -> find eligible opted-in customers -> approved template.

Keep coupon validity, authorization, consent and analytics logic in the backend, not only in n8n. Use an adapter interface and a mock messaging provider so backend tests work without API keys. Production n8n licensing is a decision gate: confirm with license@n8n.io whether the paid customer-facing dashboard requires Enterprise. If so, consider a true agency-operated service, a client-owned installation or direct Node.js integration with Meta.

## 9. Security and reliability

- Validate request bodies; use secure authentication and RBAC.
- Enforce tenant isolation on every resource and query.
- Never expose API keys to the browser, repository, logs or chat.
- Include .env.example, and gitignore actual secret files.
- Rate-limit public registration and coupon verification endpoints.
- Verify webhook authenticity and handle duplicate events.
- Encrypt sensitive data in transit and keep access restricted.
- Minimize customer data and support authorized deletion/export.
- Use durable jobs, bounded retries, redacted logs and backups.
- Mock integrations with fictional data until real client authorization and approvals exist.
- Do not send unsolicited WhatsApp messages, including opt-in requests.

## 10. Implementation phases

Phase 1 — Backend foundation
- Inspect the existing repository; preserve any working code and conventions.
- Initialize Express and MongoDB connection if not already present.
- Add configuration, validation, consistent response/error handlers and health endpoint.
- Create Business, User and Customer models.
- Implement login, authorization, tenant isolation and customer signup/consent.
- Write tests for authentication, tenant isolation, duplicate customers, opt-in and STOP.
- Add .env.example, README, seed data and local run/test instructions.

Phase 2 — Campaigns and coupon redemption
- Add Campaign, Coupon, Redemption and MessageLog models.
- Implement campaign lifecycle and single-use coupon flow.
- Test concurrent duplicate redemption and correct INR calculations.
- Run the full Town Kitchen example with fictional data.

Phase 3 — WhatsApp automation
- Build messaging adapter and mock provider.
- Integrate approved Meta test credentials and a test recipient.
- Implement scheduling, eligibility checks, delivery events, STOP and retries.
- Confirm commercial n8n license before enabling the planned paid dashboard.
- Integrate n8n only once requirements and licensing are confirmed.

Phase 4 — Frontend
- Owner dashboard, customer list, campaign builder, scheduling and reports.
- Simple mobile-friendly cashier coupon scanner and redemption screen.
- Verify all screens using test data.

Phase 5 — Deployment and pilot
- Secure VPS, HTTPS, secrets, monitoring and tested backups.
- Run a single restaurant pilot with authorized contacts.
- Verify cashier usability and report accuracy before scaling.

Future features:
- Menu FAQ chatbot, table booking, customer feedback, POS integration and other business types.
- No AI model needed for the initial MVP; add AI only for a clear use case.

## 11. Instructions to Codex for the first task

Read this specification and inspect the project folder first. Summarize the current repository and propose a brief implementation plan. Then implement Phase 1 only using existing project conventions wherever practical. Do not scaffold over working files or introduce paid services. Use local or mocked integrations and fictional data. Keep the implementation beginner-friendly, modular and secure. Write and run automated tests. Report files changed, test results, any blockers, and the next phase. Do not deploy, purchase services or send real WhatsApp messages.

Phase 1 is complete when a restaurant owner can authenticate, register opted-in customers, reject duplicates, record opt-outs and access only their own restaurant's records. All tests must pass or remaining failures must be documented clearly.