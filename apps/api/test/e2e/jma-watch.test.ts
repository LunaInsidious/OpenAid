/**
 * Automatic intake of JMA 指定河川洪水予報 (D-20), against the E2E database. The feed and the message server are
 * replaced by the real messages archived from the 2026-12-06 北部九州 event (六角川 レベル3, 牛津川 レベル2).
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { pollFeed } from '../../src/services/jmaWatch.js';

const API = `http://localhost:${process.env.API_PORT}`;
const FIXTURES = new URL('../../fixtures/jma/2026-12-06-kyushu-north', import.meta.url).pathname;
const BASE = 'https://www.data.jma.go.jp/developer/xml/data/';
const sql = postgres(process.env.AID_DATABASE_URL!, { onnotice: () => {} });
afterAll(() => sql.end());

async function fakeJma() {
  const files = (await readdir(FIXTURES)).filter((f) => f.endsWith('.xml')).sort();
  const entry = (title: string, id: string) => `<entry><title>${title}</title><id>${id}</id></entry>`;
  const feed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${[
    ...files.map((f) => entry('指定河川洪水予報', BASE + f)),
    entry('気象警報・注意報（Ｈ２７）', `${BASE}unrelated.xml`),
  ].join('')}</feed>`;
  const fetched: string[] = [];
  const fetchText = async (url: string) => {
    fetched.push(url);
    if (url.endsWith('/feed.xml')) return feed;
    return readFile(join(FIXTURES, url.slice(BASE.length)), 'utf8');
  };
  return { files, fetched, fetchText };
}

async function api<T = any>(path: string, init: RequestInit & { org?: string } = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(`${API}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.org ? { 'x-demo-org': init.org } : {}) } });
  return { status: res.status, body: (await res.json()) as T };
}

describe('JMA feed intake', () => {
  it('archives new flood forecasts once, raises an alert for a linked river at level 3, and the alert opens a disaster', async () => {
    await sql`DELETE FROM flood_alerts WHERE disaster_id IS NULL`;
    const archiveRoot = await mkdtemp(join(tmpdir(), 'jma-'));
    const jma = await fakeJma();

    const first = await pollFeed(sql, { feed: 'https://www.data.jma.go.jp/developer/xml/feed/feed.xml', archiveRoot, fetchText: jma.fetchText });
    expect(first.feedEntries).toBe(jma.files.length); // other message types are not ours
    expect(first.archived.sort()).toEqual(jma.files);
    expect(jma.fetched.some((u) => u.endsWith('unrelated.xml'))).toBe(false);
    // Stored verbatim: the archive keeps JMA's bytes, so its sha256 matches the provenance.
    expect(await readFile(join(archiveRoot, 'live', jma.files[0]!), 'utf8')).toBe(await readFile(join(FIXTURES, jma.files[0]!), 'utf8'));
    expect(first.alerts).toBeGreaterThan(0);

    // A second poll fetches only the feed: nothing archived twice, no duplicate alert.
    jma.fetched.length = 0;
    const second = await pollFeed(sql, { feed: 'https://www.data.jma.go.jp/developer/xml/feed/feed.xml', archiveRoot, fetchText: jma.fetchText });
    expect(second).toMatchObject({ archived: [], alerts: 0 });
    expect(jma.fetched).toHaveLength(1);

    // 六角川 (MK-01) reached レベル3; 牛津川 (MK-02) only レベル2, below the alert level.
    const { body: alerts } = await api<any[]>('/api/flood-alerts');
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.every((a) => a.area_code === '890904000100' && a.level >= 3 && a.zone_codes.includes('MK-01'))).toBe(true);

    // The coordinator registers the disaster from the alerts; they close with it.
    const created = await api('/api/disasters', {
      method: 'POST',
      org: 'org-city',
      body: JSON.stringify({
        name: 'e2e 六角川 洪水',
        occurredAt: alerts.map((a) => a.reported_at).sort()[0],
        zones: [{ code: 'MK-01', jmaAreaCode: '890904000100', fieldReportsPer100: 30 }],
        alertIds: alerts.map((a) => a.id),
      }),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.assessed).toEqual(['MK-01']);
    expect((await api<any[]>('/api/flood-alerts')).body).toHaveLength(0);
    const [linked] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM flood_alerts WHERE disaster_id = ${created.body.id}`;
    expect(linked!.n).toBe(alerts.length);
  }, 60_000);

  it('replays a directory of archived messages as the feed', async () => {
    const archiveRoot = await mkdtemp(join(tmpdir(), 'jma-'));
    const r = await pollFeed(sql, { feed: FIXTURES, archiveRoot });
    expect(r.archived.length).toBe((await readdir(FIXTURES)).filter((f) => f.endsWith('.xml')).length);
  }, 60_000);
});
