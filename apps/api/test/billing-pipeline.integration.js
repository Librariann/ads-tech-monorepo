const { randomUUID } = require('crypto');
const { config } = require('dotenv');
const { Pool } = require('pg');

config({ path: `.env.${process.env.NODE_ENV || 'dev'}` });
config();

const baseUrl = process.env.API_BASE_URL || 'http://localhost:8000';
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_DATABASE || 'ads_tech',
});
const fixtures = [];

async function request(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, init);
  return {
    status: response.status,
    body: await response.json().catch(() => null),
  };
}

async function createAccount(label) {
  const email = `billing-${label}-${Date.now()}-${randomUUID().slice(
    0,
    6,
  )}@example.com`;
  const signup = await request('/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      password: 'test-password-123',
      displayName: 'Billing Test',
    }),
  });
  assert(signup.status === 201, 'Unable to create test account', signup);

  const headers = {
    authorization: `Bearer ${signup.body.accessToken}`,
    'content-type': 'application/json',
  };
  const workspaces = await request('/workspaces', { headers });
  const workspaceId = workspaces.body?.[0]?.id;
  assert(workspaces.status === 200 && workspaceId, 'Workspace not found');
  fixtures.push({ workspaceId, email });
  return { headers, workspaceId };
}

function prepare(account, idempotencyKey) {
  return request(
    `/workspaces/${account.workspaceId}/billing/mock-payments/prepare`,
    {
      method: 'POST',
      headers: account.headers,
      body: JSON.stringify({ planCode: 'pro', idempotencyKey }),
    },
  );
}

function confirm(account, prepared, idempotencyKey, paymentId) {
  return request(
    `/workspaces/${account.workspaceId}/billing/mock-payments/confirm`,
    {
      method: 'POST',
      headers: account.headers,
      body: JSON.stringify({
        idempotencyKey,
        orderId: prepared.orderId,
        status: 'success',
        amount: prepared.amount,
        testMode: true,
        method: 'card',
        paymentId,
        approvedAt: new Date().toISOString(),
      }),
    },
  );
}

async function run() {
  const first = await createAccount('concurrency');
  const firstKey = `${randomUUID()}-idempotency`;
  const prepared = await Promise.all([
    prepare(first, firstKey),
    prepare(first, firstKey),
  ]);
  const attemptIds = prepared.map(({ body }) => body?.attemptId);
  assert(
    prepared.every(({ status }) => status === 201) &&
      new Set(attemptIds).size === 1,
    'Concurrent prepare was not idempotent',
    prepared,
  );

  const paymentId = `pay_${randomUUID()}`;
  const confirmed = await Promise.all([
    confirm(first, prepared[0].body, firstKey, paymentId),
    confirm(first, prepared[0].body, firstKey, paymentId),
  ]);
  assert(
    confirmed.every(
      ({ status, body }) => status === 201 && body?.status === 'succeeded',
    ),
    'Concurrent confirm was not idempotent',
    confirmed,
  );

  const committed = await pool.query(
    `select
      (select count(*)::int from billing_payment_attempts
        where workspace_id = $1 and idempotency_key = $2) attempts,
      (select count(*)::int from billing_transactions
        where workspace_id = $1 and metadata->>'idempotencyKey' = $2) transactions,
      (select count(*)::int from subscriptions
        where workspace_id = $1
          and status in ('trialing', 'active', 'past_due')) open_subscriptions`,
    [first.workspaceId, firstKey],
  );
  assert(
    JSON.stringify(committed.rows[0]) ===
      JSON.stringify({ attempts: 1, transactions: 1, open_subscriptions: 1 }),
    'Committed row counts are invalid',
    committed.rows[0],
  );

  const second = await createAccount('rollback');
  const secondKey = `${randomUUID()}-idempotency`;
  const secondPrepared = await prepare(second, secondKey);
  const collision = await confirm(
    second,
    secondPrepared.body,
    secondKey,
    paymentId,
  );
  assert(collision.status === 500, 'Forced transaction failure did not occur');

  const rollback = await pool.query(
    `select
      (select status::text from billing_payment_attempts
        where workspace_id = $1 and idempotency_key = $2) attempt_status,
      (select p.code from subscriptions s join plans p on p.id = s.plan_id
        where s.workspace_id = $1
          and s.status in ('trialing', 'active', 'past_due')) current_plan,
      (select count(*)::int from billing_transactions
        where workspace_id = $1) transactions`,
    [second.workspaceId, secondKey],
  );
  assert(
    JSON.stringify(rollback.rows[0]) ===
      JSON.stringify({
        attempt_status: 'pending',
        current_plan: 'starter',
        transactions: 0,
      }),
    'Failed confirmation was not rolled back',
    rollback.rows[0],
  );

  console.log(
    JSON.stringify(
      {
        concurrentPrepare: 'passed',
        concurrentConfirm: 'passed',
        rowLockAndIdempotency: committed.rows[0],
        transactionRollback: rollback.rows[0],
      },
      null,
      2,
    ),
  );
}

function assert(condition, message, details) {
  if (!condition) {
    throw new Error(
      `${message}${details ? `: ${JSON.stringify(details)}` : ''}`,
    );
  }
}

async function cleanup() {
  for (const fixture of fixtures.reverse()) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      for (const table of [
        'billing_transactions',
        'billing_payment_attempts',
        'subscriptions',
        'business_profiles',
        'workspace_members',
      ]) {
        await client.query(`delete from ${table} where workspace_id = $1`, [
          fixture.workspaceId,
        ]);
      }
      await client.query('delete from workspaces where id = $1', [
        fixture.workspaceId,
      ]);
      await client.query('delete from users where email = $1', [fixture.email]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
}

run()
  .finally(async () => {
    await cleanup();
    await pool.end();
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
