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
import { Workspace } from './workspace.entity';
import { GoogleAdsCampaignCreation } from './google-ads-campaign-creation.entity';
import { GoogleAdsManagedAd } from './google-ads-managed-ad.entity';
import type { SearchAdInput } from '../../google-ads/google-ads-search-ad-input';

export type AdUpdateStatus = 'applying' | 'applied' | 'failed' | 'unknown';

@Entity({ name: 'google_ads_campaign_updates' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index('UQ_google_ads_update_unresolved', ['creationId'], {
  unique: true,
  where: `"status" IN ('applying','unknown')`,
})
@Index('UQ_google_ads_update_managed_ad_unresolved', ['managedAdId'], {
  unique: true,
  where: `"status" IN ('applying','unknown')`,
})
@Index('UQ_google_ads_update_group_unresolved', ['groupKey'], {
  unique: true,
  where: `"status" IN ('applying','unknown')`,
})
@Check(
  'CK_google_ads_update_binding',
  `("creation_id" IS NOT NULL) <> ("managed_ad_id" IS NOT NULL)`,
)
@Check(`"status" IN ('applying','applied','failed','unknown')`)
export class GoogleAdsCampaignUpdate {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: string;
  @Column({ name: 'workspace_id', type: 'bigint' }) workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace: Workspace;
  @Column({ name: 'creation_id', type: 'bigint', nullable: true })
  creationId: string | null;
  @ManyToOne(() => GoogleAdsCampaignCreation, {
    onDelete: 'RESTRICT',
    nullable: true,
  })
  @JoinColumn({ name: 'creation_id' })
  creation: GoogleAdsCampaignCreation;
  @Column({ name: 'managed_ad_id', type: 'bigint', nullable: true })
  managedAdId: string | null;
  @ManyToOne(() => GoogleAdsManagedAd, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'managed_ad_id' })
  managedAd: GoogleAdsManagedAd;
  @Column({ name: 'group_key', type: 'varchar', length: 96, nullable: true })
  groupKey: string | null;
  @Column({ name: 'creation_request_id', type: 'uuid' })
  creationRequestId: string;
  @Column({ name: 'user_id', type: 'bigint' }) userId: string;
  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: User;
  @Column({ name: 'request_id', type: 'uuid' }) requestId: string;
  @Column({ name: 'request_hash', type: 'char', length: 64, select: false })
  requestHash: string;
  @Column({ name: 'base_version', type: 'char', length: 64 })
  baseVersion: string;
  @Column({ name: 'search_ad', type: 'jsonb' }) searchAd: SearchAdInput;
  @Column({ name: 'keyword_removal_consent', type: 'boolean' })
  keywordRemovalConsent: boolean;
  @Column({ type: 'varchar', length: 16 }) status: AdUpdateStatus;
  @Column({ name: 'error_code', type: 'varchar', length: 100, nullable: true })
  errorCode: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
