# Commerce ERP — Backend Server

A layered **Express 5 + TypeScript + Prisma + PostgreSQL** backend service powering Commerce ERP operations, third-party e-commerce/courier integrations, security enforcement, and automated database backups.

## Table of Contents

| Section | Description |
| :--- | :--- |
| [1. Overview](#1-overview) | Role of the backend in the ERP platform |
| [2. Architecture & Module Design](#2-architecture--module-design) | Layered structure, validation, and data access |
| [3. Core Capabilities](#3-core-capabilities) | Domain services, integrations, and automation |
| [4. Security Architecture](#4-security-architecture) | Encryption, auth verification, rate limiting, and audit logs |
| [5. Tech Stack](#5-tech-stack) | Runtime, ORM, validation, and middleware |
| [6. Getting Started](#6-getting-started) | Local setup, database sync, and production build |

---

## 1. Overview

`erp-server` serves as the central API and business logic engine for Commerce ERP. It isolates all third-party integrations, database transactions, RBAC enforcement, credential encryption, and scheduled maintenance tasks from the Next.js frontend.

---

## 2. Architecture & Module Design

The codebase follows a clean **Layered Modular Architecture**:

- **Routes:** Define HTTP endpoints, request validation schemas, and permission requirements.
- **Controllers:** Parse validated inputs, invoke service operations, and return standardized JSON envelopes.
- **Services:** Encapsulate business logic, third-party API orchestration, caching, and Prisma database transactions.
- **Validation:** Strict runtime input validation powered by **Zod** schemas per module.
- **Cross-Cutting Middleware:** Centralized error handling, JWT/JWKS authentication, granular RBAC authorization, and automatic mutation auditing.

---

## 3. Core Capabilities

- **E-Commerce & Courier Orchestration:** Unified service layer integrating with WooCommerce and SteadFast Courier, featuring dynamic active-store credential resolution with environment fallbacks.
- **Platform Management & Health Checks:** Live connection ping checks with latency reporting, connect/disconnect controls, and automated courier booking when orders enter processing.
- **Webhook Processing:** Signature-verified incoming order event handling for automated parcel dispatch and status tracking.
- **Money & Parcel Safety Rules:**
  - COD is capped server-side to the unpaid balance (integer paisa) on single, bulk and resend booking; paid orders default to COD 0.
  - Resend runs under a per-order lock. When a previous parcel is still active it returns an `ACTIVE_PARCEL` confirmation warning instead of a hard block; a confirmed (`force`) resend supersedes the old booking and is audited with the acting user.
  - Refunds are capped at order total minus prior refunds; undelivered COD orders cannot be refunded because no money was received.
  - Profit is payout-based cash: SteadFast net payouts (all pages synced) + gross wallet receipts — refunds once — delivered product cost — other expenses.
  - Scanned returns appear in Return Restock whatever the Woo status; restock claims one received parcel, requires its order, and verifies quantity against the Woo order.
- **Operational Persistence:** PostgreSQL-backed modules for expenses, product costs, stock movement logs, customer/order notes, delivery reminders, employee attendance, and task management.
- **Order Detail:** A single-order view returning order/COD totals, refund total, paid state, payment timestamps and transaction ID, SteadFast consignment/tracking from order meta, line-item SKU/price/subtotal, notes, order activity and assignments.
- **Database Backup & Restore:**
  - AES-256-GCM encrypted full operational snapshots stored in PostgreSQL; download is admin-only and password-verified, returning a `.json.enc` file.
  - Configurable **Daily / Weekly** automatic backup schedules with retention pruning.
  - Transactional restore with PostgreSQL sequence resetting; sessions are excluded from the snapshot and cleared on restore, and `PayoutSync` is included so profit history survives restore. Backups created before the PayoutSync table existed will not restore.

---

## 4. Security Architecture

- **Encryption at Rest:** Sensitive integration secrets (store consumer secrets, webhook secrets, and courier secret keys) are encrypted using **AES-256-GCM** before persistence and masked on read.
- **Key separation:** keep `ENCRYPTION_KEY` stable and different from `CRON_SECRET`; never use all-zero or repeated-character secrets. A malformed `ENCRYPTION_KEY` (for example another env line pasted after it) is rejected. Changing `ENCRYPTION_KEY` requires re-encrypting existing `enc:v1:` store secrets and backup payloads.
- **Stateless Auth & RBAC:** Verifies Better Auth JWTs against remote JWKS and enforces role-based permissions (`admin` / `employee` + granular per-action keys) on every protected operation.
- **HTTP Hardening:** Configured with `helmet` security headers, reverse-proxy IP awareness (`trust proxy`), and strict origin CORS.
- **Rate Limiting:** Protects service endpoints against brute-force and traffic spikes via `express-rate-limit`.
- **Webhook & Cron Verification:** Incoming webhooks require valid HMAC-SHA256 signatures (`timingSafeEqual`), and scheduled cron triggers require a shared secret header.
- **Audit Logging:** Automatically records operational and administrative write actions in the activity log without exposing sensitive payloads.

---

## 5. Tech Stack

- **Runtime & Framework:** Node.js `22.x`, Express 5, TypeScript
- **Database & ORM:** PostgreSQL, Prisma 7 (`@prisma/adapter-pg`)
- **Validation & Security:** Zod, `jose-cjs`, `helmet`, `express-rate-limit`, Node `crypto`
- **File Handling:** Multer, `zlib`

---

## 6. Getting Started

### Prerequisites
- Node.js `22.x`
- PostgreSQL database instance

### Setup & Run

```bash
# Install dependencies
npm install

# Configure environment variables in .env
# (Port, Client origin, Auth URL, Database URL, Encryption key, and optional integration fallbacks)

# Generate Prisma Client and sync schema
npm run db:generate
npm run db:push

# Run in development
npm run dev

# Build and run in production
npm run build
npm start
```

## Current behavior (2026-12-13)

- **Users & access:** admins can `DELETE /users/:id` (non-admin only, not self); Better Auth sessions/accounts plus permissions, stores, notifications, attendance, tasks and assignments are removed. `PATCH /users/me` updates only name/phone/department/designation; status, email and employee code stay admin-managed. Non-active users get 403 from the API.\n- **Dashboard access:** the `/dashboard` route is open to admin and employee (`viewDashboard` removed). Admin always gets every permission, even if `UserPermission` rows say otherwise; `updateUserPermissions` ignores changes for an admin target. Notifications use `notifications.view`.
- **Settings:** `GET /settings` and `PATCH /settings` (admin) persist the General keys (`appName`, `slogan`, `phone`, `email`, `address`, `copyright`, `description`) in the `Setting` table; the currency endpoint remains open to signed-in admins/employees.
- **Pending parcels:** SteadFast exposes no `pending` state; pending rows are `delivery_processing` parcels whose `delivery_status` is `pending`. `GET /courier?filter=pending` reads those live pages, and the orders filter `steadfast_pending` maps their invoices through `CourierBooking` rows to Woo order ids (directly-booked parcels without a claim are omitted).
- **Per-user permissions** (`UserPermission`); roles no longer grant permissions. `employees.view`, `employees.manage`, `settings.view` removed. Employees can list employees (admin does CRUD), change their own password, and see their own Tasks/Attendance. Admin routes (stores, backups, activity, user permissions) are role-gated.
- **Print labels:** `GET /courier/labels?filter=<state>` returns every parcel matching the courier page filter (all SteadFast pages, store-scoped by booking claim) for one-label-per-page PDF printing in the frontend.
- **Multi-store:** all Woo data/actions are scoped by the request's selected store (`x-woo-store` -> AsyncLocalStorage). Non-admin with no store context is rejected (fail-closed). Store-scoped tables include expenses, product costs, notes, reminders, stock logs, courier bookings, received logs, scans, timeline, assignments and activity.
- **One shared SteadFast account** for all Woo stores: payouts, balance and courier stats are account-level ("All stores"); no per-store payout split (SteadFast has no such endpoint). Employee courier views are store-filtered by claim. New SteadFast invoices are store-prefixed (`S{storeId}-{orderNumber}`) so the same order number in two stores cannot duplicate-fail; old plain invoices still resolve for tracking/resend/scan. Scan restock failure is surfaced: total failure releases the scan claim for retry, partial failure keeps it and asks for manual fix. Active-parcel guard and resend supersede are scoped by store + order, so the same order ID in another store is never blocked or superseded.
- **Accounts:** per-store revenue/COGS/expenses/costs; Net Profit is store-pure accrual excluding shared SteadFast payouts/courier fees. Refunds are recorded only via Expenses; the `/orders/:id/refund` route and `refundOrder` service were removed. If a WooCommerce order/product page fails to load, or the 1000-order cap is hit, Accounts/Dashboard show a warning that profit may be understated instead of silently using partial data.
- **Scan:** unique per-consignment `dedupeKey`; one successful scan restocks exact product/variation quantities; duplicate scans blocked; restock uses `skipClaim` from scan.
- **Permissions:** each `PERMISSIONS` entry has a description. Delete/category actions are consolidated into `products.edit`; product cost also uses `products.edit`; return restock uses `courier.scan`. One `courier.book` key gates both `/courier/book` and `/courier/book-orders`; resend, scan and pickup are separate keys. Stores/backup routes stay admin-role gated. Every gated route returns 403; new permission keys are backfilled for existing users from legacy role defaults.
- **Notifications:** `UserNotification` with `(userId, eventKey)` dedupe from Woo/SteadFast webhooks, order assignment, booking failures and new SteadFast payouts; shared items go to admins. `OrderStatusSnapshot` stores the last Woo status per store+order, so metadata-only `order.updated` webhooks do not create repeated notifications. The panel and unread badge only count the last 7 days. Store cards persist per-store WordPress username/application password (encrypted) for media uploads; the selected store is used and there is no cross-store env fallback.
- **Backups** include every app table (stores, permissions/roles, settings, expenses/categories, costs, reminders, order notes/activity/timeline/assignments, stock, customer notes/assignments, courier bookings, received logs, scans, attendance, tasks, users, accounts, payouts, activity, notifications and `OrderStatusSnapshot`). Auth-only tables (`Session`, `Verification`, `Jwks`) are excluded; restore clears sessions and restores the rest.
- **Sync:** internal reconcile poller (`RECONCILE_INTERVAL_MINUTES`) plus a Vercel daily cron route.







