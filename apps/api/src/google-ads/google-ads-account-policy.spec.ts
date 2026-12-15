import {
  allowLocalGoogleAdsTestAccounts,
  isConnectableGoogleAdsAccount,
} from './google-ads-account-policy';

describe('Google Ads sandbox account policy', () => {
  const local = {
    NODE_ENV: 'development',
    GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true',
  };

  it.each(['ENABLED', 'CLOSED', 'CANCELED'])(
    'allows a verified sandbox account with status %s only in opted-in development',
    (status) => {
      expect(
        isConnectableGoogleAdsAccount({ status, testAccount: true }, local),
      ).toBe(true);
    },
  );

  it.each(['CLOSED', 'CANCELED', 'SUSPENDED', 'UNKNOWN'])(
    'never enables inactive production accounts with status %s',
    (status) => {
      expect(
        isConnectableGoogleAdsAccount({ status, testAccount: false }, local),
      ).toBe(false);
    },
  );

  it.each([
    { NODE_ENV: 'production', GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true' },
    { NODE_ENV: 'development', GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'false' },
    { NODE_ENV: 'development' },
    { GOOGLE_ADS_ALLOW_TEST_ACCOUNTS: 'true' },
  ])(
    'fails closed without both a development environment and explicit opt-in: %j',
    (env) => {
      expect(allowLocalGoogleAdsTestAccounts(env)).toBe(false);
      expect(
        isConnectableGoogleAdsAccount(
          { status: 'CLOSED', testAccount: true },
          env,
        ),
      ).toBe(false);
    },
  );

  it('does not allow suspended test accounts', () => {
    expect(
      isConnectableGoogleAdsAccount(
        { status: 'SUSPENDED', testAccount: true },
        local,
      ),
    ).toBe(false);
  });
});
