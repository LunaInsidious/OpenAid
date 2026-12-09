/** Create the resident schema and load SYNTHETIC residents (idempotent). */
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { requireEnv } from './env.js';
import { hashPin } from './pin.js';

const sql = postgres(requireEnv('RESIDENT_DATABASE_URL'));
await sql.unsafe(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

// All people, addresses and numbers below are fictional.
// Zones: MK-01 riverside (severe), MK-02 lowland (moderate), MK-03 hillside (light), MK-09 outside the flood area.
const households = [
  { id: 'H-1001', zone: 'MK-01' },
  { id: 'H-1002', zone: 'MK-01' },
  { id: 'H-1003', zone: 'MK-01' },
  { id: 'H-2001', zone: 'MK-02' },
  { id: 'H-3001', zone: 'MK-03' },
  { id: 'H-9001', zone: 'MK-09' },
];
const residents = [
  { id: 'R-001', number: '1001-0001', name: '山田 花子', birth: '1952-04-01', hh: 'H-1001', addr: '南川市 川辺町 1-2-3' },
  { id: 'R-002', number: '1001-0002', name: '山田 太郎', birth: '1950-09-12', hh: 'H-1001', addr: '南川市 川辺町 1-2-3' },
  { id: 'R-003', number: '1002-0001', name: '佐藤 健', birth: '1985-02-20', hh: 'H-1002', addr: '南川市 川辺町 4-5-6' },
  { id: 'R-007', number: '1003-0001', name: '伊藤 翔', birth: '1988-05-05', hh: 'H-1003', addr: '南川市 川辺町 7-1-2' },
  { id: 'R-004', number: '2001-0001', name: '鈴木 美咲', birth: '1990-07-07', hh: 'H-2001', addr: '南川市 低地町 2-1-8' },
  { id: 'R-005', number: '3001-0001', name: '高橋 誠', birth: '1978-11-30', hh: 'H-3001', addr: '南川市 丘町 9-9-1' },
  { id: 'R-006', number: '9001-0001', name: '田中 陽子', birth: '1995-03-15', hh: 'H-9001', addr: '北山市 中央 1-1-1' },
];
for (const h of households) {
  await sql`INSERT INTO households (id, zone_code) VALUES (${h.id}, ${h.zone}) ON CONFLICT (id) DO NOTHING`;
}
for (const r of residents) {
  await sql`
    INSERT INTO residents (id, resident_number, pin_hash, full_name, birth_date, household_id, address_line)
    VALUES (${r.id}, ${r.number}, ${hashPin('1234')}, ${r.name}, ${r.birth}, ${r.hh}, ${r.addr})
    ON CONFLICT (id) DO NOTHING`;
}
console.log(`resident DB ready: ${residents.length} synthetic residents (demo PIN 1234)`);
await sql.end();
