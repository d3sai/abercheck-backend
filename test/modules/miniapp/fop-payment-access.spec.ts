import { fopPaymentLimit } from '../../../src/modules/miniapp/fop-payment-access';

describe('fopPaymentLimit', () => {
  it.each(['Awarder', 'Abtime', '  awarder '])(
    'lets %s send any sum without a request',
    (project) => {
      expect(fopPaymentLimit(project)).toEqual({ allowed: true, maxAmount: null });
    },
  );

  it('caps Abertime at 2 000,00 грн', () => {
    expect(fopPaymentLimit('Abertime').maxAmount?.toFixed(2)).toBe('2000.00');
  });

  it.each([null, '', 'Інший проєкт', 'Авардер', 'toString', 'constructor'])(
    'keeps the request for %p',
    (project) => {
      expect(fopPaymentLimit(project)).toEqual({ allowed: false, maxAmount: null });
    },
  );

  it('lifts the Abertime cap for a Rozetka manager', () => {
    expect(fopPaymentLimit('Abertime', true)).toEqual({ allowed: true, maxAmount: null });
  });

  it('keeps the request for a Rozetka manager finance does not know', () => {
    expect(fopPaymentLimit(null, true)).toEqual({ allowed: false, maxAmount: null });
  });
});
