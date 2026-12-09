// Marks orders created from «Чужий ФОП» requests with channel FOREIGN_FOP. The request kind lives
// only in finance, so the migration could not tell them apart from «Наш ФОП».
// Usage (on the server, from the backend folder, after `npm run db:migrate:deploy`):
//   node scripts/backfill-foreign-fop-channel.cjs --env .env            dry run, prints what would change
//   node scripts/backfill-foreign-fop-channel.cjs --env .env --apply
// Options: --since YYYY-MM-DD (cards created from that Kyiv day, default: every card)
const path = require('path');

function backfillForeignFop({ listCards, kindOf, markForeignFop }) {
  return async (since) => {
    const failed = [];
    let updated = 0;
    for (const card of await listCards(since)) {
      if (card.orderIds.length === 0) continue;
      let kind;
      try {
        kind = await kindOf(card.requestId);
      } catch {
        failed.push(card.requestId);
        continue;
      }
      if (kind === 'foreign_fop') updated += await markForeignFop(card.orderIds);
    }
    return { updated, failed };
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i === -1 ? undefined : args[i + 1];
  };
  require('dotenv').config({ path: path.resolve(opt('env') ?? '.env'), quiet: true });
  const { Client } = require('pg');
  const apply = args.includes('--apply');
  const since = opt('since') ? new Date(`${opt('since')}T00:00:00+02:00`) : new Date(0);
  const base = process.env.FINANCE_API_URL.replace(/\/+$/, '');
  const token = process.env.FINANCE_API_TOKEN;

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const run = backfillForeignFop({
      listCards: async (from) =>
        (
          await db.query(
            'SELECT request_id, order_ids FROM finance_request_cards WHERE created_at >= $1',
            [from],
          )
        ).rows.map((row) => ({ requestId: row.request_id, orderIds: row.order_ids })),
      kindOf: async (id) => {
        const res = await fetch(`${base}/internal/requests/${encodeURIComponent(id)}`, {
          headers: { 'x-api-token': token },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`http-${res.status}`);
        return (await res.json()).request.kind;
      },
      markForeignFop: async (ids) => {
        if (!apply) {
          console.log(`would mark orders ${ids.join(', ')}`);
          return ids.length;
        }
        const result = await db.query(
          `UPDATE orders SET channel = 'FOREIGN_FOP' WHERE id = ANY($1::int[]) AND channel = 'OUR_ACCOUNT'`,
          [ids],
        );
        return result.rowCount;
      },
    });
    const { updated, failed } = await run(since);
    console.log(`${apply ? 'updated' : 'would update'} ${updated} orders`);
    if (failed.length > 0) console.log(`finance did not answer for: ${failed.join(', ')}`);
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { backfillForeignFop };
