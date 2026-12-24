<!-- Example output of scripts/issues.py, for a made-up project. Real drafts are written to issues/<ID>.md in the run folder. -->

# Retry after a timeout writes the order row twice

**Severity:** High · **Category:** integrity · **Where:** [`src/orders/OrderStore.java:212`](https://github.com/acme/shop/blob/9f2c1e0/src/orders/OrderStore.java#L212) · **Since:** `4be1c0d`

## What happens

Two order rows with the same order number; the customer is charged twice by the nightly billing job.

## How to reproduce

1. Start the service with the default config and a Postgres that delays INSERTs by 3 s (pg_sleep trigger).
2. POST /orders with {"number": "A-1", "amount": 10}.
3. SELECT count(*) FROM orders WHERE number = 'A-1'.

**Expected:** 1 row.

**Actual:** 2 rows.

## Why

OrderStore.java:212 retries the whole INSERT; OrderStore.java:230 has no unique key or idempotency check; BillingJob.java:51 bills every row.

Contract: OrderStore javadoc: "an order is stored exactly once".

## Suggested fix

Use INSERT ... ON CONFLICT (order_number) DO NOTHING, or retry only on errors that happen before the statement is sent.

## Test

OrderStoreTest: a store that times out once still holds one row for the order.

---
Found by a static [bug hunt](https://github.com/quantranhong1999/bug-hunt) and confirmed by a review panel (2/2 votes); not yet reproduced by running code.
