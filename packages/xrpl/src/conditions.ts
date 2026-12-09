import { createHash, randomBytes } from 'node:crypto';

// PREIMAGE-SHA-256 crypto-condition (draft-thomas-crypto-conditions-03), DER encoded as XRPL expects.
// Fulfillment: A0 <len> 80 <len> preimage
// Condition:   A0 25 80 20 sha256(preimage) 81 01 <cost = preimage length>
const PREIMAGE_LENGTH = 32;

export interface PreimageCondition {
  condition: string; // uppercase hex, goes into EscrowCreate.Condition
  fulfillment: string; // uppercase hex, secret until EscrowFinish
}

export function createPreimageCondition(preimage: Buffer = randomBytes(PREIMAGE_LENGTH)): PreimageCondition {
  if (preimage.length !== PREIMAGE_LENGTH) {
    throw new Error(`preimage must be ${PREIMAGE_LENGTH} bytes`);
  }
  const fingerprint = createHash('sha256').update(preimage).digest();
  const fulfillment = Buffer.concat([Buffer.from([0xa0, 0x22, 0x80, 0x20]), preimage]);
  const condition = Buffer.concat([
    Buffer.from([0xa0, 0x25, 0x80, 0x20]),
    fingerprint,
    Buffer.from([0x81, 0x01, PREIMAGE_LENGTH]),
  ]);
  return { condition: condition.toString('hex').toUpperCase(), fulfillment: fulfillment.toString('hex').toUpperCase() };
}

export function conditionFromFulfillment(fulfillmentHex: string): string {
  const buf = Buffer.from(fulfillmentHex, 'hex');
  if (buf.length !== 4 + PREIMAGE_LENGTH || buf[0] !== 0xa0 || buf[1] !== 0x22 || buf[2] !== 0x80 || buf[3] !== 0x20) {
    throw new Error('not a 32-byte PREIMAGE-SHA-256 fulfillment');
  }
  return createPreimageCondition(buf.subarray(4)).condition;
}
