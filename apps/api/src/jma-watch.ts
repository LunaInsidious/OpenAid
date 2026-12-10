/**
 * Polls the JMA feed for 指定河川洪水予報 (D-20). JMA_FEED is the feed URL (default: the high-frequency PULL feed)
 * or a directory of archived messages to replay. JMA_POLL_SECONDS sets the interval (default 60). JMA_ARCHIVE_DIR
 * overrides where messages are archived and looked up (default: fixtures/jma), e.g. an empty directory to replay.
 */
import { sql } from './db/client.js';
import { pollFeed } from './services/jmaWatch.js';

const feed = process.env.JMA_FEED || 'https://www.data.jma.go.jp/developer/xml/feed/extra.xml';
const intervalMs = Number(process.env.JMA_POLL_SECONDS || 60) * 1000;
console.log(`jma-watch: polling ${feed} every ${intervalMs / 1000}s`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (stopping = true));
while (!stopping) {
  try {
    const r = await pollFeed(sql, { feed, ...(process.env.JMA_ARCHIVE_DIR ? { archiveRoot: process.env.JMA_ARCHIVE_DIR } : {}) });
    if (r.archived.length) console.log(`jma-watch: ${r.archived.length} new messages, ${r.alerts} alerts, reassessed [${r.reassessed.join(', ')}]`);
  } catch (err) {
    console.error('jma-watch: poll failed:', (err as Error).message);
  }
  await new Promise((r) => setTimeout(r, intervalMs));
}
await sql.end();
