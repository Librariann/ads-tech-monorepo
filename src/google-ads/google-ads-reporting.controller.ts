import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import { GoogleAdsReportQueryDto } from './dto/google-ads-report-query.dto';
import { GoogleAdsReportingService } from './google-ads-reporting.service';

@Controller('workspaces/:workspaceId/integrations/google-ads/report')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
  WorkspaceRole.VIEWER,
)
export class GoogleAdsReportingController {
  constructor(private readonly reporting: GoogleAdsReportingService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  report(
    @CurrentWorkspace() context: WorkspaceContext,
    @Query() query: GoogleAdsReportQueryDto,
  ) {
    return this.reporting.getReport(
      context.workspace.id,
      query,
      context.workspace.timezone,
    );
  }
}
