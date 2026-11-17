import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { WorkspaceRole } from '../database/entities/enums';
import { NaverAdsManagementController } from './naver-ads-management.controller';

describe('NAVER paused management controller', () => {
  const management = {
    execute: jest.fn(),
    campaigns: jest.fn(),
    channels: jest.fn(),
    adgroups: jest.fn(),
    keywords: jest.fn(),
    getOperation: jest.fn(),
    pending: jest.fn(),
  };
  const context = { workspace: { id: '1' } } as never;
  beforeEach(() => jest.clearAllMocks());
  it('enforces JWT/workspace membership and role guards on every route', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, NaverAdsManagementController).map(
        (guard) => guard.name,
      ),
    ).toEqual(['JwtAuthGuard', 'WorkspaceMemberGuard', 'WorkspaceRoleGuard']);
    expect(
      Reflect.getMetadata(
        'workspace_roles',
        NaverAdsManagementController.prototype.execute,
      ),
    ).toEqual([WorkspaceRole.OWNER, WorkspaceRole.ADMIN]);
    expect(
      Reflect.getMetadata('workspace_roles', NaverAdsManagementController),
    ).toEqual([
      WorkspaceRole.OWNER,
      WorkspaceRole.ADMIN,
      WorkspaceRole.MARKETER,
      WorkspaceRole.VIEWER,
    ]);
  });
  it('only exposes explicit reads and journaled operations, never delivery/delete/payment routes', () => {
    expect(
      Object.getOwnPropertyNames(NaverAdsManagementController.prototype).sort(),
    ).toEqual([
      'adgroups',
      'campaigns',
      'channels',
      'constructor',
      'execute',
      'id',
      'keywords',
      'operation',
      'pending',
    ]);
  });
  it.each(['0', '9223372036854775808', '123 OR 1=1'])(
    'rejects invalid internal account %s before querying any provider',
    (accountId) => {
      const controller = new NaverAdsManagementController(management as never);
      expect(() => controller.campaigns(context, { accountId })).toThrow();
      expect(management.campaigns).not.toHaveBeenCalled();
    },
  );
  it('requires a v4 UUID for GET-only operation recovery', () => {
    const controller = new NaverAdsManagementController(management as never);
    expect(() => controller.operation(context, 'anything')).toThrow();
    expect(management.getOperation).not.toHaveBeenCalled();
  });
  it('scopes every parent-child lookup to the authenticated workspace', () => {
    const controller = new NaverAdsManagementController(management as never);
    controller.keywords(context, {
      accountId: '23',
      campaignId: 'cmp-a',
      adgroupId: 'grp-a',
    });
    expect(management.keywords).toHaveBeenCalledWith(
      '1',
      '23',
      'cmp-a',
      'grp-a',
    );
  });
});
