// Local PostgreSQL locks/journal are real; the provider never contacts Google.
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ds = require('../src/database/data-source').default;
const entities = Object.fromEntries(require('../src/database/entities').databaseEntities.map(entity => [entity.name, entity]));
const { GoogleAdsCampaignCreationService } = require('../src/google-ads/google-ads-campaign-creation.service');
const { AdAccountStatus, AdPlatform, AdPlatformConnectionStatus } = require('../src/database/entities/enums');

let fixture;
async function run() {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(ds.options.host), 'This test only permits local PostgreSQL');
  await ds.initialize();
  const email = `campaign-journal-test-${randomUUID()}@example.test`;
  const signup = await fetch('http://localhost:8000/auth/signup', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: randomUUID() }),
  });
  assert.equal(signup.status, 201, 'Local fixture signup');
  const user = await ds.getRepository(entities.User).findOneByOrFail({ email });
  const member = await ds.getRepository(entities.WorkspaceMember).findOneByOrFail({ userId: user.id });
  fixture = { userId: user.id, workspaceId: member.workspaceId };
  const { userId, workspaceId } = fixture;
  const connection = await ds.getRepository(entities.AdPlatformConnection).save({
    workspaceId, createdById: userId, platform: AdPlatform.GOOGLE_ADS,
    status: AdPlatformConnectionStatus.ACTIVE, accessTokenCiphertext: 'offline-fixture-not-a-token', scopes: [],
  });
  const account = await ds.getRepository(entities.AdAccount).save({
    workspaceId, connectionId: connection.id, platform: AdPlatform.GOOGLE_ADS,
    externalAccountId: '1234567890', name: 'Offline lock fixture', currency: 'KRW',
    timezone: 'Asia/Seoul', status: AdAccountStatus.ACTIVE,
  });
  let calls = 0;
  let loseResponse = false;
  const provider = {
    assertEnabled() {}, prepare: async () => ({ account, currency: 'KRW' }),
    create: async () => {
      calls++;
      if (loseResponse) throw new Error('Simulated lost provider response');
      return { campaignId: String(100 + calls), budgetResourceName: `customers/1234567890/campaignBudgets/${calls}`,
        adGroupId: '500', adResourceName: 'customers/1234567890/adGroupAds/500~600',
        keywordResourceNames: ['customers/1234567890/adGroupCriteria/500~700'] };
    },
  };
  const journal = ds.getRepository(entities.GoogleAdsCampaignCreation);
  const service = new GoogleAdsCampaignCreationService(ds, { check: async () => ({}) }, provider, ds.getRepository(entities.AdAccount), journal);
  const input = { requestId: randomUUID(), accountId: account.id, name: 'Concurrent test', dailyBudgetMicros: '1000000000',
    searchAd: { adGroupName: 'Offline group', cpcBidMicros: '100000000', finalUrl: 'https://example.com/',
      headlines: ['First headline', 'Second headline', 'Third headline'], descriptions: ['First description', 'Second description'],
      keywords: ['one'], keywordMatchType: 'EXACT' } };
  await Promise.all(Array.from({ length: 12 }, () => service.create(workspaceId, userId, input)));
  assert.equal(calls, 1, '12 requests must issue exactly one provider mutation');
  assert.equal(await journal.countBy({ workspaceId }), 1);
  assert.equal((await service.get(workspaceId, input.requestId)).status, 'created');
  const created = await service.get(workspaceId, input.requestId);
  assert.deepEqual(created.searchAd, input.searchAd);
  assert.equal(created.adGroupId, '500');
  assert.equal(created.adResourceName, 'customers/1234567890/adGroupAds/500~600');
  await assert.rejects(service.create(workspaceId, userId, { ...input, searchAd: { ...input.searchAd, keywords: ['changed'] } }), error => error.getStatus() === 409);
  await assert.rejects(service.create(workspaceId, userId, { ...input, dailyBudgetMicros: '2000000000' }), error => error.getStatus() === 409);
  const { GoogleAdsCampaignManagementService } = require('../src/google-ads/google-ads-campaign-management.service');
  let editCalls = 0;
  let editResponseLost = false;
  let live = { campaignId: created.campaignId, campaignStatus: 'PAUSED', adGroupId: created.adGroupId, adGroupName: input.searchAd.adGroupName,
    adGroupStatus: 'PAUSED', adStatus: 'PAUSED', adResourceName: created.adResourceName, finalUrls: [input.searchAd.finalUrl],
    headlines: input.searchAd.headlines, descriptions: input.searchAd.descriptions, cpcBidMicros: input.searchAd.cpcBidMicros,
    keywords: [{ text: 'one', matchType: 'EXACT', status: 'PAUSED', resourceName: created.keywordResourceNames[0] }], fetchedAt: new Date().toISOString() };
  const liveGroups = new Map([['500', live]]);
  let editBarrier;
  let editStarted;
  const editProvider = { apply: async (_context, binding, _before, desired) => {
    editCalls++;
    if (editStarted) editStarted();
    if (editBarrier) await editBarrier;
    if (editResponseLost) throw new Error('Simulated ambiguous edit response');
    const edited = { ...liveGroups.get(binding.adGroupId), adGroupName: desired.adGroupName, cpcBidMicros: desired.cpcBidMicros, finalUrls: [desired.finalUrl], headlines: desired.headlines, descriptions: desired.descriptions,
      keywords: desired.keywords.map((text, i) => ({ text, matchType: desired.keywordMatchType, status: 'PAUSED', resourceName: `customers/1234567890/adGroupCriteria/${binding.adGroupId}~${700 + i}` })) };
    liveGroups.set(binding.adGroupId, edited);
    return { keywordResourceNames: edited.keywords.map(item => item.resourceName) };
  } };
  const updates = ds.getRepository(entities.GoogleAdsCampaignUpdate);
  const bindings = ds.getRepository(entities.GoogleAdsManagedAd);
  const management = new GoogleAdsCampaignManagementService(ds, { check: async () => ({}) }, {
    assertEnabled() {}, prepare: async selected => ({ account: selected, currency: 'KRW' }),
    prepareRead: async selected => ({ account: selected, currency: 'KRW' }),
    details: async (_context, target) => JSON.parse(JSON.stringify({ ...liveGroups.get(target.adGroupId),
      campaignId: target.campaignId, adGroupId: target.adGroupId, adResourceName: target.adResourceName })),
  }, editProvider, ds.getRepository(entities.AdAccount), journal, updates, bindings);
  const managed = await management.get(workspaceId, input.requestId);
  assert.equal(managed.canEdit, true);
  const editInput = { requestId: randomUUID(), version: managed.version, keywordRemovalConsent: false,
    searchAd: { ...input.searchAd, adGroupName: 'Updated group', keywords: ['one', 'two'] } };
  await Promise.all(Array.from({ length: 12 }, () => management.update(workspaceId, userId, input.requestId, editInput)));
  assert.equal(editCalls, 1, '12 concurrent saves must produce exactly one external edit');
  assert.equal((await management.getUpdate(workspaceId, editInput.requestId)).status, 'applied');
  const afterEdit = await management.get(workspaceId, input.requestId);
  assert.equal(afterEdit.details.adGroupName, 'Updated group');
  assert.equal(afterEdit.details.keywords.length, 2);
  assert.notEqual(afterEdit.version, managed.version);
  assert.deepEqual((await service.get(workspaceId, input.requestId)).searchAd, input.searchAd, 'Creation snapshots stay immutable after edits');
  await assert.rejects(management.update(workspaceId, userId, input.requestId, { ...editInput, requestId: randomUUID() }), error => error.getStatus() === 409);
  await assert.rejects(management.update(workspaceId, userId, input.requestId, { ...editInput, searchAd: { ...editInput.searchAd, adGroupName: 'Different' } }), error => error.getStatus() === 409);
  await assert.rejects(management.get('999999999', input.requestId), error => error.getStatus() === 404);

  const reused = await management.registerExternal(workspaceId, account, created.campaignId, 'Reused', '500', created.adResourceName);
  assert.equal(reused.creationRequestId, input.requestId, 'Discovery reuses exactly matching completed creations');
  const registerExternal = (group, ad) => management.registerExternal(workspaceId, account, created.campaignId,
    'External fixture', group, `customers/1234567890/adGroupAds/${group}~${ad}`);
  const discoveries = await Promise.all(Array.from({ length: 12 }, () => registerExternal('800', '900')));
  const external = discoveries[0];
  assert.equal(new Set(discoveries.map(item => item.creationRequestId)).size, 1, 'Concurrent discoveries reuse one external binding');
  assert.match(external.creationRequestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await bindings.countBy({ workspaceId }), 1);
  assert.equal(await journal.countBy({ workspaceId }), 1, 'External discovery must never create fake creation requests');
  const externalSibling = await registerExternal('800', '901');
  const creationSibling = await registerExternal('500', '601');
  liveGroups.set('800', { ...live, adGroupId: '800',
    keywords: [{ text: 'one', matchType: 'EXACT', status: 'PAUSED', resourceName: 'customers/1234567890/adGroupCriteria/800~700' }] });
  await assert.rejects(management.get('999999999', external.creationRequestId), error => error.getStatus() === 404);
  await assert.rejects(management.registerExternal('999999999', account, created.campaignId, 'Foreign', '800',
    'customers/1234567890/adGroupAds/800~900'), error => error.getStatus() === 404);
  const externalInput = { ...editInput, requestId: randomUUID(), version: (await management.get(workspaceId, external.creationRequestId)).version };
  await Promise.all(Array.from({ length: 12 }, () => management.update(workspaceId, userId, external.creationRequestId, externalInput)));
  assert.equal(editCalls, 2, 'Concurrent external saves perform one additional provider edit');
  assert.equal((await management.getUpdate(workspaceId, externalInput.requestId)).status, 'applied');
  const externalBinding = await bindings.findOneByOrFail({ workspaceId, requestId: external.creationRequestId });
  assert.equal(externalBinding.managementRevision, 1);
  assert.equal((await registerExternal('800', '900')).creationRequestId, external.creationRequestId, 'Rediscovery remains stable after edits');
  const externalUpdate = await updates.findOneByOrFail({ workspaceId, requestId: externalInput.requestId });
  assert.equal(externalUpdate.creationId, null);
  assert.equal(externalUpdate.managedAdId, externalBinding.id);
  assert.equal(externalUpdate.groupKey, `${workspaceId}:1234567890:800`);
  const creationRow = await journal.findOneByOrFail({ workspaceId, requestId: input.requestId });
  await assert.rejects(updates.update({ id: externalUpdate.id }, { managedAdId: null }), error => error.code === '23514');
  await assert.rejects(updates.update({ id: externalUpdate.id }, { creationId: creationRow.id }), error => error.code === '23514');
  await assert.rejects(updates.update({ id: externalUpdate.id }, { managedAdId: '999999999' }), error => error.code === '23503');
  await assert.rejects(management.update(workspaceId, userId, external.creationRequestId, { ...externalInput, requestId: randomUUID() }), error => error.getStatus() === 409);

  let releaseEdit;
  const started = new Promise(resolve => { editStarted = resolve; });
  editBarrier = new Promise(resolve => { releaseEdit = resolve; });
  const heldInput = { ...externalInput, requestId: randomUUID(), version: (await management.get(workspaceId, external.creationRequestId)).version };
  const held = management.update(workspaceId, userId, external.creationRequestId, heldInput);
  await started;
  try {
    const siblingGet = await management.get(workspaceId, externalSibling.creationRequestId);
    assert.equal(siblingGet.canEdit, false);
    assert.equal(siblingGet.pendingUpdate, null, 'Sibling edit IDs must not be exposed as this binding\'s update');
    assert.equal(siblingGet.readonlyReason, '같은 광고그룹의 다른 광고 수정이 처리 중입니다. 잠시 후 다시 조회해 주세요.');
    await assert.rejects(management.update(workspaceId, userId, externalSibling.creationRequestId,
      { ...externalInput, requestId: randomUUID(), version: siblingGet.version }), error => error.getStatus() === 409);
  } finally { releaseEdit(); }
  assert.equal((await held).status, 'applied');
  editBarrier = undefined;
  editStarted = undefined;
  const beforeUnknownCalls = editCalls;
  editResponseLost = true;
  const uncertainEdit = { ...editInput, requestId: randomUUID(), version: afterEdit.version, searchAd: { ...editInput.searchAd, adGroupName: 'Uncertain update' } };
  assert.equal((await management.update(workspaceId, userId, input.requestId, uncertainEdit)).status, 'unknown');
  await management.update(workspaceId, userId, input.requestId, uncertainEdit);
  await assert.rejects(management.update(workspaceId, userId, input.requestId, { ...uncertainEdit, requestId: randomUUID() }), error => error.getStatus() === 409);
  assert.equal(editCalls, beforeUnknownCalls + 1, 'Unknown edit never resends external changes');
  assert.equal((await management.get(workspaceId, input.requestId)).canEdit, false);
  // Simulate synchronize:true adding the nullable column before migration backfill.
  const unknownCreationUpdate = await updates.findOneByOrFail({ workspaceId, requestId: uncertainEdit.requestId });
  await updates.update({ id: unknownCreationUpdate.id }, { groupKey: null });
  const legacySibling = await management.get(workspaceId, creationSibling.creationRequestId);
  assert.equal(legacySibling.canEdit, false, 'Legacy NULL group keys retain sibling locks');
  assert.equal(legacySibling.pendingUpdate, null);
  await assert.rejects(management.update(workspaceId, userId, creationSibling.creationRequestId,
    { ...editInput, requestId: randomUUID(), version: legacySibling.version }), error => error.getStatus() === 409);
  await updates.update({ id: unknownCreationUpdate.id }, { groupKey: `${workspaceId}:1234567890:500` });
  const siblingBinding = await bindings.findOneByOrFail({ workspaceId, requestId: creationSibling.creationRequestId });
  await assert.rejects(updates.save({ workspaceId, userId, creationId: null, managedAdId: siblingBinding.id,
    groupKey: `${workspaceId}:1234567890:500`, creationRequestId: siblingBinding.requestId, requestId: randomUUID(),
    requestHash: 'a'.repeat(64), baseVersion: legacySibling.version, searchAd: editInput.searchAd,
    keywordRemovalConsent: false, status: 'applying' }), error => error.code === '23505' && error.constraint === 'UQ_google_ads_update_group_unresolved');
  const externalUnknownInput = { ...externalInput, requestId: randomUUID(), version: (await management.get(workspaceId, external.creationRequestId)).version };
  assert.equal((await management.update(workspaceId, userId, external.creationRequestId, externalUnknownInput)).status, 'unknown');
  assert.equal((await management.update(workspaceId, userId, external.creationRequestId, externalUnknownInput)).status, 'unknown');
  const externalPendingSibling = await management.get(workspaceId, externalSibling.creationRequestId);
  assert.equal(externalPendingSibling.canEdit, false);
  assert.equal(externalPendingSibling.pendingUpdate, null);
  await assert.rejects(management.update(workspaceId, userId, externalSibling.creationRequestId,
    { ...externalUnknownInput, requestId: randomUUID(), version: externalPendingSibling.version }), error => error.getStatus() === 409);
  assert.equal(editCalls, beforeUnknownCalls + 2, 'Unknown external outcomes also prevent retries and sibling edits');
  loseResponse = true;
  const unknown = { ...input, requestId: randomUUID(), name: 'Lost response test' };
  assert.equal((await service.create(workspaceId, userId, unknown)).status, 'unknown');
  await service.create(workspaceId, userId, unknown);
  await assert.rejects(service.create(workspaceId, userId, { ...unknown, requestId: randomUUID() }), error => error.getStatus() === 409);
  assert.equal(calls, 2, 'Unknown response must not cause another provider write');
  const row = await journal.findOneByOrFail({ workspaceId, requestId: unknown.requestId });
  await assert.rejects(journal.save({ ...row, requestHash: '0'.repeat(64), id: undefined, requestId: randomUUID() }), error => error.code === '23505');
  await assert.rejects(service.get('999999999', input.requestId), error => error.getStatus() === 404);
  console.log('PASS: real PostgreSQL creation/external binding idempotency, 12-way edits, shared sibling group locks, legacy NULL-key locks, XOR/FK/index constraints, immutable snapshots, stale checks, unknown safety and workspace isolation. No Google writes.');
}

run().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (ds.isInitialized && fixture) {
    const { workspaceId, userId } = fixture;
    await ds.transaction(async manager => {
      for (const entity of [entities.GoogleAdsCampaignUpdate, entities.GoogleAdsManagedAd, entities.GoogleAdsCampaignCreation, entities.AdAccount,
        entities.AdPlatformConnection, entities.AuditLog, entities.Subscription,
        entities.BusinessProfile, entities.WorkspaceMember]) {
        await manager.delete(entity, { workspaceId });
      }
      await manager.delete(entities.Workspace, { id: workspaceId });
      await manager.delete(entities.User, { id: userId });
    });
  }
  if (ds.isInitialized) await ds.destroy();
});
