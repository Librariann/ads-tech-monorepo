import {
  INestApplication,
  ValidationPipe,
  ServiceUnavailableException,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import { ActiveSubscriptionRequiredException } from '../../../billing/entitlement-errors';
import { EntitlementService } from '../../../billing/entitlement.service';
import {
  EntitlementResource,
  WorkspaceRole,
} from '../../../database/entities/enums';
import { WorkspaceMemberGuard } from '../../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../../workspaces/guards/workspace-role.guard';
import { GoogleAdsConnectionsService } from '../connections.service';
import { GoogleAdsOAuthCallbackController } from '../../auth/callback.controller';
import { GoogleAdsAccountsController } from '../accounts.controller';
import { GoogleAdsOAuthService } from '../../auth/oauth.service';
import { GoogleAdsOnboardingService } from '../onboarding.service';
import { GoogleAdsAccountCreationService } from '../creation.service';

describe('Google Ads onboarding controller', () => {
  let app: INestApplication;
  let role: WorkspaceRole;
  const entitlement = { check: jest.fn() };
  const oauth = {
    createAuthorizationUrl: jest.fn(),
    handleCallback: jest.fn(),
  };
  const onboarding = { getOnboarding: jest.fn() };
  const creation = {
    availability: jest.fn(),
    create: jest.fn(),
    retryInvitation: jest.fn(),
  };
  let authenticated = true;
  let member = true;
  const creationInput = {
    requestId: '51e6be80-f058-46fe-a281-c9444ec9be38',
    name: 'Advertiser',
    currencyCode: 'KRW',
    timeZone: 'Asia/Seoul',
    invitationEmail: 'admin@example.com',
    invitationConsent: true,
  };
  const base = '/workspaces/20/integrations/google-ads';

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        GoogleAdsAccountsController,
        GoogleAdsOAuthCallbackController,
      ],
      providers: [
        WorkspaceRoleGuard,
        { provide: EntitlementService, useValue: entitlement },
        { provide: GoogleAdsOAuthService, useValue: oauth },
        { provide: GoogleAdsOnboardingService, useValue: onboarding },
        { provide: GoogleAdsConnectionsService, useValue: {} },
        { provide: GoogleAdsAccountCreationService, useValue: creation },
        {
          provide: ConfigService,
          useValue: { get: () => 'https://frontend.example/' },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context) => {
          if (!authenticated) throw new UnauthorizedException();
          context.switchToHttp().getRequest().user = { id: '10' };
          return true;
        },
      })
      .overrideGuard(WorkspaceMemberGuard)
      .useValue({
        canActivate: (context) => {
          if (!member) throw new ForbiddenException();
          context.switchToHttp().getRequest().workspaceContext = {
            workspace: { id: '20' },
            membership: { role },
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    role = WorkspaceRole.OWNER;
    authenticated = true;
    member = true;
    creation.availability.mockResolvedValue({
      availability: 'not_configured',
      code: 'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
    });
    creation.create.mockResolvedValue({
      id: '1',
      status: 'created',
      invitationStatus: 'sent',
    });
    creation.retryInvitation.mockResolvedValue({
      id: '1',
      status: 'created',
      invitationStatus: 'sent',
    });
    entitlement.check.mockResolvedValue({ currentUsage: 1, limit: 1 });
    oauth.createAuthorizationUrl.mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/test',
    });
    onboarding.getOnboarding.mockResolvedValue({
      status: 'authorization_required',
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'allows creation routes for %s before tenant OAuth',
    async (allowedRole) => {
      role = allowedRole;
      await request(app.getHttpServer())
        .get(`${base}/account-creation`)
        .expect(200)
        .expect({
          availability: 'not_configured',
          code: 'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
        });
      await request(app.getHttpServer())
        .post(`${base}/account-creations`)
        .send(creationInput)
        .expect(201);
      expect(creation.create).toHaveBeenCalledWith(
        '20',
        '10',
        expect.objectContaining(creationInput),
      );
      await request(app.getHttpServer())
        .post(`${base}/account-creations/1/retry-invitation`)
        .send({ invitationConsent: true })
        .expect(201);
      expect(creation.retryInvitation).toHaveBeenCalledWith('20', '1', {
        invitationConsent: true,
      });
      expect(oauth.createAuthorizationUrl).not.toHaveBeenCalled();
    },
  );

  it.each([WorkspaceRole.MARKETER, WorkspaceRole.VIEWER])(
    'denies creation routes for %s',
    async (deniedRole) => {
      role = deniedRole;
      await request(app.getHttpServer())
        .get(`${base}/account-creation`)
        .expect(403);
      await request(app.getHttpServer())
        .post(`${base}/account-creations`)
        .send(creationInput)
        .expect(403);
      await request(app.getHttpServer())
        .post(`${base}/account-creations/1/retry-invitation`)
        .send({ invitationConsent: true })
        .expect(403);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );

  it.each(['authentication', 'membership'])(
    'requires %s before contacting the creation service',
    async (guard) => {
      authenticated = guard !== 'authentication';
      member = guard !== 'membership';
      await request(app.getHttpServer())
        .post(`${base}/account-creations`)
        .send(creationInput)
        .expect(authenticated ? 403 : 401);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    { invitationConsent: false },
    { invitationConsent: 'true' },
    { invitationConsent: null },
    { connectionId: '70' },
    { managerCustomerId: '1111111111' },
    { workspaceId: '60' },
    { accessRole: 'STANDARD' },
    { emailAddress: 'other@example.com' },
    { currencyCode: 'EUR' },
    { timeZone: 'Bad/Zone' },
    { name: '   ' },
    { requestId: 'invalid' },
  ])(
    'rejects invalid or operator-controlled request fields %j',
    async (fields) => {
      await request(app.getHttpServer())
        .post(`${base}/account-creations`)
        .send({ ...creationInput, ...fields })
        .expect(400);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );

  it('requires retry consent and forbids changing email or injecting manager credentials', async () => {
    for (const body of [
      {},
      { invitationConsent: false },
      { invitationConsent: true, invitationEmail: 'other@example.com' },
      { invitationConsent: true, connectionId: '70' },
    ]) {
      await request(app.getHttpServer())
        .post(`${base}/account-creations/1/retry-invitation`)
        .send(body)
        .expect(400);
    }
    await request(app.getHttpServer())
      .post(`${base}/account-creations/invalid/retry-invitation`)
      .send({ invitationConsent: true })
      .expect(404);
    expect(creation.retryInvitation).not.toHaveBeenCalled();
  });

  it('returns the explicit unconfigured 503 without an OAuth connection or provider secrets', async () => {
    creation.create.mockRejectedValue(
      new ServiceUnavailableException({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
        message: 'Google Ads account creation is currently unavailable',
      }),
    );
    const response = await request(app.getHttpServer())
      .post(`${base}/account-creations`)
      .send(creationInput)
      .expect(503);
    expect(response.body.code).toBe(
      'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
    );
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'allows onboarding for %s',
    async (allowedRole) => {
      role = allowedRole;
      await request(app.getHttpServer())
        .get(`${base}/onboarding?connectionId=30`)
        .expect(200);
      expect(onboarding.getOnboarding).toHaveBeenCalledWith('20', '30');
    },
  );

  it('accepts an absent connectionId and bigint IDs without numeric coercion', async () => {
    await request(app.getHttpServer()).get(`${base}/onboarding`).expect(200);
    expect(onboarding.getOnboarding).toHaveBeenLastCalledWith('20', undefined);
    await request(app.getHttpServer())
      .get(`${base}/onboarding?connectionId=9007199254740993`)
      .expect(200);
    expect(onboarding.getOnboarding).toHaveBeenLastCalledWith(
      '20',
      '9007199254740993',
    );
  });

  it.each([
    '0',
    '-1',
    '1.5',
    'abc',
    '',
    '01',
    '1e3',
    '1&connectionId=2',
    '1&returnTo=https://evil.example',
  ])('rejects malformed query %s', async (value) => {
    await request(app.getHttpServer())
      .get(`${base}/onboarding?connectionId=${value}`)
      .expect(400);
    expect(onboarding.getOnboarding).not.toHaveBeenCalled();
  });

  it.each([WorkspaceRole.MARKETER, WorkspaceRole.VIEWER])(
    'denies %s on both guarded routes',
    async (deniedRole) => {
      role = deniedRole;
      await request(app.getHttpServer()).get(`${base}/onboarding`).expect(403);
      await request(app.getHttpServer())
        .post(`${base}/oauth/start`)
        .expect(403);
      expect(onboarding.getOnboarding).not.toHaveBeenCalled();
      expect(oauth.createAuthorizationUrl).not.toHaveBeenCalled();
    },
  );

  it('checks subscription before starting OAuth without denying full quota', async () => {
    await request(app.getHttpServer()).post(`${base}/oauth/start`).expect(201);
    expect(entitlement.check).toHaveBeenCalledWith(
      '20',
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    expect(oauth.createAuthorizationUrl).toHaveBeenCalledWith('10', '20');
    expect(entitlement.check.mock.invocationCallOrder[0]).toBeLessThan(
      oauth.createAuthorizationUrl.mock.invocationCallOrder[0],
    );
  });

  it('does not start OAuth without a subscription', async () => {
    entitlement.check.mockRejectedValue(
      new ActiveSubscriptionRequiredException(),
    );
    await request(app.getHttpServer()).post(`${base}/oauth/start`).expect(402);
    expect(oauth.createAuthorizationUrl).not.toHaveBeenCalled();
  });

  it('redirects successful OAuth to advertising with the new connection', async () => {
    oauth.handleCallback.mockResolvedValue({
      workspaceId: '20',
      connectionId: '30',
    });
    const response = await request(app.getHttpServer())
      .get('/integrations/google-ads/oauth/callback?state=test&code=test')
      .expect(302);
    expect(response.headers.location).toBe(
      'https://frontend.example/workspaces/20/advertising?googleAds=connected&connectionId=30',
    );
  });

  it('keeps failed OAuth on the safe advertising entry page', async () => {
    oauth.handleCallback.mockRejectedValue(new Error('authorization failed'));
    const response = await request(app.getHttpServer())
      .get(
        '/integrations/google-ads/oauth/callback?state=test&error=access_denied',
      )
      .expect(302);
    expect(response.headers.location).toBe(
      'https://frontend.example/advertising?googleAds=connection_failed',
    );
  });
});
