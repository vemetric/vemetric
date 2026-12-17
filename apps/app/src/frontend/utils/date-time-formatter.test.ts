import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { dateTimeFormatter } from './date-time-formatter';

describe('DateTimeFormatter', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'UTC');
    // Mock the timezone to UTC
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T12:00:00Z'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe('formatMonth', () => {
    it('should format month correctly', () => {
      expect(dateTimeFormatter.formatMonth('2024-01-15')).toBe('Jan');
      expect(dateTimeFormatter.formatMonth('2024-12-15')).toBe('Dec');
    });

    it('should handle Date objects', () => {
      expect(dateTimeFormatter.formatMonth(new Date('2024-01-15'))).toBe('Jan');
    });

    it('should handle invalid dates', () => {
      expect(() => dateTimeFormatter.formatMonth('invalid-date')).toThrow();
    });
  });

  describe('formatMonthYear', () => {
    it('should format month and year correctly', () => {
      expect(dateTimeFormatter.formatMonthYear('2024-01-15')).toBe('Jan 24');
      expect(dateTimeFormatter.formatMonthYear('2024-12-15')).toBe('Dec 24');
    });

    it('should handle Date objects', () => {
      expect(dateTimeFormatter.formatMonthYear(new Date('2024-01-15'))).toBe('Jan 24');
    });
  });

  describe('formatDateTime', () => {
    it('should format date and time correctly', () => {
      const result = dateTimeFormatter.formatDateTime('2024-01-15T14:30:45');
      expect(result).toMatch(/15\.01\.2024, 14:30:45/);
    });

    it('should handle Date objects', () => {
      const result = dateTimeFormatter.formatDateTime(new Date('2024-01-15T14:30:45'));
      expect(result).toMatch(/15\.01\.2024, 14:30:45/);
    });
  });

  describe('formatDate', () => {
    it('should format date correctly', () => {
      expect(dateTimeFormatter.formatDate('2024-01-15')).toBe('15.01.2024');
      expect(dateTimeFormatter.formatDate('2024-12-15')).toBe('15.12.2024');
    });

    it('should handle Date objects', () => {
      expect(dateTimeFormatter.formatDate(new Date('2024-01-15'))).toBe('15.01.2024');
    });
  });

  describe('formatTime', () => {
    it('should format time correctly without seconds', () => {
      expect(dateTimeFormatter.formatTime('2024-01-15T14:30:45')).toMatch(/14:30/);
    });

    it('should format time correctly with seconds', () => {
      expect(dateTimeFormatter.formatTime('2024-01-15T14:30:45', true)).toMatch(/14:30:45/);
    });

    it('should handle Date objects', () => {
      expect(dateTimeFormatter.formatTime(new Date('2024-01-15T14:30:45'))).toMatch(/14:30/);
    });
  });

  describe('formatWeek', () => {
    it('should format week correctly', () => {
      expect(dateTimeFormatter.formatWeek('2024-01-15')).toBe('Week 3');
      expect(dateTimeFormatter.formatWeek('2024-01-01')).toBe('Week 1');
    });

    it('should handle Date objects', () => {
      expect(dateTimeFormatter.formatWeek(new Date('2024-01-15'))).toBe('Week 3');
    });

    it('should handle different years', () => {
      expect(dateTimeFormatter.formatWeek('2023-06-15')).toBe('Week 25');
      expect(dateTimeFormatter.formatWeek('2025-03-10')).toBe('Week 11');
    });

    it('should start weeks on Monday, like the time series', () => {
      // A week of a time series, from Monday November 16 to Sunday November 22, 2026
      expect(dateTimeFormatter.formatWeek(new Date('2026-11-16T00:00:00.000Z'))).toBe('Week 47');
      expect(dateTimeFormatter.formatWeek(new Date('2026-11-22T23:59:59.000Z'))).toBe('Week 47');
      expect(dateTimeFormatter.formatWeek(new Date('2026-11-15T23:59:59.000Z'))).toBe('Week 46');
    });
  });

  describe('formatDuration', () => {
    it('should format duration correctly', () => {
      expect(dateTimeFormatter.formatDuration(45)).toBe('45s');
      expect(dateTimeFormatter.formatDuration(65)).toBe('1m 5s');
      expect(dateTimeFormatter.formatDuration(3665)).toBe('1h 1m 5s');
    });

    it('should carry over when fractional seconds round up to 60', () => {
      expect(dateTimeFormatter.formatDuration(59.6)).toBe('1m 0s');
      expect(dateTimeFormatter.formatDuration(179.6)).toBe('3m 0s');
      expect(dateTimeFormatter.formatDuration(3599.6)).toBe('1h 0s');
    });

    it('should handle zero duration', () => {
      expect(dateTimeFormatter.formatDuration(0)).toBe('0s');
      expect(dateTimeFormatter.formatDuration(-0.4)).toBe('0s');
    });

    it('should handle negative duration', () => {
      expect(dateTimeFormatter.formatDuration(-45)).toBe('-45s');
      expect(dateTimeFormatter.formatDuration(-179.6)).toBe('-3m 0s');
    });
  });

  describe('formatDistance', () => {
    it('should format distance correctly', () => {
      const start = '2024-01-15T14:30:00';
      const end = '2024-01-15T15:30:00';
      expect(dateTimeFormatter.formatDistance(start, end)).toBe('1 hour');
    });

    it('should format short distance correctly', () => {
      const start = '2024-01-15T14:30:00';
      const end = '2024-01-15T15:30:00';
      expect(dateTimeFormatter.formatDistance(start, end, true)).toBe('1h');
    });

    it('should handle Date objects', () => {
      const start = new Date('2024-01-15T14:30:00');
      const end = new Date('2024-01-15T15:30:00');
      expect(dateTimeFormatter.formatDistance(start, end)).toBe('1 hour');
    });
  });

  describe('formatDistanceNow', () => {
    it('should format distance from now correctly', () => {
      const past = new Date('2024-01-15T10:00:00Z'); // 2 hours before mocked time
      expect(dateTimeFormatter.formatDistanceNow(past)).toBe('2 hours');
    });

    it('should format short distance from now correctly', () => {
      const past = new Date('2024-01-15T10:00:00Z'); // 2 hours before mocked time
      expect(dateTimeFormatter.formatDistanceNow(past, true)).toBe('2h');
    });
  });

  describe('formatDurationBetween', () => {
    it('should format the duration between two dates', () => {
      expect(dateTimeFormatter.formatDurationBetween('2024-01-15 14:30:45', '2024-01-15 15:31:50')).toBe('1h 1m 5s');
    });
  });

  describe('formatDateRange', () => {
    it('formats UTC day boundaries in UTC regardless of local timezone offset', () => {
      vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

      expect(dateTimeFormatter.formatDateRange('2026-01-01T00:00:00.000Z', '2026-01-31T23:59:59.000Z')).toBe(
        'Jan 1 – Jan 31',
      );
      expect(dateTimeFormatter.formatDateRange('2026-01-15T00:00:00.000Z', '2026-01-15T23:59:59.000Z')).toBe('Jan 15');
      expect(dateTimeFormatter.formatDateRange('2025-12-31T00:00:00.000Z', '2026-01-31T23:59:59.000Z')).toBe(
        'Dec 31, 2025 – Jan 31, 2026',
      );
    });

    it('includes year when a same-year range is not in the current UTC year', () => {
      vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

      expect(dateTimeFormatter.formatDateRange('2025-01-01T00:00:00.000Z', '2025-01-31T23:59:59.000Z')).toBe(
        'Jan 1 – Jan 31, 2025',
      );
      expect(dateTimeFormatter.formatDateRange('2025-01-15T00:00:00.000Z', '2025-01-15T23:59:59.000Z')).toBe(
        'Jan 15, 2025',
      );
    });

    it('includes time when includeTime is true', () => {
      const label = dateTimeFormatter.formatDateRange('2026-12-14T10:00:00.000Z', '2026-12-14T11:00:00.000Z', {
        includeTime: true,
      });
      expect(label).toMatch(/\d{2}:\d{2}/);
    });

    it('returns empty string for invalid dates', () => {
      expect(dateTimeFormatter.formatDateRange('invalid', '2026-01-31T23:59:59.000Z')).toBe('');
    });
  });

  describe('prepareDate', () => {
    it('should handle string dates with space', () => {
      const result = dateTimeFormatter.formatDateTime('2024-01-15 14:30:45');
      expect(result).toMatch(/15\.01\.2024, 14:30:45/);
    });

    it('should handle string dates with T', () => {
      const result = dateTimeFormatter.formatDateTime('2024-01-15T14:30:45');
      expect(result).toMatch(/15\.01\.2024, 14:30:45/);
    });

    it('should handle ISO string dates with trailing Z', () => {
      const result = dateTimeFormatter.formatDateTime('2024-01-15T14:30:45.000Z');
      expect(result).toMatch(/15\.01\.2024, 14:30:45/);
    });
  });
});
