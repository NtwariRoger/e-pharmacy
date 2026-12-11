# RoPharma

Multi-vendor online pharmacy marketplace for Rwanda and East Africa: pharmacies and approved
medical suppliers sell medicines and medical products to customers. Prescriptions are verified
by licensed pharmacists, and payments go through MTN MoMo, Airtel Money, card, PayPal or cash on delivery.

> **Status: the API covers all 8 phases** (catalog and checkout, payments and escrow, prescriptions,
> sellers and payouts, admin and reports, delivery, notifications, CMS and hardening). It typechecks
> and passes its unit and end-to-end tests. The Next.js web app (`apps/web`) covers the
> storefront and every role's dashboard. It typechecks and builds, but it has no automated tests
> yet and has not been tried by hand against a running API. See [Roadmap](#roadmap).

---

## Contents

- [Architecture](#architecture)
- [Quick start (local)](#quick-start-local)
- [MongoDB](#mongodb)
- [Data model](#data-model)
- [Authentication](#authentication)
- [Roles & permissions (RBAC)](#roles--permissions-rbac)
- [Money flow: payments, escrow, payouts](#money-flow-payments-escrow-payouts)
- [Order lifecycle](#order-lifecycle)
- [Prescriptions](#prescriptions)
- [Background jobs, notifications, storage](#background-jobs-notifications-storage)
- [Web app](#web-app)
- [Security notes](#security-notes)
- [Testing](#testing)
- [API documentation](#api-documentation)
- [Deployment](#deployment)
- [Payment sandbox keys](#payment-sandbox-keys)
- [Roadmap](#roadmap)

---

## Architecture

```
ropharma/
├── apps/
│   ├── api/                  NestJS REST API (TypeScript)
│   │   ├── src/
│   │   │   ├── config/       env validation (Zod), fails fast on bad config
│   │   │   ├── common/       guards, decorators, validation, crypto, pagination, errors
│   │   │   ├── database/     connection, transaction helper, 28 Mongoose schemas
│   │   │   ├── modules/      auth, users, catalog, inventory, cart, checkout, orders,
│   │   │   │                 payments (+ gateways/), wallet, prescriptions, sellers, payouts,
│   │   │   │                 delivery, admin, reviews, cms, notifications, storage, queue, jobs
│   │   │   └── scripts/      seed, sync-indexes
│   │   └── test/             unit + e2e tests (in-memory MongoDB replica set)
│   └── web/                  Next.js 14 storefront & dashboards (App Router, Tailwind)
│       └── src/              app/ (routes), components/, lib/ (API client, i18n, formatting)
├── packages/
│   └── shared/               roles, permissions, enums, money helpers, Zod schemas
│                             (one source of truth for API validation AND web forms)
├── docker-compose.yml        MongoDB replica set + Redis (+ API and web with --profile full)
└── .env.example              every environment variable, grouped by service
```

**Main decisions**

| Decision | Why |
|---|---|
| NestJS | Its modules map directly onto the spec's domains (auth, catalog, orders, payments...). It provides DI for pluggable payment providers and generates Swagger. |
| npm workspaces | No extra tooling is needed, and the API and web app share one `@ropharma/shared` package. |
| Zod everywhere | The same schemas validate API input and web forms, and they generate the Swagger request bodies. |
| Money as integers in minor units | `1500` + `RWF` = RWF 1,500 and `1500` + `USD` = $15.00. This avoids floating-point drift in wallets and commissions. |
| Rates in basis points | `1000` = 10 %. Integer maths throughout. |
| Plain Mongoose schemas (no decorators) | Indexes, partial filters and validators read more clearly, and `InferSchemaType` gives the TS types. |

---

## Quick start (local)

Prerequisites: **Node.js 20+**, and **Docker** (for MongoDB/Redis) *or* a MongoDB Atlas cluster.

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example apps/api/.env
#    then set JWT_ACCESS_SECRET, TOKEN_HASH_SECRET and DATA_ENCRYPTION_KEY (commands at the top of the file)

# 3. Start MongoDB (single-node replica set) and Redis
docker compose up -d mongo redis

# 4. Seed sample data for every role
npm run seed            # or: npm run seed -- --reset

# 5. Run the API (watch mode)
npm run dev:api

# 6. In a second terminal, run the web app
npm run dev:web
```

- Web app: http://localhost:3000 (sign in with any account below)
- API: http://localhost:4000/api/v1
- Swagger UI: http://localhost:4000/docs (OpenAPI JSON at `/docs/openapi.json`)
- Health: http://localhost:4000/health

All seeded accounts use the password `RoPharma2026!` (`SEED_PASSWORD`):

| Role | Login |
|---|---|
| Super Admin | superadmin@ropharma.rw |
| Admin / Finance / Compliance / Support / Content | admin@ / finance@ / compliance@ / support@ / content@ropharma.rw |
| Customer | aline@example.rw (or phone `+250788100001`), eric@example.rw, sophie@example.fr |
| Seller (approved pharmacy) | owner@kigalicentralpharmacy.rw |
| Seller (pending supplier) | owner@rwandamedsupply.rw |
| Pharmacist | pharmacist@kigalicentralpharmacy.rw |
| Rider | rider@ropharma.rw |

The seed also creates 12 categories, 4 fictional brands, 7 products with batches (one near expiry
and one expired), 3 delivery zones (Kigali City, Kigali CBD, Musanze), coupons (`WELCOME10`,
`FREESHIP`), CMS pages (about, terms, privacy, FAQs, a health tip), homepage banners, platform
settings and wallets.

**Payments without credentials:** outside production, any provider without credentials runs on a
built-in **simulator**. Start a payment with `POST /payments`, then finish it with
`POST /payments/:id/simulate {"outcome":"successful"}`. The API refuses to start in production
with `PAYMENTS_SIMULATOR=true`.

**Phone OTP in development:** with `SMS_PROVIDER=console` the SMS is printed in the API log. With
`OTP_DEV_ECHO=true` the code is also returned in the response as `devCode`. The API refuses to
start with `OTP_DEV_ECHO=true` when `NODE_ENV=production`.

---

## MongoDB

### Why a replica set?
Payments, stock deductions, wallet credits and payouts all write to several documents, and
they must succeed or fail together. MongoDB multi-document **transactions need a replica set**
(or a sharded cluster). The API checks the topology at boot and **refuses to start** on a
standalone server (`MONGODB_REQUIRE_REPLICA_SET=true`).

All transactional code goes through `TransactionService.run()`
([apps/api/src/database/transaction.service.ts](apps/api/src/database/transaction.service.ts)). It uses the driver's
`withTransaction`, which retries on transient errors, with snapshot read concern and majority write concern.
Side effects such as sending SMS or calling payment providers happen **after** the transaction commits.

### Local
`docker compose up -d mongo` starts `mongo:7.0` with `--replSet rs0`. Its healthcheck initiates the set on first start.
- From your machine: `mongodb://localhost:27017/?directConnection=true`
- From a container: `mongodb://mongo:27017/?replicaSet=rs0`

### MongoDB Atlas setup
1. Create a cluster at [cloud.mongodb.com](https://cloud.mongodb.com). An M10+ cluster is recommended for production. The free M0 tier is fine for a demo, but it has no backups and only a few Atlas Search indexes. Pick region **af-south-1 (Cape Town)** or **eu-west** for the lowest latency to Kigali.
2. **Database Access → Add user** `ropharma_app` with a *custom role* scoped to the `ropharma` database. Give it `find, insert, update, remove, createIndex, dropIndex, createCollection, listCollections, listIndexes, collStats` on the database. **Do not** grant `atlasAdmin` or `readWriteAnyDatabase`. For stronger audit-log integrity, create a separate role that has only `find, insert` on `auditLogs` and `ledgerEntries`.
3. **Network Access**: add only the egress IPs of your API servers. Avoid `0.0.0.0/0`.
4. **Backup**: enable Cloud Backup with continuous (point-in-time) restore.
5. Copy the `mongodb+srv://` connection string into `MONGODB_URI`. Atlas clusters are replica sets, so transactions work out of the box.
6. **Atlas Search** (Phase 2): create the `products` search index from `apps/api/src/database/atlas-search.json`.
7. On every deploy, run `npm run db:sync-indexes` (production runs with `autoIndex=false`).

### Database users (least privilege)
The application user needs no admin rights. Run index syncs in CI/CD with a separate, more
privileged user if you prefer the app user to lack `createIndex`/`dropIndex`.

---

## Data model

28 collections, all in [apps/api/src/database/schemas/](apps/api/src/database/schemas/). The conventions are:

- **References** (`ObjectId` + `ref`) for entities with their own lifecycle: users, sellers, products, orders.
- **Embedded** snapshots for small, fixed data: order line items (name/price/qty at purchase), addresses, status history, batch allocations.
- Amounts are **integers** in the currency minor unit, next to a `currency` field.
- `timestamps: true` everywhere, so every document has `createdAt` and `updatedAt`.

| Collection | Purpose | Key relations | Notable indexes |
|---|---|---|---|
| `users` | All people: customers, seller staff, pharmacists, riders, admins | `sellerId → sellers` | unique partial `email`, `phone`, `googleId`; `{role,status,createdAt}` |
| `sellers` | Pharmacies & suppliers, KYC, licence, payout methods (encrypted) | `ownerUserId → users` | unique `slug`, `ownerUserId`, `license.number`; **2dsphere** `location`; `license.expiresAt` |
| `categories` | Category tree (`parentId` + materialised `ancestors`) | self | unique `slug`; `ancestors` |
| `brands` | Brands / manufacturers | – | unique `slug` |
| `products` | Seller listings with full drug info, Rx/controlled/age/cold-chain flags | `sellerId`, `categoryId`, `brandId` | unique `{sellerId,sku}`, `{sellerId,slug}`; `{status,categoryPath,price}`; `{sellerId,status}`; **text** index (dev search fallback) |
| `inventoryBatches` | Stock per lot with expiry; `quantity` / `reserved` | `productId`, `sellerId` | unique `{productId,batchNumber}`; FEFO `{productId,status,expiryDate}`; `{sellerId,status,expiryDate}` |
| `carts` | One per user or guest; multi-seller | `userId`, items → products | unique partial `userId`, `guestId`; **TTL** `expiresAt` (guest carts) |
| `orders` | Customer checkout: totals, address snapshot, payment state | `userId`, `subOrderIds`, `paymentId` | unique `orderNumber`, partial `{userId,checkoutKey}` (double-submit guard); `{userId,createdAt}` |
| `subOrders` | One per seller: embedded line items + batch allocations, commission, escrow | `orderId`, `sellerId`, `prescriptionId`, `deliveryId` | `{sellerId,status,createdAt}`; Rx queue; `items.batchAllocations.batchId` (recalls) |
| `prescriptions` | Uploaded Rx files (private S3), encrypted patient fields, append-only pharmacist reviews | `userId`, `orderIds` | `{status,createdAt}` (queue); `{userId,status,validUntil}` |
| `payments` | Customer payment attempts per provider | `orderId`, `userId` | unique `idempotencyKey`; unique partial `{provider,providerReference}`; `{status,nextPollAt}` |
| `transactions` | Gateway-level money movements (charge/refund/payout/reversal) for reconciliation | `paymentId`, `payoutId` | unique `idempotencyKey`, `{provider,providerReference}`; `webhookEventIds` |
| `wallets` | Seller/rider/platform balances: `pending` (escrow), `available`, `reserved` | `ownerId` | unique `{ownerType,ownerId,currency}` |
| `ledgerEntries` | **Immutable** credit/debit per wallet bucket, with `balanceAfter` | `walletId` | unique `{walletId,idempotencyKey}`; `groupId`; `{refType,refId}` |
| `payouts` | Seller withdrawals: requested → approved → paid | `sellerId`, `walletId` | unique `idempotencyKey`; `{status,createdAt}` |
| `deliveries` | One per sub-order: rider/courier, proof of delivery, cold chain | `subOrderId`, `riderId`, `zoneId` | unique `subOrderId`; `{riderId,status}`; **2dsphere** `lastKnownLocation` |
| `deliveryZones` | GeoJSON polygons with fees, COD toggle | – | unique `code`; **2dsphere** `area` |
| `reviews` | Verified-buyer reviews + seller response | `productId`, `userId`, `subOrderId` | unique `{userId,productId,subOrderId}` |
| `coupons` | Platform or seller discount codes | `sellerId` | unique `code` |
| `notifications` | In-app/email/SMS/push log & inbox | `userId` | `{userId,channel,readAt,createdAt}`; **TTL** 180 days |
| `auditLogs` | **Append-only** trail: admin actions, logins, Rx decisions | `actorId`, `entityId` | `{entityType,entityId,createdAt}`, `{actorId,createdAt}` |
| `settings` | Admin-managed key/value settings; secrets encrypted | – | unique `key` |
| `otpCodes` | Hashed SMS codes | – | **TTL** `expiresAt`; `{target,purpose,createdAt}` |
| `refreshSessions` | Refresh-token sessions (hashed, rotating) | `userId` | **TTL** `expiresAt`; unique `tokenHash` |
| `webhookEvents` | Every provider webhook received, for de-duplication and audit | `paymentId` | unique `{provider,eventId}`; **TTL** 90 days |
| `cmsPages` | Pages, blog, FAQs, health tips, legal texts (Markdown, en/rw/fr) | `authorId` | unique `{type,slug}`; `{type,status,publishedAt}` |
| `banners` | Homepage and category banners with a schedule | – | `{placement,isActive,position}` |
| `pushTokens` | Device tokens for push notifications | `userId` | unique `token` |

**Invariants enforced in the schema**
- `ledgerEntries` and `auditLogs` throw on any update or delete.
- Wallet buckets and stock quantities are non-negative integers. A batch's `reserved` can never exceed its `quantity`.
- Idempotency keys and provider references are unique, so duplicate webhooks or retries can't double-charge or double-credit.

---

## Authentication

| Method | Endpoint |
|---|---|
| Email/phone + password | `POST /auth/register`, `POST /auth/login` |
| Phone + SMS OTP (also signs up new numbers) | `POST /auth/otp/request`, `POST /auth/otp/verify` |
| Google (ID token from Google Identity Services) | `POST /auth/google` |
| TOTP 2FA (optional, any role) | `POST /auth/2fa/setup`, `/2fa/enable`, `/2fa/disable`; login step 2: `/2fa/verify` |
| Session management | `POST /auth/refresh`, `/logout`, `/logout-all`, `GET /auth/sessions`, `DELETE /auth/sessions/:id` |
| Passwords | `POST /auth/password/change`, `/auth/password/reset` (via SMS code) |

- **Access token:** a JWT (HS256) that lasts 15 minutes. Send it as `Authorization: Bearer <token>`.
- **Refresh token:** a random 256-bit string that lasts 30 days. It is stored only as an HMAC and **rotated on every use**. If an old token is replayed, the whole session is revoked (theft detection). Browsers get it in an `httpOnly` cookie scoped to `/api/v1/auth`. Send `X-Token-Transport: cookie` to keep it out of the JSON body.
- **Login protection:** 5 wrong passwords lock the account for 15 minutes. Unknown accounts and wrong passwords get the same error and the same timing. Credential endpoints have per-IP rate limits.
- **OTP:** 6 digits that expire after 5 minutes (TTL index). Each code allows 5 attempts. Requests have a 60-second resend cool-down and a limit of 5 SMS per hour per number. Codes are stored only as HMACs.
- Suspending or banning a user revokes all their sessions. The auth guard also checks account status on every request, so the change takes effect immediately.

---

## Roles & permissions (RBAC)

Defined once in [packages/shared/src/rbac.ts](packages/shared/src/rbac.ts). Controllers declare
**permissions**, never role names:

```ts
@RequirePermissions(Permission.PAYOUTS_APPROVE)
```

| Role | Highlights |
|---|---|
| `customer` | orders, prescriptions upload, reviews |
| `seller` | store, products, inventory, orders, wallet, payouts, promotions (own store only) |
| `pharmacist` | prescription review, seller orders |
| `rider` | perform deliveries |
| `super_admin` | everything, including staff management and impersonation |
| `admin` | operations: users, sellers, moderation, orders, CMS, reports |
| `finance` | payments, refunds, commissions, payouts, tax, payment settings |
| `compliance` | seller KYC, product moderation & recalls, prescriptions, audit, fraud |
| `support` | users (read), orders, support tickets |
| `content_manager` | catalog, marketing, CMS |

- Everything requires authentication unless the route is marked `@Public()`, so a forgotten guard fails safe.
- Individual users can get extra permissions (`extraPermissions`). Only a Super Admin can grant them.
- **Impersonation** (`POST /admin/users/:id/impersonate`) is limited to Super Admins and non-staff targets. It issues a 1-hour token with no refresh, the token carries an `imp` claim, and every use is audited.
- Ownership checks (for example "this sub-order belongs to my store") live in the services of each module.

---

## Money flow: payments, escrow, payouts

**Providers** ([apps/api/src/modules/payments/gateways/](apps/api/src/modules/payments/gateways/)): MTN MoMo,
Airtel Money, Stripe (cards, 3-D Secure), Flutterwave and PayPal, all over plain `fetch` with no SDKs.
Cash on delivery needs no gateway. Credentials come from the environment and can be overridden at
runtime by finance staff (`PUT /admin/settings/payment-gateways/:provider`); they are stored
encrypted and never returned.

**Paying for an order**
1. `POST /checkout/place` reserves stock (FEFO) and creates one sub-order per seller.
2. `POST /payments` starts a payment. Retrying an open attempt reuses it.
3. The outcome arrives by **webhook**, by the customer's `POST /payments/:id/refresh`, or by the
   polling job (every 30 s). All three go through one function, which checks that the amount and
   currency match the charge. A mismatch is held for review, never accepted.
4. Webhooks are verified against the raw request body (Stripe signature, Flutterwave hash, PayPal
   verification API, Airtel HMAC). MoMo callbacks carry a secret in the URL and are re-checked
   with MTN before being trusted. Each event is recorded once in `webhookEvents`; duplicates are
   ignored, and an event that fails to process is forgotten so the provider's retry works.

**Escrow.** When an order is paid, each sub-order's money is split: the seller's net amount goes to
the seller wallet's `pending` bucket, and the commission plus delivery fee go to the platform
wallet's `pending`. Every change is an append-only `ledgerEntries` row, written in the same
transaction as the balance. `payments.escrow_release_days_after_delivery` days after delivery
(default 2), a job moves `pending → available`, unless the customer opened a dispute.

**Cash on delivery.** Cash collected by a platform rider follows the same escrow path. Cash
collected by the pharmacy itself (pickup, or its own rider) means the seller holds the platform's
commission, so it is recorded in the seller wallet's `due` bucket and netted before payouts.

**Refunds** (`POST /admin/orders/:id/refunds`, automatic on cancellation or rejection) reverse the
wallets in one transaction, then call the gateway. Failed gateway refunds and manual (COD or bank)
refunds appear in `GET /admin/refunds/attention` for finance to retry or confirm.

**Payouts.** A seller owner requests a payout (`POST /seller/payouts`, `Idempotency-Key` header).
The amount moves `available → reserved`. A finance user, who cannot be the requester, approves it.
MoMo and Airtel payouts are disbursed automatically; bank transfers are confirmed manually. Then
`reserved` is settled, or released back to `available` if the payout fails.

A daily job checks every wallet against the sum of its ledger and logs any mismatch.

---

## Order lifecycle

Every status change goes through `OrderLifecycleService.transition()`, which only applies a change
allowed by the transition table in
[order-lifecycle.service.ts](apps/api/src/modules/orders/order-lifecycle.service.ts). The update is
conditional on the current status, so two concurrent actions cannot both win. The parent order's
status is derived from its sub-orders.

```
awaiting_payment → paid ─┬─────────────────────────→ processing ─┬→ ready_for_pickup ─┬→ delivered → completed
(placed for COD)         └→ awaiting_rx → rx_verified ┘           └→ shipped ──────────┘   (escrow released)
any pre-shipment state → cancelled / rejected → refunded (automatically, if it was paid)
```

- **Customers** can cancel until the pharmacy accepts. **Staff** can cancel anything not yet shipped.
- **Handover code:** when an order is ready for pickup, shipped, or collected by a rider, the customer
  receives a 6-digit code by SMS. Marking the order delivered requires that code (stored only as an
  HMAC; 5 wrong attempts lock it until the store issues a new one).
- **Disputes:** customers can open one within 7 days of delivery (`POST /orders/:id/disputes`). It
  freezes escrow until an admin resolves it with a refund or a release.
- **Delivery:** platform riders accept jobs from a pool, report location, and upload proof
  (`/rider/deliveries`). Stores can assign their own riders or ship with a courier.

---

## Prescriptions

- Customers upload photos or PDFs (`POST /prescriptions`, up to 5 files of 8 MB). Files are checked
  by their content (magic bytes), not their name, and stored privately. They are only reachable
  through short-lived signed URLs. Patient name, date of birth and pharmacist notes are encrypted.
- Pharmacists see a queue **for their own store only** (`GET /pharmacist/queue`). Claiming an item
  locks it for 15 minutes so two pharmacists don't review the same prescription.
- The review screen shows drug-interaction warnings from a small built-in rule set
  ([interactions.ts](apps/api/src/modules/prescriptions/interactions.ts)). Major warnings must be
  acknowledged before approval. This rule set is a reminder, not clinical decision support; for
  production, plug a maintained interaction database in behind `checkInteractions()`.
- Controlled substances follow `rx.controlled_substances_policy`: `block`, or `extra_verification`
  (approval requires notes).
- Rejecting a prescription cancels that sub-order and refunds it. Every view and decision is audited.

---

## Background jobs, notifications, storage

| Concern | Development | Production |
|---|---|---|
| Jobs and queues | `QUEUE_DRIVER=inline`: in-process timers | `QUEUE_DRIVER=bullmq`: Redis queues with retries; one worker runs each repeatable job |
| Rate limits | in memory | `THROTTLE_REDIS=true`: shared counters in Redis |
| SMS | `SMS_PROVIDER=console` (printed in the log) | Africa's Talking or Twilio |
| Email | `EMAIL_PROVIDER=console` | Resend or SendGrid |
| Files | `STORAGE_DRIVER=local` with HMAC-signed URLs | `STORAGE_DRIVER=s3` (S3, R2 or MinIO); private bucket with SSE |

Repeatable jobs: expire unpaid reservations (1 min), poll pending payments (30 s), release escrow
(10 min), poll payouts (5 min), expire batches (1 h) and prescriptions (1 h), sweep seller licences
(6 h), send stock alerts (daily) and check ledger integrity (daily).

Notifications are stored in the in-app inbox (`GET /notifications`) and sent by SMS and email from
templates in English, Kinyarwanda and French ([templates.ts](apps/api/src/modules/notifications/templates.ts)).
Sending never blocks or fails the action that triggered it.

**Maintenance mode:** set `platform.maintenance_mode` to `true` (`PATCH /admin/settings`). The API
stays readable but refuses writes with `503 MAINTENANCE`, except for admin staff, sign-in, payment
webhooks and health checks.

---

## Web app

`apps/web` is a Next.js 14 (App Router) app with Tailwind. The browser only talks to the web app's
own origin: `/api/v1/*` is proxied to the API (`API_INTERNAL_URL`), so the refresh-token cookie is
first-party and no CORS is involved.

| Area | Routes | Who |
|---|---|---|
| Storefront | `/`, `/products` (search, category filter), `/products/[seller]/[product]`, `/content/...` (pages, FAQs, health tips) | everyone |
| Cart & checkout | `/cart` (guest carts merge on sign-in), `/checkout` (delivery or pickup, quote, coupon, payment method) | everyone / customers |
| Account | `/login` (password, phone OTP, 2FA), `/register`, `/account`, `/orders`, `/orders/[id]` (pay, upload prescription, track, handover code, cancel, review, dispute) | customers |
| Seller | `/seller` (dashboard), `/seller/orders`, `/seller/products` (listings, stock batches), `/seller/payouts`, `/seller/onboarding` (store profile, KYC uploads) | sellers |
| Pharmacist | `/pharmacist`: the store's prescription queue (claim, review, approve / reject / ask for clarification) | pharmacists |
| Rider | `/rider`: available jobs, active deliveries (picked up, on the way, delivered with the customer's code and cash, failed), live location sharing | riders |
| Admin | `/admin` (KPIs, queues, reports with CSV export), `/admin/sellers` (KYC review), `/admin/products` (moderation), `/admin/orders` (disputes, refunds needing attention, order cancellation), `/admin/payouts`, `/admin/cms` (pages, banners), `/admin/settings` (incl. maintenance mode) | staff roles; menu items follow each role's permissions |

- **Languages:** English, Kinyarwanda and French. The choice is kept in a `lang` cookie and sent to the
  API as `Accept-Language`. The interface strings are complete in English and partial in rw/fr.
  Missing strings fall back to English. CMS content and notifications are translated on the API side.
- **Payments:** mobile money and PayPal follow the API's redirect or USSD-prompt flows, and cards use
  Stripe Elements. Without gateway credentials, the order page shows **simulate success / failure**
  buttons (development only).
- Access checks in the web app only route the user. The API enforces every permission.

---

## Security notes

Phase 1 already includes:
- **Helmet** headers, a strict CORS allowlist, a 1 MB body limit, and request IDs on every request.
- **NoSQL injection** defences in three layers:
  1. Zod validates every body, query and param, so strings stay strings.
  2. `SanitizeMiddleware` strips `$` and `.` keys from body and params.
  3. Express's **simple** query parser means `?a[$ne]=x` never becomes an object. Mongoose also runs with `strict` + `strictQuery`.
  The global `sanitizeFilter` is deliberately not used, because it would also neutralise our own `$in`/`$gte` filters.
- Passwords are hashed with **argon2id** using OWASP parameters, and hashes are upgraded transparently.
- **AES-256-GCM** field encryption (`v1:` prefix to allow key rotation) for TOTP secrets, payout account numbers, prescription patient fields and secret settings. The key comes from `DATA_ENCRYPTION_KEY`.
  For stronger guarantees, MongoDB **Queryable Encryption / CSFLE** with a KMS (AWS KMS, Azure Key Vault) can replace this layer for the prescription collection.
- Errors use one shape: `{ statusCode, code, message, errors?, requestId }`. Stack traces are never sent to clients.
- **Privacy** (Rwanda Law No. 058/2021, GDPR):
  - Consent records are stored with a version and IP.
  - `GET /users/me/export` returns your data.
  - `DELETE /users/me` erases personal data. Legal records (orders, Rx decisions) are kept pseudonymised.

Later phases added:
- **Payments:** webhook signature checks on the raw body, replay protection (timestamp tolerance,
  unique event IDs), amount and currency checks against the charge, idempotency keys on every
  money-moving request, and no card data on our servers (cards are entered on Stripe, Flutterwave
  or PayPal pages). Return URLs are restricted to `APP_URL` (no open redirects).
- **Money integrity:** wallet debits are conditional updates that cannot go negative, ledger rows
  are append-only, and a daily job reconciles balances against the ledger.
- **Least privilege:** sellers, pharmacists and riders only reach their own store's data. Payout
  approval requires a second person (the requester cannot approve).
- **Uploads:** content-type sniffing, size limits, private storage, short-lived signed URLs.
- **Rate limits** shared across instances through Redis (`THROTTLE_REDIS=true`); it fails open
  and logs an error if Redis is unreachable.
- **CSV exports** neutralise spreadsheet formulas (`=`, `+`, `-`, `@`).
- CI runs `npm audit` on production dependencies.

- **Web app:** strict Content Security Policy (only Stripe.js is allowed as a third-party script),
  HSTS, `nosniff`, `frame-ancestors 'none'`. The access token lives in memory only, and the refresh
  token is an httpOnly cookie on the app's own origin. CMS Markdown is rendered with raw HTML
  disabled and links limited to http(s), mailto and relative URLs.

Still to do before launch: an external penetration test, and replacing the placeholder legal texts.

---

## Testing

```bash
npm test
```

- Tests run against a real **in-memory MongoDB replica set** (`mongodb-memory-server`), so transactions, TTL, unique and 2dsphere indexes behave as they do in production. No Docker is needed.
  The first run downloads a MongoDB binary (about 100 MB, cached in `~/.cache/mongodb-binaries`).
- `test/unit`: RBAC matrix, crypto, sanitiser, cursor pagination, money maths, drug-interaction rules, CSV export, file sniffing, Stripe signatures.
- `test/e2e`: the full HTTP stack through supertest.
  - **Auth and RBAC:** registration, login, lockout, NoSQL-injection attempts, refresh rotation and reuse detection, OTP sign-up, password reset, TOTP 2FA, data export and deletion, privilege escalation, suspension, impersonation.
  - **Marketplace:** cart → order → simulated payment → escrow → seller fulfilment with the handover code → escrow release (exactly once) → payout with four-eyes approval → cancellation with refund and restock, double-payment refusal, cross-customer and cross-store isolation, bad webhook signatures. Every money test ends by checking the ledger balances.
  - **Prescriptions:** the order is held until a pharmacist of that store approves; the queue is store-scoped; patient data is encrypted at rest; rejection cancels and restocks; disguised uploads are refused.

---

## API documentation

Swagger UI is served at `/docs` when `SWAGGER_ENABLED=true`. Request bodies are generated from the same
Zod schemas that validate them, so the docs can't drift from the validation.

---

## Deployment

**Containers:** build from the repo root:
```bash
docker build -f apps/api/Dockerfile -t ropharma-api .
docker build -f apps/web/Dockerfile --build-arg API_INTERNAL_URL=http://api:4000 -t ropharma-web .
docker compose --profile full up -d     # local full stack: http://localhost:3000
```
`API_INTERNAL_URL` is compiled into the web app's `/api/v1` proxy, so pass it at build time. Set the
API's `APP_URL` to the public web address (used in emails and links) and `CORS_ORIGINS` to match.

**Production checklist**
1. Run MongoDB Atlas with a replica set, IP allowlist, a least-privilege user and backups (see above).
2. Set `NODE_ENV=production`, `TRUST_PROXY=true` behind a load balancer, `SWAGGER_ENABLED=false` (or protect `/docs`), and `OTP_DEV_ECHO=false`.
3. Generate unique secrets per environment and keep them in your platform's secret manager.
4. Use Redis: `QUEUE_DRIVER=bullmq`, `THROTTLE_REDIS=true`, `REDIS_URL` pointing at a managed instance.
5. Use S3-compatible storage: `STORAGE_DRIVER=s3`, a private bucket with default encryption and public access blocked, and a separate public bucket (or CDN) for product images.
6. Configure real SMS and email providers, and each payment provider's credentials and webhook URL (see `.env.example`). Set `MOMO_CALLBACK_SECRET`.
7. Release step: `node apps/api/dist/scripts/sync-indexes.js`, then start the new containers.
8. Terminate TLS at the load balancer. Cookies are `Secure` in production.

The CI workflow ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs a dependency audit, the typecheck, tests, build and Docker build on every push and PR.

---

## Payment sandbox keys

The integrations are implemented, but they have only run against the simulator. Testing them for
real needs sandbox credentials. For Stripe, Flutterwave and PayPal, sandbox keys are available
from their dashboards in minutes. The mobile-money providers take longer:

**MTN MoMo (Rwanda)**
1. Sign up at https://momodeveloper.mtn.com and subscribe to the **Collections** and **Disbursements** products. Each gives a *Primary key* (`Ocp-Apim-Subscription-Key`).
2. In sandbox, create an API user and key yourself:
   `POST /v1_0/apiuser` (with your UUID as `X-Reference-Id`), then `POST /v1_0/apiuser/{uuid}/apikey`.
   Do this separately for Collections and Disbursements.
3. Sandbox currency is **EUR** and the target environment is `sandbox`. Test MSISDNs such as `46733123450` return deterministic results.
4. Production: apply through MTN Rwanda (MoMo for business). They issue the production API user and key and the `mtnrwanda` target environment.

**Airtel Money**
1. Register at https://developers.airtel.africa, create an application, and add the **Collection** and **Disbursement** products for Rwanda.
2. Use the sandbox `client_id` and `client_secret` with `https://openapiuat.airtel.africa`.
3. Disbursements need an encrypted PIN, which uses Airtel's RSA public key from the portal.
4. Production: Airtel reviews the KYC and the go-live checklist, then issues production credentials.

---

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 | Architecture, MongoDB replica set, all models & indexes, auth (password/OTP/Google/2FA), RBAC, audit log, seed, Docker, CI | ✅ |
| 2 | Catalog API, inventory batches (FEFO, expiry rules), Atlas Search, cart, checkout | ✅ API |
| 3 | Payment provider layer: MoMo, Airtel, Stripe/Flutterwave, PayPal, COD; webhooks; wallet, ledger, escrow; refunds; reconciliation | ✅ API |
| 4 | Prescriptions & pharmacist workflow, interaction rules, signed URLs | ✅ API |
| 5 | Seller onboarding/KYC, staff, order fulfilment, dashboard and sales reports, payouts | ✅ API |
| 6 | Admin: seller approval, orders and disputes, settings, zones, coupons, moderation, recalls, reports (CSV), audit trail | ✅ API |
| 7 | Delivery (riders, couriers, handover codes), notifications (SMS/email/in-app, en/rw/fr), reviews, CMS | ✅ API |
| 8 | Redis rate limits and queues, maintenance mode, Docker and CI updates, e2e tests | ✅ API |
| – | Next.js web app: storefront, checkout, customer, seller, pharmacist, rider and admin dashboards | ✅ builds; not yet tried by hand |
| – | Web app: automated tests (Playwright), full Kinyarwanda and French interface translations (partial today) | ⏳ |
| – | Not tested against live gateways: MoMo, Airtel, Stripe, Flutterwave and PayPal have only run on the simulator | ⚠️ needs sandbox keys |
| – | Push notifications: tokens are stored, but no push provider (FCM/APNs) is connected | ⏳ |
