import { describe, expect, it } from 'vitest';
import {
  getLocalISODate,
  getWindowStartISODate,
  getYesterdayLocalISODate,
  isFutureISODate,
  isValidCalendarISODate,
  shiftISODate,
} from '@/lib/dateUtils';
import {
  ENERGY_PER_KG_MIXED,
  calcEWMASlopeForChart,
  calcStreak,
  calculateEMAForChart,
} from '@/lib/chartUtils';

describe('BRT Timezone & Date Utilities', () => {
  it('computes America/Sao_Paulo local dates correctly at 01:00Z (22:00 BRT previous day)', () => {
    const utcLateNight = new Date('2026-11-22T01:00:00.000Z');
    expect(getLocalISODate(utcLateNight)).toBe('2026-11-21');
    expect(getYesterdayLocalISODate(utcLateNight)).toBe('2026-11-20');
    expect(getWindowStartISODate(14, utcLateNight)).toBe('2026-11-08');
    expect(getWindowStartISODate(7, utcLateNight)).toBe('2026-11-15');
    expect(isFutureISODate('2026-11-22', utcLateNight)).toBe(true);
    expect(isFutureISODate('2026-11-21', utcLateNight)).toBe(false);
  });

  it('validates real calendar dates and rejects impossible dates', () => {
    expect(isValidCalendarISODate('2024-02-29')).toBe(true);
    expect(isValidCalendarISODate('2026-02-29')).toBe(false);
    expect(isValidCalendarISODate('2026-02-30')).toBe(false);
    expect(isValidCalendarISODate('2026-13-01')).toBe(false);
  });
});

describe('Chart Utilities & Streak', () => {
  it('preserves 10-day streak at 22:00 BRT and ignores duplicates & future logs', () => {
    const utcLateNight = new Date('2026-11-22T01:00:00.000Z');
    const logs = Array.from({ length: 10 }, (_, i) => ({
      date: shiftISODate('2026-11-21', -i),
    }));
    logs.push({ date: '2026-11-21' }, { date: '2026-12-10' });
    expect(calcStreak(logs, utcLateNight)).toBe(10);
  });

  it('guards calculateEMAForChart against period < 1 and uses unified 7700 kcal/kg', () => {
    expect(calculateEMAForChart([80, 81], 0)).toEqual([80, 80.25]);
    expect(calculateEMAForChart([80, 81], -1)).toEqual([80, 80.25]);
    expect(ENERGY_PER_KG_MIXED).toBe(7700);
  });

  it('computes temporal EWMA slope accurately on sparse weigh-ins', () => {
    const pts = [0, 3, 6, 9, 12, 15, 18].map((d) => ({
      date: shiftISODate('2026-11-01', d),
      value: Number((85 - d * 0.1).toFixed(2)),
    }));
    const weeklySlope = calcEWMASlopeForChart(pts) * 7;
    expect(Math.abs(weeklySlope - -0.7)).toBeLessThan(0.15);
  });
});
