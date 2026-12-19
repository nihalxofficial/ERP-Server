# Commerce ERP — Backend Server

API and business-logic service for the ERP. Built with **Express 5**,
**TypeScript**, **Prisma 7**, and **PostgreSQL**.

## Contents

| Topic | Link |
|---|---|
| Quick start | [Quick start](#quick-start) |
| Environment variables | [Environment variables](#environment-variables) |
| Capabilities | [Capabilities](#capabilities) |
| Security | [Security](#security) |
| Architecture | [Architecture](#architecture) |
| Deployment notes | [Deployment notes](#deployment-notes) |

## Quick start

Requirements: Node.js `22.x` and PostgreSQL.

```bash
npm install
# create .env (see below)

npm run db:generate
npm run db:push

npm run dev
```

Production build:

```bash
npm run build
npm start
```

> Always use the project-local Prisma CLI on cPanel:
> `./node_modules/.bin/prisma ...`. Bare `npx prisma` can download Prisma 8
> and fail.

## Environment variables

| Name | Required | Note |
|---|---|---|
| `DB_PROVIDER` | Yes | `postgresql` |
| `DATABASE_URL` | Yes | PostgreSQL connection URL |
| `ENCRYPTION_KEY` | Yes | 64-char hex; encrypts store secrets and backups |
| `CRON_SECRET` | Yes | Strong secret; must match the frontend value |
| `CLIENT_URL` | Yes | Exact frontend origin for CORS |
| `TZ` | Optional | `Asia/Dhaka` |
| `WOOCOMMERCE_*`, `STEADFAST_*`, `RECONCILE_INTERVAL_MINUTES` | Optional | Fallbacks only; integrations are configured in Settings → Stores |

Keep `ENCRYPTION_KEY` stable and different from `CRON_SECRET`. Changing it makes
existing encrypted store secrets and backup payloads unreadable.

## Capabilities

- **WooCommerce & SteadFast:** credentials, webhook secrets/tokens, and the
  SteadFast pickup address ID are stored encrypted in the DB; per-store
  webhooks and store-scoped data. Woo/SteadFast API calls stay in the backend.
- **ERP stock:** `ErpProductMeta` stores cost and stock (default `10`).
  Manual single/bulk stock in-out, order-status webhooks, and return/scan
  restock update ERP stock; WooCommerce stock is ignored and never written.
- **Orders & courier:** order detail, status handling, booking, bulk booking,
  tracking, resend, returns, pickups, scan/restock, reminders, notifications.
- **Money rules:** COD capped to unpaid balance; refunds capped to order total
  minus prior refunds; resend uses a per-order lock; profit is payout-based.
- **Backups:** encrypted full snapshots in PostgreSQL, restore with sequence
  reset and safety snapshot, retention pruning, and daily/weekly schedules at
  a fixed local time (default `00:00` `Asia/Dhaka`).
- **Operations:** expenses, customer/order notes, assignments, timeline,
  attendance, tasks, activity log, and per-user permissions.

## Security

- Better Auth JWTs verified through remote JWKS.
- Role and per-user permission enforcement on protected routes.
- AES-256-GCM encryption for sensitive store/courier secrets.
- Webhook signature/token verification with timing-safe comparison.
- Helmet headers, CORS allowlist, and rate limiting.
- Audit logging for administrative and operational mutations.

## Architecture

- **Routes:** endpoints, validation schemas, and permission middleware.
- **Controllers:** parse validated input and return standard JSON responses.
- **Services:** business logic, Prisma transactions, and external API calls.
- **Validation:** Zod schemas per module.
- **Middleware:** auth, permissions, errors, and activity logging.

## Deployment notes

- Set all required env vars in the cPanel Node.js app and restart after changes.
- Install with `npm install --include=dev --ignore-scripts`, generate with
  `./node_modules/.bin/prisma generate`, build with `npm run build`, and start
  `dist/server.js`.
- Restart with cPanel **Stop → Start/Restart**; `tmp/restart.txt` alone is not
  enough under LiteSpeed.
- See the cPanel deployment guide in the frontend repository:
  `erp/docs/cpanel-deploy.md`.
