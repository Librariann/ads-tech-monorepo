import { AccessibleGoogleAdsAccount } from '../types/google-ads.type';

type AccountEnvironment = NodeJS.ProcessEnv;
type AccountState = Pick<AccessibleGoogleAdsAccount, 'status' | 'testAccount'>;

export function allowLocalGoogleAdsTestAccounts(
  env: AccountEnvironment = process.env,
) {
  return (
    ['dev', 'development', 'test'].includes(env.NODE_ENV ?? '') &&
    env.GOOGLE_ADS_ALLOW_TEST_ACCOUNTS === 'true'
  );
}

export function isConnectableGoogleAdsAccount(
  account: AccountState,
  env: AccountEnvironment = process.env,
) {
  if (account.status === 'ENABLED') return true;
  // Google sandbox accounts have no billing and can be reported as closed.
  return (
    allowLocalGoogleAdsTestAccounts(env) &&
    account.testAccount === true &&
    ['CLOSED', 'CANCELED'].includes(account.status)
  );
}
