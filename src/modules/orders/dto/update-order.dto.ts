import { IsNotEmpty, IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';
import { MONEY_PATTERN } from '../../../common/money';
import { Trim } from '../../../common/trim.decorator';

export class UpdateOrderDto {
  @Trim()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  clientName?: string;

  @Trim()
  @IsOptional()
  @Matches(MONEY_PATTERN, { message: 'amountDue must be a positive amount with up to 2 decimals' })
  amountDue?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;

  @Trim()
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(500)
  sheetUrl?: string;

  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  period?: string;
}
