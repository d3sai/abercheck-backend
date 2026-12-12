import { Prisma } from '../../generated/prisma/client';

// keys are the project names in finance (users.assigned_project, fop_data.project), lower-cased
const RULES: Record<string, string | null> = {
  awarder: null,
  abtime: null,
  abertime: '2000.00',
};

export function fopPaymentLimit(
  project: string | null,
  rozetka = false,
): {
  allowed: boolean;
  maxAmount: Prisma.Decimal | null;
} {
  const key = project?.trim().toLowerCase() ?? '';
  if (!Object.hasOwn(RULES, key)) return { allowed: false, maxAmount: null };
  const max = RULES[key];
  return { allowed: true, maxAmount: max && !rozetka ? new Prisma.Decimal(max) : null };
}
