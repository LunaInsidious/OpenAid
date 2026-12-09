import { assessZone, type Observation, type SourceKind } from '../domain/oracle.js';
import type { Sql, Tx } from '../db/client.js';
import { audit } from './audit.js';

export async function runAssessment(sql: Sql | Tx, disasterId: string, zoneCode: string, actor: string) {
  const rows = await sql<{ id: string; source: SourceKind; payload: Record<string, number> }[]>`
    SELECT id, source, payload FROM zone_observations WHERE disaster_id = ${disasterId} AND zone_code = ${zoneCode}`;
  const observations: Observation[] = rows.map((r) => ({ id: Number(r.id), source: r.source, payload: r.payload }));
  const a = assessZone(observations);
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO damage_assessments (disaster_id, zone_code, score, severity, confidence, model_version, inputs, explanation)
    VALUES (${disasterId}, ${zoneCode}, ${a.score}, ${a.severity}, ${a.confidence}, ${a.modelVersion},
            ${sql.json(a.inputs as never)}, ${sql.json(a.explanation as never)})
    RETURNING id`;
  await audit(sql, actor, 'damage_assessment.created', `${disasterId}/${zoneCode}`, { assessmentId: row!.id, score: a.score });
  return { id: Number(row!.id), ...a };
}

/** Latest assessment of a zone in a disaster. */
export async function latestAssessment(sql: Sql, disasterId: string, zoneCode: string) {
  const [row] = await sql<{ id: string; score: string }[]>`
    SELECT id, score FROM damage_assessments WHERE disaster_id = ${disasterId} AND zone_code = ${zoneCode}
    ORDER BY id DESC LIMIT 1`;
  return row ? { assessmentId: Number(row.id), score: Number(row.score) } : null;
}

/** A zone counts as repeat-hit if an EARLIER disaster's latest assessment there was at least moderate. */
export async function isRepeatHit(sql: Sql, disasterId: string, zoneCode: string): Promise<boolean> {
  const [row] = await sql<{ hit: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM disasters cur
      JOIN disasters prev ON prev.occurred_at < cur.occurred_at
      JOIN LATERAL (
        SELECT score FROM damage_assessments a
        WHERE a.disaster_id = prev.id AND a.zone_code = ${zoneCode} ORDER BY a.id DESC LIMIT 1
      ) last ON true
      WHERE cur.id = ${disasterId} AND last.score >= 0.3
    ) AS hit`;
  return row!.hit;
}
