import { describe, expect, it } from 'vitest';
import { conditionFromFulfillment, createPreimageCondition } from '../src/conditions.js';

describe('PREIMAGE-SHA-256 crypto-conditions', () => {
  it('matches the known vector for a 32-byte zero preimage', () => {
    const c = createPreimageCondition(Buffer.alloc(32));
    expect(c.fulfillment).toBe('A0228020' + '00'.repeat(32));
    expect(c.condition).toBe('A0258020' + '66687AADF862BD776C8FC18B8E9F8E20089714856EE233B3902A591D0D5F2925' + '810120');
  });

  it('derives the condition back from a fulfillment', () => {
    const c = createPreimageCondition();
    expect(conditionFromFulfillment(c.fulfillment)).toBe(c.condition);
  });

  it('rejects malformed fulfillments', () => {
    expect(() => conditionFromFulfillment('A022')).toThrow();
  });
});
