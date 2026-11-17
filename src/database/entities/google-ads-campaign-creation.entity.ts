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

export type CampaignCreationStatus =
  | 'creating'
  | 'created'
  | 'failed'
  | 'unknown';

@Entity({ name: 'google_ads_campaign_creations' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index('UQ_google_ads_campaign_unresolved', ['accountId'], {
  unique: true,
  where: `"status" IN ('creating','unknown')`,
})
@Check(`"status" IN ('creating','created','failed','unknown')`)
@Check(`"daily_budget_micros" > 0 AND "daily_budget_micros" <= 1000000000000`)
export class GoogleAdsCampaignCreation {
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
  @Column({ type: 'varchar', length: 16 }) status: CampaignCreationStatus;
  @Column({ length: 128 }) name: string;
  @Column({ name: 'daily_budget_micros', type: 'bigint' })
  dailyBudgetMicros: string;
  @Column({ name: 'customer_id', type: 'varchar', length: 10 })
  customerId: string;
  @Column({ type: 'char', length: 3, nullable: true }) currency: string | null;
  @Column({ name: 'campaign_id', type: 'varchar', length: 32, nullable: true })
  campaignId: string | null;
  @Column({
    name: 'budget_resource_name',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  budgetResourceName: string | null;
  @Column({ name: 'search_ad', type: 'jsonb', nullable: true })
  searchAd: SearchAdInput | null;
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
  @Column({
    name: 'current_keyword_resource_names',
    type: 'jsonb',
    nullable: true,
  })
  currentKeywordResourceNames: string[] | null;
  @Column({ name: 'management_revision', type: 'integer', default: 0 })
  managementRevision: number;
  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
