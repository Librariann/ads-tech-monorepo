import { UnauthorizedException } from '@nestjs/common';
import { MetaAdsStateService } from './meta-ads-state.service';

describe('MetaAdsStateService', () => {
  const client = { set: jest.fn(), eval: jest.fn() };
  const payload = { userId: '10', workspaceId: '20' };
  const state = 'a'.repeat(43);
  let service: MetaAdsStateService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new MetaAdsStateService({ client } as never);
  });

  it('reserves independent opaque states with a ten-minute TTL and NX', async () => {
    client.set.mockResolvedValue('OK');
    const first = await service.create(payload);
    const second = await service.create(payload);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
    expect(client.set).toHaveBeenCalledWith(
      `meta-ads:oauth-state:${first}`,
      JSON.stringify(payload),
      'EX',
      600,
      'NX',
    );
  });

  it('does not return an unreserved state', async () => {
    client.set.mockResolvedValue(null);
    await expect(service.create(payload)).rejects.toThrow(
      'reserve OAuth state',
    );
  });

  it('uses atomic get-and-delete and allows only one concurrent consumer', async () => {
    let stored: string | null = JSON.stringify(payload);
    client.eval.mockImplementation(async () => {
      const result = stored;
      stored = null;
      return result;
    });
    const results = await Promise.allSettled([
      service.consume(state),
      service.consume(state),
    ]);
    expect(results[0]).toEqual({ status: 'fulfilled', value: payload });
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: expect.any(UnauthorizedException),
    });
    expect(client.eval).toHaveBeenCalledWith(
      expect.stringMatching(/redis.call\('GET'.*redis.call\('DEL'/),
      1,
      `meta-ads:oauth-state:${state}`,
    );
  });

  it('rejects expired or unknown states', async () => {
    client.eval.mockResolvedValue(null);
    await expect(service.consume(state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it.each([
    '',
    'short',
    'a'.repeat(42),
    'a'.repeat(44),
    '!'.repeat(43),
    null,
    undefined,
  ])('rejects malformed state %j without Redis access', async (value) => {
    await expect(service.consume(value as string)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(client.eval).not.toHaveBeenCalled();
  });

  it.each([
    'not-json',
    'null',
    '{}',
    JSON.stringify({ userId: '0', workspaceId: '20' }),
    JSON.stringify({ userId: '10', workspaceId: '-1' }),
    JSON.stringify({ userId: '10', workspaceId: '2e1' }),
  ])('rejects malformed stored identities %s', async (value) => {
    client.eval.mockResolvedValue(value);
    await expect(service.consume(state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('preserves bigint identity strings and workspace binding', async () => {
    const identities = {
      userId: '9007199254740993',
      workspaceId: '9007199254740995',
    };
    client.eval.mockResolvedValue(JSON.stringify(identities));
    await expect(service.consume(state)).resolves.toEqual(identities);
  });
});
