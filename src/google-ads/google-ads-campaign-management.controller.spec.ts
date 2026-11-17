import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import {
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../database/entities/enums';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { GoogleAdsCampaignManagementController } from './google-ads-campaign-management.controller';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import { UpdateGoogleAdsCampaignDto } from './dto/update-google-ads-campaign.dto';
import { GoogleAdsCampaignDiscoveryService } from './google-ads-campaign-discovery.service';

describe('campaign management HTTP boundary', () => {
  let app: INestApplication;
  let role: WorkspaceRole;
  const members = { findOne: jest.fn() };
  const discovery = { get: jest.fn() };
  const management = {
    list: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
    getUpdate: jest.fn(),
  };
  const id = '43e24589-933c-4d87-92ee-76da4479e834';
  const base = '/workspaces/1/integrations/google-ads/campaigns';
  const input = {
    requestId: id,
    version: 'a'.repeat(64),
    keywordRemovalConsent: false,
    searchAd: {
      adGroupName: 'Group',
      cpcBidMicros: '100000000',
      finalUrl: 'https://example.com/',
      headlines: ['One', 'Two', 'Three'],
      descriptions: ['First description', 'Second description'],
      keywords: ['one'],
      keywordMatchType: 'EXACT',
    },
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GoogleAdsCampaignManagementController],
      providers: [
        WorkspaceMemberGuard,
        WorkspaceRoleGuard,
        { provide: getRepositoryToken(WorkspaceMember), useValue: members },
        { provide: GoogleAdsCampaignManagementService, useValue: management },
        { provide: GoogleAdsCampaignDiscoveryService, useValue: discovery },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const incoming = context.switchToHttp().getRequest();
          if (incoming.headers.authorization !== 'Bearer offline')
            throw new UnauthorizedException();
          incoming.user = { id: '2' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    role = WorkspaceRole.OWNER;
    members.findOne.mockImplementation(async () => ({
      role,
      status: WorkspaceMemberStatus.ACTIVE,
      workspace: { id: '1', status: WorkspaceStatus.ACTIVE },
    }));
    management.list.mockResolvedValue({ items: [] });
    discovery.get.mockResolvedValue({ adGroups: [] });
    management.get.mockResolvedValue({ version: 'a'.repeat(64) });
    management.update.mockResolvedValue({ status: 'applied', requestId: id });
    management.getUpdate.mockResolvedValue({
      status: 'applied',
      requestId: id,
    });
  });
  afterAll(async () => {
    await app.close();
  });
  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MARKETER])(
    'permits %s using the authorized workspace only',
    async (allowed) => {
      role = allowed;
      await request(app.getHttpServer())
        .get(`${base}/managed`)
        .set('Authorization', 'Bearer offline')
        .expect(200);
      await request(app.getHttpServer())
        .get(`${base}/managed/${id}`)
        .set('Authorization', 'Bearer offline')
        .expect(200);
      const response = await request(app.getHttpServer())
        .post(`${base}/managed/${id}/updates`)
        .set('Authorization', 'Bearer offline')
        .send(input)
        .expect(201);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(management.update).toHaveBeenCalledWith('1', '2', id, input);
    },
  );
  it('denies unauthenticated users, non-members and viewers before any service method', async () => {
    await request(app.getHttpServer()).get(`${base}/managed`).expect(401);
    members.findOne.mockResolvedValueOnce(null);
    await request(app.getHttpServer())
      .get(`${base}/managed`)
      .set('Authorization', 'Bearer offline')
      .expect(404);
    role = WorkspaceRole.VIEWER;
    await request(app.getHttpServer())
      .post(`${base}/managed/${id}/updates`)
      .set('Authorization', 'Bearer offline')
      .send(input)
      .expect(403);
    await request(app.getHttpServer())
      .get(`${base}/updates/${id}`)
      .set('Authorization', 'Bearer offline')
      .expect(403);
    expect(management.list).not.toHaveBeenCalled();
    expect(management.update).not.toHaveBeenCalled();
    expect(management.getUpdate).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'ENABLED' },
    { version: 'invalid' },
    { keywordRemovalConsent: 'true' },
    { accountId: '99' },
    { searchAd: {} },
  ])('rejects invalid or override fields %s before writes', async (change) => {
    await request(app.getHttpServer())
      .post(`${base}/managed/${id}/updates`)
      .set('Authorization', 'Bearer offline')
      .send({ ...input, ...change })
      .expect(400);
    expect(management.update).not.toHaveBeenCalled();
  });
  it('validates update status UUID and scopes status lookup', async () => {
    await request(app.getHttpServer())
      .get(`${base}/updates/${id}`)
      .set('Authorization', 'Bearer offline')
      .expect(200);
    expect(management.getUpdate).toHaveBeenCalledWith('1', id);
    await request(app.getHttpServer())
      .get(`${base}/updates/invalid`)
      .set('Authorization', 'Bearer offline')
      .expect(400);
  });
  it('DTO requires all immutable-request inputs with no writeable resource IDs', async () => {
    expect(
      await validate(plainToInstance(UpdateGoogleAdsCampaignDto, input)),
    ).toHaveLength(0);
    for (const key of Object.keys(input)) {
      const copy = { ...input };
      delete copy[key];
      expect(
        (await validate(plainToInstance(UpdateGoogleAdsCampaignDto, copy)))
          .length,
      ).toBeGreaterThan(0);
    }
  });
  it('discovers live ads under authorized workspace with strict numeric IDs and no query overrides', async () => {
    const response = await request(app.getHttpServer())
      .get(`${base}/accounts/3/20/ads`)
      .set('Authorization', 'Bearer offline')
      .expect(200);
    expect(discovery.get).toHaveBeenCalledWith('1', '3', '20');
    expect(response.headers['cache-control']).toBe('private, no-store');
    discovery.get.mockClear();
    for (const path of [
      'accounts/0/20/ads',
      'accounts/3/20x/ads',
      'accounts/3/20/ads?workspaceId=99',
    ]) {
      await request(app.getHttpServer())
        .get(`${base}/${path}`)
        .set('Authorization', 'Bearer offline')
        .expect(400);
    }
    role = WorkspaceRole.VIEWER;
    await request(app.getHttpServer())
      .get(`${base}/accounts/3/20/ads`)
      .set('Authorization', 'Bearer offline')
      .expect(403);
    expect(discovery.get).not.toHaveBeenCalled();
  });
});
