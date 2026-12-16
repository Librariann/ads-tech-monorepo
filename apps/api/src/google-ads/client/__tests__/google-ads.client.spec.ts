import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleAdsClient } from '../google-ads.client';
import { GoogleAdsHttpService } from '../http.service';

describe('GoogleAdsClient', () => {
  const access = {
    account: { externalAccountId: '1234567890', loginCustomerId: '9876543210' },
    token: 'offline-token',
  };

  function setup(version = 'v26') {
    const http = { get: jest.fn(), postJson: jest.fn() };
    const client = new GoogleAdsClient(
      new ConfigService({ GOOGLE_ADS_API_VERSION: version }),
      http as unknown as GoogleAdsHttpService,
    );
    return { client, http };
  }

  it('keeps the account setup fallback separate from strict ad requests', () => {
    const { client, http } = setup(' ');
    client.listAccessibleCustomers(access.token);
    expect(http.get).toHaveBeenCalledWith(
      'https://googleads.googleapis.com/v25/customers:listAccessibleCustomers',
      { Authorization: 'Bearer offline-token' },
    );
    expect(() => client.prepareMutation(access, [])).toThrow(
      ServiceUnavailableException,
    );
    expect(http.postJson).not.toHaveBeenCalled();
  });

  it('validates a mutation before the final campaign check and sends it only on demand', async () => {
    const { client, http } = setup();
    const operations = [
      { campaignOperation: { update: { status: 'PAUSED' } } },
    ];
    const send = client.prepareMutation(access, operations);
    expect(http.postJson).not.toHaveBeenCalled();
    await send();
    expect(http.postJson).toHaveBeenCalledTimes(1);
    expect(http.postJson).toHaveBeenCalledWith(
      'https://googleads.googleapis.com/v26/customers/1234567890/googleAds:mutate',
      { partialFailure: false, mutateOperations: operations },
      {
        Authorization: 'Bearer offline-token',
        'login-customer-id': '9876543210',
      },
    );
  });

  it('keeps manager credentials scoped to each search across pages', async () => {
    const { client, http } = setup();
    http.postJson
      .mockResolvedValueOnce({ results: [1], nextPageToken: 'next' })
      .mockResolvedValueOnce({ results: [2] })
      .mockResolvedValueOnce({ results: [] });
    await expect(client.search(access, 'query')).resolves.toEqual([1, 2]);
    expect(http.postJson.mock.calls[1][1]).toEqual({
      query: 'query',
      pageToken: 'next',
    });
    expect(http.postJson.mock.calls[1][2]['login-customer-id']).toBe(
      '9876543210',
    );
    await client.search(
      { account: { externalAccountId: '1111111111' }, token: 'other' },
      'query',
    );
    expect(http.postJson.mock.calls[2][2]).toEqual({
      Authorization: 'Bearer other',
    });
  });

  it('stops on repeated page tokens', async () => {
    const { client, http } = setup();
    http.postJson.mockResolvedValue({ nextPageToken: 'repeat' });
    await expect(client.search(access, 'query')).rejects.toThrow(
      BadGatewayException,
    );
    expect(http.postJson).toHaveBeenCalledTimes(2);
  });
});
