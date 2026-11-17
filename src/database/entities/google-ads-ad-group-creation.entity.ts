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
import { AdAccount } from './advertising.entity';
import { Workspace } from './workspace.entity';
import type { SearchAdInput } from '../../google-ads/google-ads-search-ad-input';

@Entity({ name: 'google_ads_ad_group_creations' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index('UQ_google_ads_ad_group_unresolved', ['accountId', 'campaignId'], {
  unique: true,
  where: `"status" IN ('creating','unknown')`,
})
@Check(`"status" IN ('creating','created','failed','unknown')`)
export class GoogleAdsAdGroupCreation {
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
  @Column({ name: 'request_hash', type: 'char', length: 64, select: false })
  requestHash: string;
  @Column({ name: 'base_version', type: 'char', length: 64 })
  baseVersion: string;
  @Column({ name: 'customer_id', type: 'varchar', length: 10 })
  customerId: string;
  @Column({ name: 'campaign_id', type: 'varchar', length: 32 })
  campaignId: string;
  @Column({ name: 'campaign_name', type: 'text' }) campaignName: string;
  @Column({ type: 'char', length: 3 }) currency: string;
  @Column({ name: 'search_ad', type: 'jsonb' }) searchAd: SearchAdInput;
  @Column({ type: 'varchar', length: 16 }) status:
    | 'creating'
    | 'created'
    | 'failed'
    | 'unknown';
  @Column({ name: 'ad_group_id', type: 'varchar', length: 32, nullable: true })
  adGroupId: string | null;
  @Column({
    name: 'ad_resource_name',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  adResourceName: string | null;
  @Column({
    name: 'keyword_resource_names',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  keywordResourceNames: string[];
  @Column({ name: 'management_id', type: 'uuid', nullable: true })
  managementId: string | null;
  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
