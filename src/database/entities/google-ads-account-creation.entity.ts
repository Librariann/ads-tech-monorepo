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
import { User } from '../../users/entities/user.entity';
import { Workspace } from './workspace.entity';

export type CreationStatus =
  | 'creating'
  | 'created'
  | 'unknown'
  | 'failed'
  | 'connected';
export type InvitationStatus = 'pending' | 'sent' | 'failed' | 'unknown';
export const RESERVED_CREATION_STATUSES: CreationStatus[] = [
  'creating',
  'created',
  'unknown',
];

@Entity({ name: 'google_ads_account_creations' })
@Index(['workspaceId', 'requestId'], { unique: true })
@Index('UQ_google_ads_creation_unresolved', ['workspaceId'], {
  unique: true,
  where: `"status" IN ('creating', 'created', 'unknown')`,
})
export class GoogleAdsAccountCreation {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'workspace_id', type: 'bigint' })
  workspaceId: string;

  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace: Workspace;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'request_id', type: 'uuid' })
  requestId: string;

  @Column({ name: 'request_hash', type: 'char', length: 64, select: false })
  requestHash: string;

  @Column({ type: 'varchar', length: 16 })
  status: CreationStatus;

  @Column({ length: 160 })
  name: string;

  @Column({ name: 'currency_code', type: 'char', length: 3 })
  currencyCode: string;

  @Column({ name: 'time_zone', length: 64 })
  timeZone: string;

  @Column({ name: 'invitation_email', length: 320 })
  invitationEmail: string;

  @Column({ name: 'customer_id', type: 'varchar', length: 10, nullable: true })
  customerId: string | null;

  @Column({ name: 'invitation_status', type: 'varchar', length: 16 })
  invitationStatus: InvitationStatus;

  @Column({ name: 'error_code', type: 'varchar', nullable: true })
  errorCode: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
