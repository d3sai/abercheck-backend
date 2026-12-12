import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  MaxLength,
} from 'class-validator';
import { Trim } from '../../../common/trim.decorator';
import { PROBLEMS, type ProblemCode } from '../../telegram/verification/verification.messages';

export class ProblemDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(Object.keys(PROBLEMS), { each: true })
  codes!: ProblemCode[];
}

export class DismissPaymentsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100, { message: 'Не більше 100 платежів за раз.' })
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  ids!: number[];

  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason!: string;
}
