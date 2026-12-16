import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { NaverManagementAction } from '../../naver-ads/management/management.dto';
import { AdAccount } from './advertising.entity';
import { Workspace } from './workspace.entity';

@Entity({ name: 'naver_ads_operations' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index('UQ_naver_ads_unresolved_account', ['accountId'], {
  unique: true,
  where: `"status" IN ('pending', 'unknown')`,
})
@Check(`"status" IN ('pending','succeeded','failed','unknown')`)
export class NaverAdsOperation {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: string;
  @Column({ name: 'workspace_id', type: 'bigint' }) workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace: Workspace;
  @Column({ name: 'account_id', type: 'bigint' }) accountId: string;
  @ManyToOne(() => AdAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_id' })
  account: AdAccount;
  @Column({ name: 'user_id', type: 'bigint' }) userId: string;
  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: User;
  @Column({ name: 'request_id', type: 'uuid' }) requestId: string;
  @Column({ name: 'request_hash', type: 'char', length: 64 })
  requestHash: string;
  @Column({ type: 'varchar', length: 32 }) action: NaverManagementAction;
  @Column({ type: 'varchar', length: 16 }) status:
    | 'pending'
    | 'succeeded'
    | 'failed'
    | 'unknown';
  @Column({ type: 'jsonb', nullable: true }) result: Record<
    string,
    unknown
  > | null;
  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
