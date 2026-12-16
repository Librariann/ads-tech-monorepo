import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { WorkspaceRole } from '../../database/entities/enums';
import { NaverAdsController } from '../naver-ads.controller';
import {
  NaverAdsReportQueryDto,
  RegisterNaverAdsAccountDto,
} from '../naver-ads.dto';

describe('NaverAdsController', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const input = {
    customerId: '123',
    name: 'Our account',
    apiKey: 'fixture-key',
    secretKey: 'fixture-secret',
  };
  it('requires JWT, workspace membership, and role guards on every endpoint', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, NaverAdsController).map(
        (guard) => guard.name,
      ),
    ).toEqual(['JwtAuthGuard', 'WorkspaceMemberGuard', 'WorkspaceRoleGuard']);
  });
  it('does not expose any NAVER write endpoint beyond our local credential registration', () => {
    expect(
      Object.getOwnPropertyNames(NaverAdsController.prototype).sort(),
    ).toEqual([
      'accounts',
      'configuration',
      'constructor',
      'register',
      'report',
    ]);
  });
  it('restricts credential registration to owners and admins while allowing members to read', () => {
    expect(
      Reflect.getMetadata(
        'workspace_roles',
        NaverAdsController.prototype.register,
      ),
    ).toEqual([WorkspaceRole.OWNER, WorkspaceRole.ADMIN]);
    expect(Reflect.getMetadata('workspace_roles', NaverAdsController)).toEqual([
      WorkspaceRole.OWNER,
      WorkspaceRole.ADMIN,
      WorkspaceRole.MARKETER,
      WorkspaceRole.VIEWER,
    ]);
  });
  it('accepts valid credentials while rejecting extra fields without echoing secrets', async () => {
    expect(
      await pipe.transform(input, {
        type: 'body',
        metatype: RegisterNaverAdsAccountDto,
      }),
    ).toMatchObject(input);
    try {
      await pipe.transform(
        { ...input, writeAds: true },
        { type: 'body', metatype: RegisterNaverAdsAccountDto },
      );
      throw new Error('Expected validation error');
    } catch (error) {
      expect(error.status).toBe(400);
      expect(JSON.stringify(error.response)).not.toContain(input.secretKey);
    }
  });
  it.each([
    { customerId: '123-456' },
    { customerId: '0' },
    { name: '  ' },
    { apiKey: 'a\r\nb' },
    { secretKey: '' },
    { secretKey: 'x'.repeat(513) },
  ])('rejects malformed credential input: %p', async (changes) => {
    await expect(
      pipe.transform(
        { ...input, ...changes },
        { type: 'body', metatype: RegisterNaverAdsAccountDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it.each(['0', '-1', '9223372036854775808', '1 OR 1=1'])(
    'rejects invalid internal account ID %s',
    (accountId) => {
      const controller = new NaverAdsController({ report: jest.fn() } as never);
      expect(() =>
        controller.report({ workspace: { id: '1' } } as never, { accountId }),
      ).toThrow('Naver account not found');
    },
  );
  it('accepts only the report query DTO fields', async () => {
    await expect(
      pipe.transform(
        { accountId: '1', customerId: '123' },
        { type: 'query', metatype: NaverAdsReportQueryDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
