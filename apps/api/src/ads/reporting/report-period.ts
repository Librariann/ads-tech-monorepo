import { BadRequestException } from '@nestjs/common';
import type { ReportDatesDto } from './report-dates.dto';

const DAY = 86_400_000;

type PeriodOptions = {
  timeZone?: string;
  now?: Date;
  maxDays?: number;
  allowFuture?: boolean;
};

export function reportPeriod(
  query: ReportDatesDto,
  {
    timeZone = 'Asia/Seoul',
    now = new Date(),
    maxDays = 92,
    allowFuture = true,
  }: PeriodOptions = {},
) {
  if (Boolean(query.dateFrom) !== Boolean(query.dateTo)) {
    throw new BadRequestException(
      'dateFrom and dateTo must be provided together',
    );
  }
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const dateTo = query.dateTo ?? today;
  const end = validDate(dateTo);
  const dateFrom =
    query.dateFrom ?? new Date(end - 29 * DAY).toISOString().slice(0, 10);
  const start = validDate(dateFrom);
  if (
    start > end ||
    end - start > (maxDays - 1) * DAY ||
    (!allowFuture && dateTo > today)
  ) {
    throw new BadRequestException(
      `Report period must be between 1 and ${maxDays} days`,
    );
  }
  const dates: string[] = [];
  for (let timestamp = start; timestamp <= end; timestamp += DAY) {
    dates.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return { dateFrom, dateTo, dates };
}

function validDate(value: string) {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException('Invalid report date');
  }
  return timestamp;
}
