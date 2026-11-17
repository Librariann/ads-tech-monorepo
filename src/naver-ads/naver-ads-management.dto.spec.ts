import { randomUUID } from 'crypto';
import { ValidationPipe } from '@nestjs/common';
import {
  naverManagementInput,
  NaverManagementOperationDto,
} from './naver-ads-management.dto';

describe('NAVER management input', () => {
  const make = (
    action = 'create_campaign',
    payload: Record<string, unknown> = {
      name: 'Campaign',
      dailyBudget: '1000',
    },
  ) =>
    ({
      requestId: randomUUID(),
      accountId: '23',
      action,
      payload,
    } as NaverManagementOperationDto);
  it('normalizes labels and UUID casing into a stable exact intent', () => {
    const input = make();
    input.requestId = input.requestId.toUpperCase();
    input.payload.name = '  Campaign  ';
    expect(naverManagementInput(input)).toEqual({
      ...input,
      requestId: input.requestId.toLowerCase(),
      payload: { name: 'Campaign', dailyBudget: '1000' },
    });
  });
  it.each([
    [
      'create_campaign',
      { name: 'Campaign', dailyBudget: '1000', userLock: false },
    ],
    ['create_campaign', { name: 'Campaign', dailyBudget: '0' }],
    ['create_campaign', { name: 'Campaign', dailyBudget: '1001' }],
    ['create_campaign', { name: 'Campaign', dailyBudget: '1000000001' }],
    ['create_campaign', { name: '   ', dailyBudget: '1000' }],
    ['create_campaign', { name: 'Campaign\n', dailyBudget: '1000' }],
    [
      'create_keyword',
      {
        campaignId: 'cmp-a',
        adgroupId: 'grp-a',
        keyword: 'x'.repeat(26),
        bidAmt: '70',
      },
    ],
    [
      'bid_keyword',
      {
        campaignId: 'cmp-a',
        adgroupId: 'grp-a',
        keywordId: '../escape',
        bidAmt: '70',
      },
    ],
    [
      'bid_adgroup',
      { campaignId: 'cmp-a', adgroupId: 'grp-a', bidAmt: '100010' },
    ],
    ['create_adgroup', { campaignId: 'cmp-a', name: 'Group', bidAmt: '70' }],
    ['resume_campaign', { campaignId: 'cmp-a' }],
  ])('rejects unsafe or unsupported intent %s %p', (action, payload) => {
    expect(() => naverManagementInput(make(action, payload))).toThrow();
  });
  it('accepts all six allowed actions with exact field sets and integer KRW', () => {
    const cases = [
      make(),
      make('budget_campaign', {
        campaignId: 'cmp-a',
        dailyBudget: '1000000000',
      }),
      make('create_adgroup', {
        campaignId: 'cmp-a',
        name: 'Group',
        bidAmt: '70',
        pcChannelId: 'bsn-a',
        mobileChannelId: 'bsn-a',
      }),
      make('bid_adgroup', {
        campaignId: 'cmp-a',
        adgroupId: 'grp-a',
        bidAmt: '100000',
      }),
      make('create_keyword', {
        campaignId: 'cmp-a',
        adgroupId: 'grp-a',
        keyword: 'keyword',
        bidAmt: '70',
      }),
      make('bid_keyword', {
        campaignId: 'cmp-a',
        adgroupId: 'grp-a',
        keywordId: 'kw-a',
        bidAmt: '70',
      }),
    ];
    for (const input of cases)
      expect(naverManagementInput(input)).toEqual(input);
  });
  it.each(['0', '9223372036854775808', '1 OR 1=1'])(
    'rejects invalid internal bigint %s',
    (accountId) => {
      expect(() => naverManagementInput({ ...make(), accountId })).toThrow();
    },
  );
  it('rejects unknown top-level fields through the request validation pipe', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    await expect(
      pipe.transform(
        { ...make(), userLock: false },
        { type: 'body', metatype: NaverManagementOperationDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
