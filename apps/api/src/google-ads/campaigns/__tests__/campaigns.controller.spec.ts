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
import { GoogleAdsCampaignCreationService } from '../creation.service';
import { GoogleAdsCampaignsController } from '../campaigns.controller';

describe('campaign creation authorization and validation HTTP boundary', () => {
  let app: INestApplication;
  let role: WorkspaceRole;
  const members = { findOne: jest.fn() };
  const creation = { create: jest.fn(), get: jest.fn(), details: jest.fn() };
  const base = '/workspaces/1/integrations/google-ads/campaigns';
  const input = {
    requestId: '43e24589-933c-4d87-92ee-76da4479e834',
    accountId: '3',
    name: ' Test ',
    dailyBudgetMicros: '1000000000',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GoogleAdsCampaignsController],
      providers: [
        WorkspaceMemberGuard,
        WorkspaceRoleGuard,
        { provide: getRepositoryToken(WorkspaceMember), useValue: members },
        { provide: GoogleAdsCampaignCreationService, useValue: creation },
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
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    role = WorkspaceRole.OWNER;
    members.findOne.mockImplementation(async () => ({
      id: '4',
      workspaceId: '1',
      userId: '2',
      role,
      status: WorkspaceMemberStatus.ACTIVE,
      workspace: { id: '1', status: WorkspaceStatus.ACTIVE },
    }));
    creation.create.mockResolvedValue({
      ...input,
      status: 'created',
      campaignId: '20',
    });
    creation.get.mockResolvedValue({
      requestId: input.requestId,
      status: 'creating',
    });
  });
  afterAll(async () => {
    await app.close();
  });
  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MARKETER])(
    'permits %s with workspace guards and sanitized DTO',
    async (allowedRole) => {
      role = allowedRole;
      const response = await request(app.getHttpServer())
        .post(base)
        .set('Authorization', 'Bearer offline')
        .send(input)
        .expect(201);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(creation.create).toHaveBeenCalledWith('1', '2', {
        ...input,
        name: 'Test',
      });
    },
  );
  it('denies a viewer from both mutation and request lookup', async () => {
    role = WorkspaceRole.VIEWER;
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer offline')
      .send(input)
      .expect(403);
    await request(app.getHttpServer())
      .get(`${base}/requests/${input.requestId}`)
      .set('Authorization', 'Bearer offline')
      .expect(403);
    expect(creation.create).not.toHaveBeenCalled();
    expect(creation.get).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .get(`${base}/requests/${input.requestId}/details`)
      .set('Authorization', 'Bearer offline')
      .expect(403);
    expect(creation.details).not.toHaveBeenCalled();
  });

  it('reads saved Google ad details only through workspace authorization and a valid UUID', async () => {
    creation.details.mockResolvedValue({
      adGroupStatus: 'PAUSED',
      adStatus: 'PAUSED',
    });
    const response = await request(app.getHttpServer())
      .get(`${base}/requests/${input.requestId}/details`)
      .set('Authorization', 'Bearer offline')
      .expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(creation.details).toHaveBeenCalledWith('1', input.requestId);
    await request(app.getHttpServer())
      .get(`${base}/requests/invalid/details`)
      .set('Authorization', 'Bearer offline')
      .expect(400);
    expect(creation.details).toHaveBeenCalledTimes(1);
  });
  it('requires authentication before membership or mutation', async () => {
    await request(app.getHttpServer()).post(base).send(input).expect(401);
    expect(members.findOne).not.toHaveBeenCalled();
    expect(creation.create).not.toHaveBeenCalled();
  });
  it('rejects non-members without disclosing or modifying accounts', async () => {
    members.findOne.mockResolvedValue(null);
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer offline')
      .send(input)
      .expect(404);
    expect(creation.create).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'ENABLED' },
    { accountId: '0' },
    { dailyBudgetMicros: '1000000000001' },
    { requestId: 'x' },
    { customerId: '1234567890' },
    { name: '' },
  ])(
    'rejects overrides or malformed body %s before service',
    async (change) => {
      await request(app.getHttpServer())
        .post(base)
        .set('Authorization', 'Bearer offline')
        .send({ ...input, ...change })
        .expect(400);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );
  it('reads an existing UUID request using only the authorized workspace', async () => {
    await request(app.getHttpServer())
      .get(`${base}/requests/${input.requestId}`)
      .set('Authorization', 'Bearer offline')
      .expect(200);
    expect(creation.get).toHaveBeenCalledWith('1', input.requestId);
    await request(app.getHttpServer())
      .get(`${base}/requests/not-a-uuid`)
      .set('Authorization', 'Bearer offline')
      .expect(400);
    expect(creation.get).toHaveBeenCalledTimes(1);
  });
  it.each(['put', 'patch', 'delete'] as const)(
    'does not expose %s campaign or budget modifications',
    async (method) => {
      await request(app.getHttpServer())
        [method](base)
        .set('Authorization', 'Bearer offline')
        .send(input)
        .expect(404);
      expect(creation.create).not.toHaveBeenCalled();
    },
  );
});
