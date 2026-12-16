import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import { WorkspaceMember } from '../../../database/entities/workspace.entity';
import {
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../../../database/entities/enums';
import { WorkspaceMemberGuard } from '../../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../../workspaces/guards/workspace-role.guard';
import { GoogleAdsAdGroupsController } from '../ad-groups.controller';
import { GoogleAdsAdGroupCreationService } from '../creation.service';

describe('existing campaign ad-group creation HTTP boundary', () => {
  let app: INestApplication;
  let role: WorkspaceRole;
  const members = { findOne: jest.fn() };
  const creation = { prepare: jest.fn(), create: jest.fn(), get: jest.fn() };
  const id = '43e24589-933c-4d87-92ee-76da4479e834';
  const base = '/workspaces/1/integrations/google-ads/campaigns';
  const route = `${base}/accounts/3/20/ad-groups`;
  const body = {
    requestId: id,
    version: 'a'.repeat(64),
    searchAd: {
      adGroupName: 'Group',
      cpcBidMicros: '100000000',
      finalUrl: 'https://example.com/',
      headlines: ['One', 'Two', 'Three'],
      descriptions: ['First description', 'Second description'],
      keywords: ['keyword'],
      keywordMatchType: 'EXACT',
    },
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GoogleAdsAdGroupsController],
      providers: [
        WorkspaceMemberGuard,
        WorkspaceRoleGuard,
        { provide: getRepositoryToken(WorkspaceMember), useValue: members },
        { provide: GoogleAdsAdGroupCreationService, useValue: creation },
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
    creation.prepare.mockResolvedValue({ version: 'a'.repeat(64) });
    creation.create.mockResolvedValue({ requestId: id, status: 'created' });
    creation.get.mockResolvedValue({ requestId: id, status: 'created' });
  });
  afterAll(async () => {
    await app.close();
  });
  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MARKETER])(
    'authorizes %s using only server-derived workspace/user scope',
    async (allowed) => {
      role = allowed;
      const prepared = await request(app.getHttpServer())
        .get(`${route}/prepare`)
        .set('Authorization', 'Bearer offline')
        .expect(200);
      expect(prepared.headers['cache-control']).toBe('private, no-store');
      expect(creation.prepare).toHaveBeenCalledWith('1', '3', '20');
      const response = await request(app.getHttpServer())
        .post(route)
        .set('Authorization', 'Bearer offline')
        .send(body)
        .expect(201);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(creation.create).toHaveBeenCalledWith('1', '2', '3', '20', body);
      await request(app.getHttpServer())
        .get(`${base}/ad-group-requests/${id}`)
        .set('Authorization', 'Bearer offline')
        .expect(200);
      expect(creation.get).toHaveBeenCalledWith('1', id);
    },
  );
  it('rejects unauthenticated, non-member and viewer requests before any provider path', async () => {
    await request(app.getHttpServer()).get(`${route}/prepare`).expect(401);
    members.findOne.mockResolvedValueOnce(null);
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', 'Bearer offline')
      .send(body)
      .expect(404);
    role = WorkspaceRole.VIEWER;
    for (const path of [`${route}/prepare`, `${base}/ad-group-requests/${id}`])
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', 'Bearer offline')
        .expect(403);
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', 'Bearer offline')
      .send(body)
      .expect(403);
    expect(creation.prepare).not.toHaveBeenCalled();
    expect(creation.create).not.toHaveBeenCalled();
    expect(creation.get).not.toHaveBeenCalled();
  });
  it('rejects invalid IDs and query overrides on read/write/status routes', async () => {
    for (const path of [
      `${base}/accounts/0/20/ad-groups/prepare`,
      `${base}/accounts/3/20x/ad-groups/prepare`,
      `${route}/prepare?workspaceId=9`,
      `${base}/ad-group-requests/invalid`,
      `${base}/ad-group-requests/${id}?accountId=9`,
    ])
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', 'Bearer offline')
        .expect(400);
    await request(app.getHttpServer())
      .post(`${route}?campaignId=99`)
      .set('Authorization', 'Bearer offline')
      .send(body)
      .expect(400);
    expect(creation.prepare).not.toHaveBeenCalled();
    expect(creation.create).not.toHaveBeenCalled();
    expect(creation.get).not.toHaveBeenCalled();
  });
  it.each([
    { dailyBudgetMicros: '1' },
    { status: 'ENABLED' },
    { campaignId: '99' },
    { accountId: '99' },
    { name: 'New campaign' },
    { version: 'bad' },
    { requestId: 'bad' },
    { searchAd: {} },
  ])(
    'rejects campaign/budget/status overrides or invalid payload %s',
    async (change) => {
      await request(app.getHttpServer())
        .post(route)
        .set('Authorization', 'Bearer offline')
        .send({ ...body, ...change })
        .expect(400);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );
});
