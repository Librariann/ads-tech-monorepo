import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { GoogleAdsStateService } from './google-ads-state.service';

describe('GoogleAdsStateService', () => {
  const client = {
    set: jest.fn(),
    eval: jest.fn(),
  };
  const redisService = { client } as unknown as RedisService;
  const configService = {
    get: jest.fn((_name: string, fallback: string) => fallback),
  } as unknown as ConfigService;
  const service = new GoogleAdsStateService(redisService, configService);

  beforeEach(() => jest.clearAllMocks());

  it('stores an opaque state with a finite TTL', async () => {
    client.set.mockResolvedValue('OK');

    const state = await service.create({ userId: '10', workspaceId: '20' });

    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(client.set).toHaveBeenCalledWith(
      `google-ads:oauth-state:${state}`,
      JSON.stringify({ userId: '10', workspaceId: '20' }),
      'EX',
      600,
      'NX',
    );
  });

  it('consumes state through an atomic get-and-delete operation', async () => {
    client.eval.mockResolvedValue(
      JSON.stringify({ userId: '10', workspaceId: '20' }),
    );

    await expect(service.consume('valid-state')).resolves.toEqual({
      userId: '10',
      workspaceId: '20',
    });
    expect(client.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('DEL'"),
      1,
      'google-ads:oauth-state:valid-state',
    );
  });

  it('rejects an expired or already consumed state', async () => {
    client.eval.mockResolvedValue(null);

    await expect(service.consume('expired-state')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
