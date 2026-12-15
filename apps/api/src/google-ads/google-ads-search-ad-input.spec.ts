import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateGoogleAdsCampaignDto } from './dto/create-google-ads-campaign.dto';
import { normalizeSearchAd, publicAdUrl } from './google-ads-search-ad-input';

export const searchAdFixture = {
  adGroupName: '테스트 광고그룹',
  cpcBidMicros: '100000000',
  finalUrl: 'https://ads-tech-frontend.vercel.app/',
  headlines: ['광고 관리의 시작', '내 광고 한눈에 보기', '그로우두애즈'],
  descriptions: [
    '광고 현황을 한곳에서 확인하세요.',
    '테스트 환경의 검색 광고입니다.',
  ],
  keywords: ['광고 관리', '광고 성과'],
  keywordMatchType: 'EXACT' as const,
};

describe('search ad input validation', () => {
  const input = {
    requestId: '43e24589-933c-4d87-92ee-76da4479e834',
    accountId: '3',
    name: 'Test',
    dailyBudgetMicros: '1000000000',
  };
  it('normalizes text without altering micros, order or URL content', () => {
    expect(
      normalizeSearchAd({ ...searchAdFixture, adGroupName: '  Group  ' }),
    ).toEqual({ ...searchAdFixture, adGroupName: 'Group' });
    expect(
      normalizeSearchAd({
        ...searchAdFixture,
        headlines: ['가'.repeat(15), 'A'.repeat(30), 'Third'],
      }),
    ).not.toBeNull();
    expect(
      normalizeSearchAd({
        ...searchAdFixture,
        headlines: ['가'.repeat(16), 'Second', 'Third'],
      }),
    ).toBeNull();
    expect(
      normalizeSearchAd({
        ...searchAdFixture,
        descriptions: ['가'.repeat(45), 'A'.repeat(90)],
      }),
    ).not.toBeNull();
    expect(
      normalizeSearchAd({
        ...searchAdFixture,
        descriptions: ['가'.repeat(46), 'Other description'],
      }),
    ).toBeNull();
  });
  it.each([
    { headlines: ['one', 'two'] },
    { headlines: Array.from({ length: 16 }, (_, i) => String(i)) },
    { headlines: ['ABC', 'abc', 'Three'] },
    { descriptions: ['same', ' same '] },
    { headlines: ['{Keyword:Default}', 'Two', 'Three'] },
    { headlines: ['one\u200b', 'two', 'three'] },
    { descriptions: ['one\nline', 'two'] },
    { keywords: [] },
    { keywords: ['same', 'SAME'] },
    { keywords: Array.from({ length: 21 }, (_, i) => String(i)) },
    { keywords: ['x'.repeat(81)] },
    { keywords: [Array.from({ length: 11 }, () => 'word').join(' ')] },
    { keywords: ['[keyword]'] },
    { keywords: ['"keyword"'] },
    { keywords: [1] },
    { cpcBidMicros: '0' },
    { cpcBidMicros: '1000000000001' },
    { keywordMatchType: 'UNKNOWN' },
    { adGroupName: ' ' },
    { status: 'ENABLED' },
    { finalUrl: 'javascript:alert(1)' },
  ])('rejects malformed/duplicate/injected content %s', (change) => {
    expect(normalizeSearchAd({ ...searchAdFixture, ...change })).toBeNull();
  });
  it.each([
    'http://example.com',
    'https://localhost/',
    'https://foo.local/',
    'https://foo.internal/',
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://[::1]/',
    'https://user:pass@example.com/',
    'https://example.com:444/',
    'https://example.com/#token',
    'https://foo.test/',
    'https://a.123/',
    'https://example.com:443/',
    'https://example.com/back\\slash',
    `https://example.com/${'x'.repeat(2048)}`,
  ])('rejects unsupported final URL %s', (url) => {
    expect(publicAdUrl(url)).toBe(false);
  });
  it('permits public HTTPS hostnames and ignores no unknown nested fields', () => {
    expect(publicAdUrl('https://example.com/a?x=1')).toBe(true);
    expect(publicAdUrl(searchAdFixture.finalUrl)).toBe(true);
    expect(
      normalizeSearchAd({ ...searchAdFixture, token: 'private' }),
    ).toBeNull();
  });
  it('accepts legacy campaign-only requests but validates every supplied nested object', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    expect(
      await validate(
        plainToInstance(CreateGoogleAdsCampaignDto, input),
        options,
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(CreateGoogleAdsCampaignDto, {
          ...input,
          searchAd: searchAdFixture,
        }),
        options,
      ),
    ).toHaveLength(0);
    for (const searchAd of [
      null,
      [],
      {},
      { ...searchAdFixture, status: 'ENABLED' },
    ]) {
      expect(
        (
          await validate(
            plainToInstance(CreateGoogleAdsCampaignDto, { ...input, searchAd }),
            options,
          )
        ).length,
      ).toBeGreaterThan(0);
    }
  });
});
