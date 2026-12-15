// Run: node test/google-ads-ad-group-creation.integration.js
// Requires the local API on :8000 and its PostgreSQL schema; never calls Google.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { ConflictException } = require('@nestjs/common');
const ds = require('../src/database/data-source').default;
const entities = Object.fromEntries(
  require('../src/database/entities').databaseEntities.map((entity) => [
    entity.name,
    entity,
  ]),
);
const {
  GoogleAdsAdGroupCreationService,
} = require('../src/google-ads/google-ads-ad-group-creation.service');
const {
  GoogleAdsCampaignManagementService,
} = require('../src/google-ads/google-ads-campaign-management.service');
const {
  AddGoogleAdsAdGroupCreations1793568000000: Migration,
} = require('../src/database/migrations/1793568000000-AddGoogleAdsAdGroupCreations');
const {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
} = require('../src/database/entities/enums');

const fixtures = [];
const version = 'a'.repeat(64);
const clone = (value) => JSON.parse(JSON.stringify(value));
const httpError = (status) => (error) => error.getStatus?.() === status;
const codeError = (code) => (error) =>
  error.getStatus?.() === 409 && error.getResponse().code === code;
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out: ${label}`)),
          10000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function localFetch(path, options) {
  return fetch(`http://localhost:8000${path}`, {
    ...options,
    signal: AbortSignal.timeout(10000),
  });
}
async function signup() {
  const fixture = { email: `ad-group-journal-${randomUUID()}@example.test` };
  fixtures.push(fixture);
  const response = await localFetch('/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: fixture.email, password: randomUUID() }),
  });
  assert.equal(response.status, 201, 'Local fixture signup');
  fixture.accessToken = (await response.json()).accessToken;
  const user = await ds
    .getRepository(entities.User)
    .findOneByOrFail({ email: fixture.email });
  fixture.userId = user.id;
  const member = await ds
    .getRepository(entities.WorkspaceMember)
    .findOneByOrFail({ userId: user.id });
  fixture.workspaceId = member.workspaceId;
  const connection = await ds
    .getRepository(entities.AdPlatformConnection)
    .save({
      workspaceId: fixture.workspaceId,
      createdById: user.id,
      platform: AdPlatform.GOOGLE_ADS,
      status: AdPlatformConnectionStatus.ACTIVE,
      accessTokenCiphertext: 'offline-fixture-not-a-token',
      scopes: [],
    });
  fixture.account = await ds.getRepository(entities.AdAccount).save({
    workspaceId: fixture.workspaceId,
    connectionId: connection.id,
    platform: AdPlatform.GOOGLE_ADS,
    externalAccountId: '1234567890',
    name: 'Offline ad group fixture',
    currency: 'KRW',
    timezone: 'Asia/Seoul',
    status: AdAccountStatus.ACTIVE,
  });
  return fixture;
}
const input = () => ({
  requestId: randomUUID(),
  version,
  searchAd: {
    adGroupName: 'Offline group',
    cpcBidMicros: '100000000',
    finalUrl: 'https://example.com/',
    headlines: ['First headline', 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'],
    keywords: ['one', 'two'],
    keywordMatchType: 'EXACT',
  },
});

async function migrationConstraints() {
  const runner = ds.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    const schema = `ad_group_test_${randomUUID().replace(/-/g, '')}`;
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET LOCAL search_path TO "${schema}"`);
    for (const table of ['workspaces', 'users', 'ad_accounts']) {
      await runner.query(`CREATE TABLE "${table}" (id bigint PRIMARY KEY)`);
      await runner.query(`INSERT INTO "${table}" VALUES (1), (2)`);
    }
    const migration = new Migration();
    await migration.up(runner);
    const requestId = randomUUID();
    const insert = (workspaceId, accountId, campaignId, request, status) =>
      runner.query(
        `INSERT INTO google_ads_ad_group_creations
       (workspace_id, user_id, account_id, campaign_id, request_id, request_hash, base_version,
        customer_id, campaign_name, currency, search_ad, status)
       VALUES ($1, 1, $2, $3, $4, $5, $5, '1234567890', 'Existing', 'KRW', $6, $7)`,
        [
          workspaceId,
          accountId,
          campaignId,
          request,
          version,
          JSON.stringify(input().searchAd),
          status,
        ],
      );
    const rejected = async (operation, check) => {
      await runner.query('SAVEPOINT expected_failure');
      try {
        await assert.rejects(operation, check);
      } finally {
        await runner.query('ROLLBACK TO SAVEPOINT expected_failure');
      }
    };
    await insert(1, 1, '10', requestId, 'creating');
    await rejected(
      () => insert(1, 1, '11', requestId, 'created'),
      (error) => error.code === '23505',
    );
    await insert(2, 2, '10', requestId, 'created');
    await rejected(
      () => insert(1, 1, '10', randomUUID(), 'unknown'),
      (error) =>
        error.code === '23505' &&
        error.constraint === 'UQ_google_ads_ad_group_unresolved',
    );
    await runner.query(
      "UPDATE google_ads_ad_group_creations SET status = 'unknown' WHERE workspace_id = 1",
    );
    await rejected(
      () => insert(1, 1, '10', randomUUID(), 'creating'),
      (error) => error.code === '23505',
    );
    await insert(1, 1, '10', randomUUID(), 'failed');
    await insert(1, 1, '10', randomUUID(), 'created');
    await insert(1, 1, '11', randomUUID(), 'creating');
    await rejected(
      () => insert(1, 1, '12', randomUUID(), 'invalid'),
      (error) => error.code === '23514',
    );
    await rejected(
      () => insert(1, 1, '12', 'not-a-uuid', 'failed'),
      (error) => error.code === '22P02',
    );
    await rejected(
      () => insert(1, 999, '12', randomUUID(), 'failed'),
      (error) => error.code === '23503',
    );
    await rejected(
      () => runner.query('DELETE FROM ad_accounts WHERE id = 1'),
      (error) => error.code === '23503',
    );
    await rejected(
      () => runner.query('DELETE FROM users WHERE id = 1'),
      (error) => error.code === '23503',
    );
    await rejected(
      () => migration.down(runner),
      (error) => /Cannot remove/.test(error.message),
    );
    await runner.query('DELETE FROM workspaces');
    assert.equal(
      (
        await runner.query(
          'SELECT count(*)::int AS count FROM google_ads_ad_group_creations',
        )
      )[0].count,
      0,
    );
    await migration.down(runner);
    console.log(
      'PASS: isolated migration UUID, workspace uniqueness, unresolved index, status/FK constraints and safe downgrade',
    );
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
}

async function run() {
  assert.ok(
    ['localhost', '127.0.0.1', '::1'].includes(ds.options.host),
    'Only local PostgreSQL is permitted',
  );
  const ready = await localFetch('/auth/me');
  assert.equal(
    ready.status,
    401,
    'Start the existing API on localhost:8000 before this test',
  );
  await ds.initialize();
  const [{ journalTable }] = await ds.query(
    `SELECT to_regclass('google_ads_ad_group_creations') AS "journalTable"`,
  );
  assert.ok(journalTable, 'Ad group journal schema must be ready');
  await migrationConstraints();
  const owner = await signup();
  const other = await signup();
  const journal = ds.getRepository(entities.GoogleAdsAdGroupCreation);
  const accounts = ds.getRepository(entities.AdAccount);
  const writes = [];
  const live = new Map();
  const state = (campaignId) => {
    if (!live.has(campaignId))
      live.set(campaignId, {
        empty: true,
        name: `Existing campaign ${campaignId}`,
      });
    return live.get(campaignId);
  };
  let inspectHook;
  let createHook;
  let bindingFailure = false;
  let readPreparations = 0;
  const campaigns = {
    assertEnabled() {},
    prepare: async (account) => ({ account, currency: account.currency }),
    prepareRead: async (account) => {
      readPreparations++;
      return { account, currency: account.currency };
    },
    create: async () => assert.fail('Must never create campaigns or budgets'),
  };
  const inspect = (campaignId) => {
    if (!state(campaignId).empty)
      throw new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_NOT_EMPTY' });
    return { name: state(campaignId).name, version };
  };
  const provider = {
    inspect: async (_context, campaignId) =>
      inspectHook ? inspectHook(campaignId) : inspect(campaignId),
    create: async (context, campaignId, searchAd, expectedVersion) => {
      assert.equal(expectedVersion, version);
      assert.deepEqual(
        Object.keys(searchAd).sort(),
        Object.keys(input().searchAd).sort(),
      );
      assert.equal(
        await journal.countBy({
          accountId: context.account.id,
          campaignId,
          status: 'creating',
        }),
        1,
        'A real committed reservation must exist before the external write',
      );
      writes.push({ campaignId, searchAd: clone(searchAd) });
      if (createHook) await createHook(campaignId);
      state(campaignId).empty = false;
      const adGroupId = String(500 + writes.length);
      return {
        adGroupId,
        adResourceName: `customers/1234567890/adGroupAds/${adGroupId}~600`,
        keywordResourceNames: [
          `customers/1234567890/adGroupCriteria/${adGroupId}~700`,
        ],
      };
    },
  };
  const entitlement = { check: async () => ({}) };
  const management = new GoogleAdsCampaignManagementService(
    ds,
    entitlement,
    campaigns,
    {},
    accounts,
    ds.getRepository(entities.GoogleAdsCampaignCreation),
    ds.getRepository(entities.GoogleAdsCampaignUpdate),
    ds.getRepository(entities.GoogleAdsManagedAd),
  );
  const registration = {
    registerExternal: async (...args) => {
      if (bindingFailure) throw new Error('Injected binding failure');
      return management.registerExternal(...args);
    },
  };
  const service = new GoogleAdsAdGroupCreationService(
    ds,
    entitlement,
    campaigns,
    provider,
    registration,
    accounts,
    journal,
  );
  const create = (
    campaignId,
    body,
    fixture = owner,
    selectedService = service,
  ) =>
    selectedService.create(
      fixture.workspaceId,
      fixture.userId,
      fixture.account.id,
      campaignId,
      body,
    );
  const pendingCode = codeError('GOOGLE_ADS_AD_GROUP_PENDING');
  const conflictCode = codeError('IDEMPOTENCY_CONFLICT');

  const prepared = await service.prepare(
    owner.workspaceId,
    owner.account.id,
    '100',
  );
  assert.equal(prepared.version, version);
  assert.equal(readPreparations, 1);
  assert.equal(await journal.countBy({ workspaceId: owner.workspaceId }), 0);
  assert.equal('dailyBudgetMicros' in prepared, false);

  const body = input();
  const snapshot = clone(body.searchAd);
  const allInspecting = deferred();
  let inspections = 0;
  inspectHook = async (campaignId) => {
    if (++inspections === 12) allInspecting.resolve();
    await bounded(allInspecting.promise, '12 concurrent preflights');
    return inspect(campaignId);
  };
  const results = await Promise.all(
    Array.from({ length: 12 }, () => create('100', body)),
  );
  inspectHook = undefined;
  assert.equal(
    writes.length,
    1,
    '12-way same-key race performs exactly one provider write',
  );
  assert.equal(
    await journal.countBy({
      workspaceId: owner.workspaceId,
      requestId: body.requestId,
    }),
    1,
  );
  assert.ok(
    results.every((result) => ['creating', 'created'].includes(result.status)),
  );
  const created = await service.get(owner.workspaceId, body.requestId);
  assert.equal(created.status, 'created');
  assert.deepEqual(created.searchAd, snapshot);
  const binding = await ds
    .getRepository(entities.GoogleAdsManagedAd)
    .findOneByOrFail({
      workspaceId: owner.workspaceId,
      requestId: created.managementId,
    });
  assert.equal(binding.adResourceName, created.adResourceName);
  assert.equal(binding.campaignId, '100');
  for (const [campaignId, change] of [
    ['101', {}],
    ['100', { version: 'b'.repeat(64) }],
    ['100', { searchAd: { ...snapshot, keywords: ['changed'] } }],
    ['100', { searchAd: { ...snapshot, adGroupName: 'Changed' } }],
  ])
    await assert.rejects(
      create(campaignId, { ...body, ...change }),
      conflictCode,
    );
  await assert.rejects(
    service.create(
      owner.workspaceId,
      owner.userId,
      other.account.id,
      '100',
      body,
    ),
    conflictCode,
  );
  body.searchAd.headlines[0] = 'Caller mutated';
  created.searchAd.keywords.push('Response mutated');
  state('100').name = 'Provider renamed campaign';
  await ds
    .getRepository(entities.GoogleAdsManagedAd)
    .update(
      { id: binding.id },
      { name: 'Managed name changed', managementRevision: 1 },
    );
  assert.deepEqual(
    (await service.get(owner.workspaceId, body.requestId)).searchAd,
    snapshot,
  );
  assert.equal(
    (await service.get(owner.workspaceId, body.requestId)).campaignName,
    'Existing campaign 100',
  );
  const replayBody = { ...body, searchAd: snapshot };
  assert.equal((await create('100', replayBody)).status, 'created');
  await assert.rejects(
    create('100', input()),
    codeError('GOOGLE_ADS_CAMPAIGN_NOT_EMPTY'),
  );
  assert.equal(writes.length, 1);
  console.log(
    'PASS: 12-way idempotency, payload conflicts, immutable snapshot and real management binding',
  );

  // Keep one duplicate in preflight until the winner commits, then inspect the now nonempty campaign.
  const secondInspect = deferred();
  const committed = deferred();
  let raceInspections = 0;
  inspectHook = async (campaignId) => {
    if (++raceInspections === 1) {
      await bounded(secondInspect.promise, 'late duplicate preflight');
      return inspect(campaignId);
    }
    secondInspect.resolve();
    await bounded(committed.promise, 'winning request commit');
    return inspect(campaignId);
  };
  const raceBody = input();
  const raceRequests = Array.from({ length: 2 }, () =>
    create('110', raceBody).then((result) => {
      if (result.status === 'created') committed.resolve();
      return result;
    }),
  );
  try {
    assert.ok(
      (await Promise.all(raceRequests)).every(
        (result) => result.status === 'created',
      ),
    );
    assert.equal(
      writes.filter((write) => write.campaignId === '110').length,
      1,
    );
  } finally {
    committed.resolve();
    secondInspect.resolve();
    inspectHook = undefined;
  }

  // Observe PostgreSQL waiting on both actual row locks, not a JavaScript mutex.
  for (const [entity, id, campaignId] of [
    [entities.Workspace, owner.workspaceId, '120'],
    [entities.AdAccount, owner.account.id, '121'],
  ]) {
    const lock = ds.createQueryRunner();
    await lock.connect();
    await lock.startTransaction();
    let operation;
    try {
      const [{ pid }] = await lock.query('SELECT pg_backend_pid() AS pid');
      await lock.manager.findOneOrFail(entity, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      const before = writes.length;
      operation = create(campaignId, input());
      operation.catch(() => {});
      let blocked = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const rows = await ds.query(
          'SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        );
        if (rows.length) {
          blocked = true;
          break;
        }
        await delay(20);
      }
      assert.equal(
        blocked,
        true,
        `Reservation must wait for the ${entity.name} PostgreSQL row lock`,
      );
      assert.equal(writes.length, before);
    } finally {
      await lock.rollbackTransaction();
      await lock.release();
      if (operation) assert.equal((await operation).status, 'created');
    }
  }
  console.log(
    'PASS: fresh nonempty duplicate race and real PostgreSQL workspace/account row locks',
  );

  const entered = deferred();
  const release = deferred();
  createHook = async () => {
    entered.resolve();
    await bounded(release.promise, 'held provider');
  };
  const heldBody = input();
  const held = create('130', heldBody);
  held.catch(() => {});
  try {
    await bounded(entered.promise, 'held mutation start');
    assert.equal(
      (await service.get(owner.workspaceId, heldBody.requestId)).status,
      'creating',
    );
    assert.equal((await create('130', heldBody)).status, 'creating');
    await assert.rejects(create('130', input()), pendingCode);
    const row = await journal.findOneByOrFail({
      workspaceId: owner.workspaceId,
      requestId: heldBody.requestId,
    });
    await assert.rejects(
      journal.save({
        ...row,
        id: undefined,
        requestId: randomUUID(),
        requestHash: version,
      }),
      (error) =>
        error.code === '23505' &&
        error.constraint === 'UQ_google_ads_ad_group_unresolved',
    );
  } finally {
    release.resolve();
    await held;
    createHook = undefined;
  }
  assert.equal(writes.filter((write) => write.campaignId === '130').length, 1);

  createHook = async (campaignId) => {
    state(campaignId).empty = false;
    throw new Error('Provider committed but response was lost');
  };
  const unknownBody = input();
  assert.equal((await create('140', unknownBody)).status, 'unknown');
  createHook = undefined;
  assert.equal((await create('140', unknownBody)).status, 'unknown');
  await assert.rejects(create('140', input()), pendingCode);
  assert.equal(writes.filter((write) => write.campaignId === '140').length, 1);
  assert.equal(
    (await service.get(owner.workspaceId, unknownBody.requestId)).errorCode,
    'GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN',
  );

  createHook = async () => {
    throw new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_CHANGED' });
  };
  const failedBody = input();
  assert.equal((await create('150', failedBody)).status, 'failed');
  createHook = undefined;
  assert.equal((await create('150', failedBody)).status, 'failed');
  assert.equal(writes.filter((write) => write.campaignId === '150').length, 1);
  state('150').empty = false;
  await assert.rejects(
    create('150', input()),
    codeError('GOOGLE_ADS_CAMPAIGN_NOT_EMPTY'),
  );
  state('150').empty = true;
  assert.equal((await create('150', input())).status, 'created');
  assert.equal(writes.filter((write) => write.campaignId === '150').length, 2);
  console.log(
    'PASS: held sibling exclusion, unresolved unique index, unknown never replayed, failed retry only after fresh empty inspection',
  );

  bindingFailure = true;
  const unboundBody = input();
  const unbound = await create('160', unboundBody);
  bindingFailure = false;
  assert.equal(unbound.status, 'unknown');
  assert.ok(unbound.adGroupId && unbound.adResourceName);
  assert.equal(unbound.managementId, null);
  assert.equal((await create('160', unboundBody)).status, 'unknown');
  await assert.rejects(create('160', input()), pendingCode);
  assert.equal(writes.filter((write) => write.campaignId === '160').length, 1);

  // Fail only finalization; reservation and every subsequent read still use real PostgreSQL.
  const unavailableJournal = new Proxy(journal, {
    get(target, property) {
      if (property === 'update')
        return async () => {
          throw new Error('Injected journal finalization outage');
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const unavailableService = new GoogleAdsAdGroupCreationService(
    ds,
    entitlement,
    campaigns,
    provider,
    registration,
    accounts,
    unavailableJournal,
  );
  const unpersistedBody = input();
  const unpersisted = await create(
    '170',
    unpersistedBody,
    owner,
    unavailableService,
  );
  assert.equal(unpersisted.status, 'unknown');
  assert.ok(unpersisted.adResourceName && unpersisted.managementId);
  assert.equal(
    (await service.get(owner.workspaceId, unpersistedBody.requestId)).status,
    'creating',
  );
  assert.equal((await create('170', unpersistedBody)).status, 'creating');
  await assert.rejects(create('170', input()), pendingCode);
  assert.equal(writes.filter((write) => write.campaignId === '170').length, 1);

  const beforeForeign = writes.length;
  await assert.rejects(
    service.prepare(other.workspaceId, owner.account.id, '180'),
    httpError(404),
  );
  await assert.rejects(
    service.create(
      other.workspaceId,
      other.userId,
      owner.account.id,
      '180',
      replayBody,
    ),
    httpError(404),
  );
  await assert.rejects(
    service.get(other.workspaceId, body.requestId),
    httpError(404),
  );
  await assert.rejects(
    service.get(other.workspaceId, unknownBody.requestId),
    httpError(404),
  );
  await assert.rejects(
    service.get(owner.workspaceId, randomUUID()),
    httpError(404),
  );
  assert.equal(writes.length, beforeForeign);
  assert.equal(
    (await create('180', replayBody, other)).status,
    'created',
    'The same UUID is independent in another workspace',
  );
  assert.equal(
    (await service.get(other.workspaceId, body.requestId)).accountId,
    other.account.id,
  );
  assert.equal(
    (await service.get(owner.workspaceId, body.requestId)).accountId,
    owner.account.id,
  );
  const stored = await journal.findOneByOrFail({
    workspaceId: owner.workspaceId,
    requestId: body.requestId,
  });
  assert.equal('requestHash' in stored, false);
  assert.equal('dailyBudgetMicros' in stored, false);
  assert.equal('budgetResourceName' in stored, false);
  for (const fixture of fixtures) {
    assert.equal(
      await ds
        .getRepository(entities.GoogleAdsCampaignCreation)
        .countBy({ workspaceId: fixture.workspaceId }),
      0,
    );
    assert.equal(
      await ds
        .getRepository(entities.Campaign)
        .countBy({ workspaceId: fixture.workspaceId }),
      0,
    );
    assert.equal(
      await ds
        .getRepository(entities.CampaignBudgetAllocation)
        .countBy({ adAccountId: fixture.account.id }),
      0,
    );
  }
  console.log(
    'PASS: binding/finalization unknown safety, scoped status and workspace UUIDs; no campaign/budget models or writes',
  );
}

async function cleanup() {
  for (const fixture of fixtures.reverse()) {
    if (fixture.accessToken) {
      const response = await localFetch('/auth/logout-all', {
        method: 'POST',
        headers: { authorization: `Bearer ${fixture.accessToken}` },
      });
      assert.ok(
        [200, 201, 401].includes(response.status),
        'Revoke only owned fixture sessions',
      );
    }
    if (!ds.isInitialized) continue;
    const user = await ds
      .getRepository(entities.User)
      .findOneBy({ email: fixture.email });
    if (!user) continue;
    const members = await ds
      .getRepository(entities.WorkspaceMember)
      .findBy({ userId: user.id });
    await ds.transaction(async (manager) => {
      for (const member of members) {
        const workspaceId = member.workspaceId;
        for (const entity of [
          entities.GoogleAdsCampaignUpdate,
          entities.GoogleAdsAdGroupCreation,
          entities.GoogleAdsManagedAd,
          entities.GoogleAdsCampaignCreation,
          entities.GoogleAdsAccountCreation,
          entities.AdAccount,
          entities.AdPlatformConnection,
          entities.AuditLog,
          entities.UsageEvent,
          entities.Subscription,
          entities.BusinessProfile,
          entities.WorkspaceMember,
        ]) {
          await manager.delete(entity, { workspaceId });
        }
        await manager.delete(entities.Workspace, { id: workspaceId });
      }
      await manager.delete(entities.User, { id: user.id });
    });
    assert.equal(
      await ds.getRepository(entities.User).countBy({ email: fixture.email }),
      0,
    );
  }
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (error) {
      console.error('Fixture cleanup failed:', error);
      process.exitCode = 1;
    } finally {
      if (ds.isInitialized) await ds.destroy();
    }
  });
