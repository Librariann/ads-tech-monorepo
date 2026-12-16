const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { localFetch } = require('../helpers/local-api');

async function signUpWorkspace(ds, entities, email) {
  const response = await localFetch('/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: randomUUID() }),
  });
  assert.equal(response.status, 201, 'Local fixture signup');
  const { accessToken } = await response.json();
  const user = await ds.getRepository(entities.User).findOneByOrFail({ email });
  const member = await ds
    .getRepository(entities.WorkspaceMember)
    .findOneByOrFail({ userId: user.id });
  return { userId: user.id, workspaceId: member.workspaceId, accessToken };
}

module.exports = { signUpWorkspace };
