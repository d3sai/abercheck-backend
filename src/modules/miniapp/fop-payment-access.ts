import { Prisma } from '../../generated/prisma/client';

const RULES: Record<string, string | null> = {
  авардер: null,
  абтайм: null,
  'абертайм розетка': null,
  абертайм: '2000.00',
};

export function fopPaymentLimit(project: string | null): {
  allowed: boolean;
  maxAmount: Prisma.Decimal | null;
} {
  const key = project?.trim().toLowerCase() ?? '';
  if (!Object.hasOwn(RULES, key)) return { allowed: false, maxAmount: null };
  const max = RULES[key];
  return { allowed: true, maxAmount: max ? new Prisma.Decimal(max) : null };
}
