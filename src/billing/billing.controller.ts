import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto';
import { PreparePaymentDto } from './dto/prepare-payment.dto';
import { MockPaymentService } from './mock-payment.service';

@Controller('workspaces/:workspaceId/billing/mock-payments')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
export class BillingController {
  constructor(private readonly mockPaymentService: MockPaymentService) {}

  @Get('summary')
  summary(@CurrentWorkspace() context: WorkspaceContext) {
    return this.mockPaymentService.getSummary(context.workspace.id);
  }

  @Post('prepare')
  @WorkspaceRoles(WorkspaceRole.OWNER)
  prepare(
    @CurrentWorkspace() context: WorkspaceContext,
    @Body() dto: PreparePaymentDto,
  ) {
    return this.mockPaymentService.prepare(context.workspace.id, dto);
  }

  @Post('confirm')
  @WorkspaceRoles(WorkspaceRole.OWNER)
  confirm(
    @CurrentWorkspace() context: WorkspaceContext,
    @Body() dto: ConfirmPaymentDto,
  ) {
    return this.mockPaymentService.confirm(context.workspace.id, dto);
  }
}
