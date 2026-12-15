import {
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../auth/types/authenticated-user.type';
import { WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import {
  NaverAdsReportQueryDto,
  RegisterNaverAdsAccountDto,
} from './naver-ads.dto';
import { NaverAdsService } from './naver-ads.service';

@Controller('workspaces/:workspaceId/integrations/naver')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
  WorkspaceRole.VIEWER,
)
export class NaverAdsController {
  constructor(private readonly naver: NaverAdsService) {}

  @Get('configuration')
  @Header('Cache-Control', 'private, no-store')
  configuration() {
    return this.naver.configuration();
  }

  @Get('accounts')
  @Header('Cache-Control', 'private, no-store')
  accounts(@CurrentWorkspace() context: WorkspaceContext) {
    return this.naver.listAccounts(context.workspace.id);
  }

  @Post('accounts')
  @WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
  @Header('Cache-Control', 'private, no-store')
  register(
    @CurrentWorkspace() context: WorkspaceContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: RegisterNaverAdsAccountDto,
  ) {
    return this.naver.register(context.workspace.id, user.id, input);
  }

  @Get('report')
  @Header('Cache-Control', 'private, no-store')
  report(
    @CurrentWorkspace() context: WorkspaceContext,
    @Query() query: NaverAdsReportQueryDto,
  ) {
    if (
      !/^[1-9]\d{0,18}$/.test(query.accountId) ||
      BigInt(query.accountId) > BigInt('9223372036854775807')
    )
      throw new NotFoundException('Naver account not found');
    return this.naver.report(context.workspace.id, query);
  }
}
