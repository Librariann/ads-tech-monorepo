import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { NaverAdsManagementController } from './naver-ads-management.controller';
import { NaverAdsManagementService } from './naver-ads-management.service';

describe('NAVER pending HTTP contract', () => {
  let app: INestApplication;
  const pending = jest.fn();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [NaverAdsManagementController],
      providers: [
        { provide: NaverAdsManagementService, useValue: { pending } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context) {
          context.switchToHttp().getRequest().workspaceContext = {
            workspace: { id: '1' },
          };
          return true;
        },
      })
      .overrideGuard(WorkspaceMemberGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WorkspaceRoleGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  it('sends JSON null, not an empty body, when no unresolved operation exists', async () => {
    pending.mockResolvedValueOnce(null);
    const response = await request(app.getHttpServer())
      .get('/workspaces/1/integrations/naver/management/pending?accountId=23')
      .expect(200)
      .expect('Content-Type', /application\/json/)
      .expect('Cache-Control', 'private, no-store');
    expect(response.text).toBe('null');
    expect(JSON.parse(response.text)).toBeNull();
    expect(pending).toHaveBeenCalledWith('1', '23');
  });
  it('keeps the same JSON object contract for an unresolved operation', async () => {
    const operation = {
      requestId: '00000000-0000-4000-8000-000000000001',
      accountId: '23',
      status: 'unknown',
    };
    pending.mockResolvedValueOnce(operation);
    const response = await request(app.getHttpServer())
      .get('/workspaces/1/integrations/naver/management/pending?accountId=23')
      .expect(200);
    expect(response.body).toEqual(operation);
  });
});
