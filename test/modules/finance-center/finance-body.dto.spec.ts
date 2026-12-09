import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  DismissPaymentsDto,
  ProblemDto,
} from '../../../src/modules/finance-center/dto/finance-body.dto';

const errorsOf = async (cls: new () => object, body: object) =>
  (await validate(plainToInstance(cls, body))).map((error) => error.property);

describe('finance-center bodies', () => {
  it('should refuse a problem without reasons or with an unknown one', async () => {
    expect(await errorsOf(ProblemDto, { codes: [] })).toEqual(['codes']);
    expect(await errorsOf(ProblemDto, { codes: ['nope'] })).toEqual(['codes']);
    expect(await errorsOf(ProblemDto, { codes: ['date', 'processing'] })).toEqual([]);
  });

  it('should refuse dismissing nothing, too much or without a reason', async () => {
    expect(await errorsOf(DismissPaymentsDto, { ids: [], reason: 'x' })).toEqual(['ids']);
    const many = Array.from({ length: 101 }, (_, index) => index + 1);
    expect(await errorsOf(DismissPaymentsDto, { ids: many, reason: 'x' })).toEqual(['ids']);
    expect(await errorsOf(DismissPaymentsDto, { ids: [1], reason: '   ' })).toEqual(['reason']);
    expect(await errorsOf(DismissPaymentsDto, { ids: [1, 2], reason: 'Свої рахунки' })).toEqual([]);
  });

  it('should explain the batch limit in Ukrainian', async () => {
    const many = Array.from({ length: 101 }, (_, index) => index + 1);
    const [error] = await validate(plainToInstance(DismissPaymentsDto, { ids: many, reason: 'x' }));

    expect(Object.values(error!.constraints ?? {})).toContain('Не більше 100 платежів за раз.');
  });
});
