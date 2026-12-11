import { describe, expect, it } from 'vitest';
import { build, refundWhatIf, withWhatIf } from '../src/mission/model';
import { SAMPLE_TODAY, sampleData } from '../src/mission/sample';

describe('the expected-refund what-if', () => {
  const data = sampleData();
  const before = JSON.stringify(data);
  const real = build(data, SAMPLE_TODAY);
  const refund = refundWhatIf(real)!;
  const shown = withWhatIf(real, refund);

  it('is $5,000 on March 15', () => {
    expect(refund).toMatchObject({ date: '2027-03-15', cents: 500000 });
  });
  it('leaves the data and the real model alone', () => {
    expect(JSON.stringify(data)).toBe(before);
    expect(build(data, SAMPLE_TODAY).days).toEqual(real.days);
    expect(shown.safe).toEqual(real.safe);
  });
  it('lifts every day from March 15 on by the refund and none before', () => {
    for (const d of real.days) {
      expect(shown.byDate.get(d.date)!.balanceCents - d.balanceCents).toBe(d.date >= refund.date ? 500000 : 0);
    }
  });
  it('adds the refund to March only', () => {
    real.months.forEach((m, i) => {
      expect(shown.months[i].netCents - m.netCents).toBe(m.key === '2027-03' ? 500000 : 0);
      expect(shown.months[i].outCents).toBe(m.outCents);
    });
  });
});
