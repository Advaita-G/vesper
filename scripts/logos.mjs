// Saves one small logo per company next to the website, so the page never asks another site for a picture.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const companies = JSON.parse(readFileSync(new URL('src/jobs/companies.json', root), 'utf8'));
const SITES = {
  modal: 'modal.com', exa: 'exa.ai', steel: 'steel.dev', ramp: 'ramp.com', notion: 'notion.com', semgrep: 'semgrep.dev', socket: 'socket.dev', sierra: 'sierra.ai',
  perplexity: 'perplexity.ai', pika: 'pika.art', hex: 'hex.tech', clickhouse: 'clickhouse.com', brex: 'brex.com', labelbox: 'labelbox.com', 'scale-ai': 'scale.com',
  openai: 'openai.com', linear: 'linear.app', supabase: 'supabase.com', replit: 'replit.com', cursor: 'cursor.com', langchain: 'langchain.com', llamaindex: 'llamaindex.ai',
  pinecone: 'pinecone.io', cohere: 'cohere.com', elevenlabs: 'elevenlabs.io', browserbase: 'browserbase.com', railway: 'railway.com', render: 'render.com', posthog: 'posthog.com',
  resend: 'resend.com', zed: 'zed.dev', mintlify: 'mintlify.com', airbyte: 'airbyte.com', baseten: 'baseten.co', lambda: 'lambda.ai', harvey: 'harvey.ai', decagon: 'decagon.ai',
  writer: 'writer.com', sentry: 'sentry.io', vanta: 'vanta.com', watershed: 'watershed.com', '1password': '1password.com', docker: 'docker.com', confluent: 'confluent.io',
  workos: 'workos.com', clerk: 'clerk.com', astronomer: 'astronomer.io', n8n: 'n8n.io', lovable: 'lovable.dev', cognition: 'cognition.ai', suno: 'suno.com', anthropic: 'anthropic.com',
  databricks: 'databricks.com', stripe: 'stripe.com', figma: 'figma.com', discord: 'discord.com', cloudflare: 'cloudflare.com', datadog: 'datadoghq.com', mongodb: 'mongodb.com',
  gitlab: 'gitlab.com', vercel: 'vercel.com', airtable: 'airtable.com', fivetran: 'fivetran.com', 'dbt-labs': 'getdbt.com', 'cockroach-labs': 'cockroachlabs.com',
  'grafana-labs': 'grafana.com', planetscale: 'planetscale.com', temporal: 'temporal.io', duolingo: 'duolingo.com', verkada: 'verkada.com', samsara: 'samsara.com',
  'together-ai': 'together.ai', 'fireworks-ai': 'fireworks.ai', palantir: 'palantir.com', 'mistral-ai': 'mistral.ai', metabase: 'metabase.com',
};
const nameOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function firstPng(urls) {
  for (const url of urls) {
    const reply = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const bytes = reply?.ok ? Buffer.from(await reply.arrayBuffer()) : null;
    if (bytes?.subarray(1, 4).toString() === 'PNG' && bytes.readUInt32BE(16) >= 48) return bytes;
  }
  return null;
}

mkdirSync(new URL('prototypes/logos/', root), { recursive: true });
const missing = [];
await Promise.all(companies.map(async ({ name }) => {
  const id = nameOf(name);
  const bytes = await firstPng([
    `https://www.google.com/s2/favicons?domain=${SITES[id]}&sz=128`,
    `https://${SITES[id]}/apple-touch-icon.png`, `https://www.${SITES[id]}/apple-touch-icon.png`, `https://${SITES[id]}/favicon-96x96.png`,
    `https://${SITES[id]}/apple-icon.png`, `https://${SITES[id]}/assets/apple-touch-icon.png`,
  ]);
  if (!bytes) { missing.push(name); return; }
  writeFileSync(new URL(`prototypes/logos/${id}.png`, root), bytes);
}));
console.log(`${companies.length - missing.length} logos saved. Too small or missing: ${missing.join(', ') || 'none'}`);
