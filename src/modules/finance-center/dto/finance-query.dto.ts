import { IsIn, IsOptional, Matches } from 'class-validator';
import type { GroupKey } from '../finance-attention';
import { SearchPageQueryDto } from '../../cabinet/dto/cabinet-query.dto';

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class PaymentsSearchQueryDto extends SearchPageQueryDto {
  @IsOptional()
  @Matches(ISO_DATE, { message: 'from must be a date in YYYY-MM-DD format' })
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE, { message: 'to must be a date in YYYY-MM-DD format' })
  to?: string;
}

const GROUP_KEYS: GroupKey[] = [
  'requisites',
  'cash',
  'kit',
  'foreign',
  'waiting',
  'awaiting',
  'old',
];

export class AttentionQueryDto {
  @IsOptional()
  @IsIn(GROUP_KEYS)
  older?: GroupKey;
}
