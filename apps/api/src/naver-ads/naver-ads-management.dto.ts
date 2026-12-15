import { BadRequestException } from '@nestjs/common';
import { IsIn, IsObject, IsString, IsUUID, Matches } from 'class-validator';

export const NAVER_MANAGEMENT_ACTIONS = [
  'create_campaign',
  'budget_campaign',
  'create_adgroup',
  'bid_adgroup',
  'create_keyword',
  'bid_keyword',
] as const;
export type NaverManagementAction = (typeof NAVER_MANAGEMENT_ACTIONS)[number];

export class NaverManagementOperationDto {
  @IsUUID('4') requestId: string;
  @IsString() @Matches(/^[1-9]\d{0,18}$/) accountId: string;
  @IsIn(NAVER_MANAGEMENT_ACTIONS) action: NaverManagementAction;
  @IsObject() payload: Record<string, unknown>;
}

export class NaverManagementQueryDto {
  @IsString() @Matches(/^[1-9]\d{0,18}$/) accountId: string;
}
export class NaverAdgroupsQueryDto extends NaverManagementQueryDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,100}$/) campaignId: string;
}
export class NaverKeywordsQueryDto extends NaverAdgroupsQueryDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,100}$/) adgroupId: string;
}

const fields: Record<NaverManagementAction, string[]> = {
  create_campaign: ['name', 'dailyBudget'],
  budget_campaign: ['campaignId', 'dailyBudget'],
  create_adgroup: [
    'campaignId',
    'name',
    'bidAmt',
    'pcChannelId',
    'mobileChannelId',
  ],
  bid_adgroup: ['campaignId', 'adgroupId', 'bidAmt'],
  create_keyword: ['campaignId', 'adgroupId', 'keyword', 'bidAmt'],
  bid_keyword: ['campaignId', 'adgroupId', 'keywordId', 'bidAmt'],
};

export function naverManagementInput(input: NaverManagementOperationDto) {
  const invalid = () => {
    throw new BadRequestException({
      code: 'NAVER_ADS_INVALID_INPUT',
      message: 'Invalid Naver management input',
    });
  };
  if (
    !input ||
    typeof input.requestId !== 'string' ||
    !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(
      input.requestId,
    ) ||
    typeof input.accountId !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(input.accountId) ||
    BigInt(input.accountId) > BigInt('9223372036854775807') ||
    !NAVER_MANAGEMENT_ACTIONS.includes(input.action)
  )
    invalid();
  const payload = input.payload;
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    Object.keys(payload).length !== fields[input.action].length ||
    Object.keys(payload).some((key) => !fields[input.action].includes(key))
  )
    invalid();
  const normalized: Record<string, string> = {};
  for (const field of fields[input.action]) {
    const value = payload[field];
    if (typeof value !== 'string') invalid();
    const text = value as string;
    if (field === 'name' || field === 'keyword') {
      const trimmed = text.trim();
      if (
        !trimmed ||
        /[\x00-\x1f\x7f]/.test(text) ||
        trimmed.length > (field === 'keyword' ? 25 : 50)
      )
        invalid();
      normalized[field] = trimmed;
    } else if (field === 'dailyBudget' || field === 'bidAmt') {
      if (!/^[1-9]\d{0,9}$/.test(text)) invalid();
      const amount = BigInt(text);
      if (
        amount < BigInt(70) ||
        amount > BigInt(field === 'dailyBudget' ? 1_000_000_000 : 100_000) ||
        amount % BigInt(10) !== BigInt(0)
      )
        invalid();
      normalized[field] = amount.toString();
    } else {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(text)) invalid();
      normalized[field] = text;
    }
  }
  return {
    requestId: input.requestId.toLowerCase(),
    accountId: input.accountId,
    action: input.action,
    payload: normalized,
  };
}
