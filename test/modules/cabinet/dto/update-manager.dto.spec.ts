import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateManagerDto } from '../../../../src/modules/cabinet/dto/cabinet-body.dto';
import { toManagerView } from '../../../../src/modules/cabinet/cabinet.views';

const strict = { whitelist: true, forbidNonWhitelisted: true };

describe('UpdateManagerDto', () => {
  it('should take the Rozetka mark as a yes or no', async () => {
    expect(await validate(plainToInstance(UpdateManagerDto, { rozetka: true }), strict)).toEqual(
      [],
    );
    const errors = await validate(plainToInstance(UpdateManagerDto, { rozetka: 'yes' }), strict);
    expect(errors.map((error) => error.property)).toEqual(['rozetka']);
  });

  it('should show the Rozetka mark in the managers list', () => {
    const view = toManagerView({
      id: 1,
      telegramId: 5n,
      name: 'Олена',
      username: null,
      status: 'ACTIVE',
      role: 'MANAGER',
      login: null,
      passwordHash: null,
      sessionVersion: 0,
      keyboardVersion: 0,
      rozetka: true,
      createdAt: new Date('2026-12-09T10:00:00Z'),
    });
    expect(view).toMatchObject({ rozetka: true });
  });
});
