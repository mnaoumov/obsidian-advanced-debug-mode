import {
  describe,
  expect,
  it
} from 'vitest';

import { isValidStallThreshold } from './stall-capture.ts';

describe('isValidStallThreshold', () => {
  it('should accept whole numbers of seconds from 5', () => {
    expect(isValidStallThreshold(5)).toBe(true);
    expect(isValidStallThreshold(30)).toBe(true);
  });

  it('should refuse shorter, fractional and non-numeric values', () => {
    expect(isValidStallThreshold(4)).toBe(false);
    expect(isValidStallThreshold(7.5)).toBe(false);
    expect(isValidStallThreshold('30')).toBe(false);
    expect(isValidStallThreshold(NaN)).toBe(false);
  });
});
