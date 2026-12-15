import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AdAccount } from './advertising.entity';
import { Workspace } from './workspace.entity';

@Entity({ name: 'google_ads_managed_ads' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index(['workspaceId', 'accountId', 'adResourceName'], { unique: true })
export class GoogleAdsManagedAd {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: string;
  @Column({ name: 'workspace_id', type: 'bigint' }) workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace: Workspace;
  @Column({ name: 'account_id', type: 'bigint' }) accountId: string;
  @ManyToOne(() => AdAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_id' })
  account: AdAccount;
  @Column({ name: 'request_id', type: 'uuid' }) requestId: string;
  @Column({ name: 'customer_id', type: 'varchar', length: 10 })
  customerId: string;
  @Column({ name: 'campaign_id', type: 'varchar', length: 32 })
  campaignId: string;
  @Column({ length: 128 }) name: string;
  @Column({ name: 'ad_group_id', type: 'varchar', length: 32 })
  adGroupId: string;
  @Column({ name: 'ad_resource_name', type: 'varchar', length: 128 })
  adResourceName: string;
  @Column({ type: 'char', length: 3, nullable: true }) currency: string | null;
  @Column({ name: 'management_revision', type: 'integer', default: 0 })
  managementRevision: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
