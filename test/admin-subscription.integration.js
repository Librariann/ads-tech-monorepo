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

async function request(path, token, method = 'GET', body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: response.status,
    body: await response.json().catch(() => null),
  };
}

async function createAccount(label) {
  const email = `admin-test-${label}-${randomUUID()}@example.com`;
  const response = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123' }),
  });
  assert(response.status === 201, 'Signup failed');
  const tokens = await response.json();
  const workspaces = await request('/workspaces', tokens.accessToken);
  const workspaceId = workspaces.body?.[0]?.id;
  assert(workspaceId, 'Workspace not found');
  fixtures.push({ email, workspaceId });
  return { email, workspaceId, token: tokens.accessToken };
}

async function run() {
  const operator = await createAccount('operator');
  const customer = await createAccount('customer');
  const denied = await request('/admin/users', customer.token);
  assert(denied.status === 403, 'Non-admin was granted access', denied);

  await pool.query(
    'update users set is_platform_admin = true where email = $1',
    [operator.email],
  );
  const me = await request('/auth/me', operator.token);
  assert(me.body?.isPlatformAdmin === true, 'Admin flag not reflected in auth');
  const listing = await request(
    `/admin/users?query=${encodeURIComponent(customer.email)}`,
    operator.token,
  );
  assert(
    listing.status === 200 && listing.body?.total === 1,
    'User listing failed',
    listing,
  );

  const path = `/admin/workspaces/${customer.workspaceId}/manual-subscription`;
  const requestId = randomUUID();
  const endsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const grantBody = {
    planCode: 'pro',
    endsAt,
    reason: 'Service compensation for a customer',
    requestId,
  };
  const grants = await Promise.all([
    request(path, operator.token, 'POST', grantBody),
    request(path, operator.token, 'POST', grantBody),
  ]);
  assert(
    grants.every(
      (item) => item.status === 201 && item.body?.planCode === 'pro',
    ) && grants[0].body.subscriptionId === grants[1].body.subscriptionId,
    'Grant was not idempotent',
    grants,
  );
  const mismatched = await request(path, operator.token, 'POST', {
    ...grantBody,
    reason: 'Different reason for the same request',
  });
  assert(mismatched.status === 409, 'Reused request ID was accepted');
  const granted = await pool.query(
    `select
       (select count(*)::int from subscriptions where workspace_id = $1 and status = 'active') active,
       (select count(*)::int from audit_logs where workspace_id = $1 and action = 'manual_subscription.grant') audits`,
    [customer.workspaceId],
  );
  assert(
    granted.rows[0].active === 1 && granted.rows[0].audits === 1,
    'Grant rows invalid',
    granted.rows[0],
  );

  const revokeBody = {
    reason: 'Compensation period ended, return to Starter',
    requestId: randomUUID(),
  };
  const revokePath = `${path}/revoke`;
  const revokes = await Promise.all([
    request(revokePath, operator.token, 'POST', revokeBody),
    request(revokePath, operator.token, 'POST', revokeBody),
  ]);
  assert(
    revokes.every(
      (item) => item.status === 201 && item.body?.planCode === 'starter',
    ) && revokes[0].body.subscriptionId === revokes[1].body.subscriptionId,
    'Revoke was not idempotent',
    revokes,
  );
  const current = await pool.query(
    `select p.code, s.provider from subscriptions s join plans p on p.id = s.plan_id
     where s.workspace_id = $1 and s.status = 'active'`,
    [customer.workspaceId],
  );
  assert(
    current.rowCount === 1 && current.rows[0].code === 'starter',
    'Starter was not restored',
    current.rows,
  );

  const prepared = await request(
    `/workspaces/${customer.workspaceId}/billing/mock-payments/prepare`,
    customer.token,
    'POST',
    { planCode: 'pro', idempotencyKey: `${randomUUID()}-idempotency` },
  );
  assert(prepared.status === 201, 'Mock prepare failed', prepared);
  const blocked = await request(path, operator.token, 'POST', {
    ...grantBody,
    requestId: randomUUID(),
  });
  assert(blocked.status === 409, 'Pending payment was not protected');

  const confirmed = await request(
    `/workspaces/${customer.workspaceId}/billing/mock-payments/confirm`,
    customer.token,
    'POST',
    {
      idempotencyKey: prepared.body.idempotencyKey,
      orderId: prepared.body.orderId,
      status: 'success',
      amount: prepared.body.amount,
      testMode: true,
      method: 'card',
      paymentId: `pay_${randomUUID()}`,
      approvedAt: new Date().toISOString(),
    },
  );
  assert(confirmed.status === 201, 'Mock payment failed', confirmed);
  const paidBlocked = await request(path, operator.token, 'POST', {
    ...grantBody,
    requestId: randomUUID(),
  });
  assert(paidBlocked.status === 409, 'Paid subscription was overwritten');

  await pool.query(
    `update subscriptions set current_period_end = now() - interval '1 minute'
     where workspace_id = $1 and provider = 'manual' and status = 'active'`,
    [operator.workspaceId],
  );
  require('reflect-metadata');
  const dataSource = require('../dist/database/data-source').default;
  const {
    ManualSubscriptionExpiryService,
  } = require('../dist/admin/manual-subscription-expiry.service');
  await dataSource.initialize();
  try {
    await new ManualSubscriptionExpiryService(dataSource).runOnce();
  } finally {
    await dataSource.destroy();
  }
  const afterExpiry = await pool.query(
    `select
       (select count(*)::int from subscriptions where workspace_id = $1 and status = 'expired') expired,
       (select count(*)::int from subscriptions where workspace_id = $1 and status = 'active') active,
       (select count(*)::int from audit_logs where workspace_id = $1 and action = 'manual_subscription.expired') audits`,
    [operator.workspaceId],
  );
  assert(
    afterExpiry.rows[0].expired === 1 &&
      afterExpiry.rows[0].active === 1 &&
      afterExpiry.rows[0].audits === 1,
    'Automatic expiry failed',
    afterExpiry.rows[0],
  );

  await pool.query(
    'update users set is_platform_admin = false where email = $1',
    [operator.email],
  );
  const demoted = await request('/admin/users', operator.token);
  assert(demoted.status === 403, 'Admin demotion did not take effect');

  console.log(
    JSON.stringify(
      {
        nonAdminAccess: denied.status,
        listing: listing.body.total,
        grant: granted.rows[0],
        revoke: current.rows[0],
        pendingPaymentConflict: blocked.status,
        paidSubscriptionConflict: paidBlocked.status,
        automaticExpiry: afterExpiry.rows[0],
        demotedAccess: demoted.status,
      },
      null,
      2,
    ),
  );
}

function assert(condition, message, details) {
  if (!condition)
    throw new Error(`${message}: ${JSON.stringify(details ?? null)}`);
}

async function cleanup() {
  for (const fixture of fixtures.reverse()) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      for (const table of [
        'audit_logs',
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
