import {
  describe,
  expect,
  it
} from 'vitest';

import {
  createStallHeapSample,
  isValidStallThreshold
} from './stall-capture.ts';

describe('createStallHeapSample', () => {
  it('should use the memory trail\'s field names and round the percentage', () => {
    // eslint-disable-next-line camelcase -- V8's own field names.
    expect(createStallHeapSample({ heap_size_limit: 3000, total_heap_size: 2000, used_heap_size: 1000 }, 0)).toEqual({
      heapLimitBytes: 3000,
      time: '1970-01-01T00:00:00.000Z',
      totalHeapBytes: 2000,
      usedHeapBytes: 1000,
      usedPercent: 33.3
    });
  });
});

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
