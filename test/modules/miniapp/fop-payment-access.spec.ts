import { fopPaymentLimit } from '../../../src/modules/miniapp/fop-payment-access';

describe('fopPaymentLimit', () => {
  it.each(['Авардер', 'Абтайм', 'Абертайм Розетка', '  абертайм розетка '])(
    'lets %s send any sum without a request',
    (project) => {
      expect(fopPaymentLimit(project)).toEqual({ allowed: true, maxAmount: null });
    },
  );

  it('caps Абертайм at 2 000,00 грн', () => {
    expect(fopPaymentLimit('Абертайм').maxAmount?.toFixed(2)).toBe('2000.00');
  });

  it.each([null, '', 'Інший проєкт', 'toString', 'constructor'])(
    'keeps the request for %p',
    (project) => {
      expect(fopPaymentLimit(project)).toEqual({ allowed: false, maxAmount: null });
    },
  );
});
