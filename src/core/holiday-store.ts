import { holidayQuerySchema, holidayYearStatusSchema } from '../contracts/holidays';
import type { HolidayRefreshError, HolidaySnapshot, HolidayYearStatus } from '../contracts/holidays';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { makeHolidayYear, parseHolidayDataset } from './holiday-data';
import type { HolidayDataset, HolidayRepository, HolidayYearRecord } from './holiday-data';
import { holidayYearsForRange, missingHolidayYear, projectHolidays } from './holiday-projection';
import { holidaySeeds } from './holiday-seeds';
import type { ResourcePorts } from './project-resource-ports';

interface HolidayRow {
  year: number; data_json: string | null; origin: 'bundled' | 'remote' | null; version: string | null;
  updated_at: string | null; last_checked_at: string | null; last_error: HolidayRefreshError | null;
}

/** Owns only holiday cache rows; transactions and committed notifications use the shared core ports. */
export class HolidayStore implements HolidayRepository {
  constructor(private readonly ports: ResourcePorts) {}

  private rows(years: readonly number[]): HolidayYearRecord[] {
    if (!years.length) return [];
    const rows = this.ports.db.prepare('SELECT * FROM holiday_years WHERE year IN (' + years.map(() => '?').join(',') + ')')
      .all(...years) as HolidayRow[];
    const found = new Map(rows.map((row) => {
      const data = row.data_json === null ? null : parseHolidayDataset(JSON.parse(row.data_json), row.year);
      return [row.year, { data, status: holidayYearStatusSchema.parse({ year: row.year,
        availability: data ? 'available' : 'missing', origin: row.origin, version: row.version, papers: data?.papers ?? [],
        updatedAt: row.updated_at, lastCheckedAt: row.last_checked_at, lastError: row.last_error }) }];
    }));
    return years.map((year) => found.get(year) ?? missingHolidayYear(year));
  }

  private save(record: HolidayYearRecord): void {
    const { data, status } = record;
    this.ports.db.prepare(`INSERT INTO holiday_years(year,data_json,origin,version,updated_at,last_checked_at,last_error)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(year) DO UPDATE SET data_json=excluded.data_json,origin=excluded.origin,
      version=excluded.version,updated_at=excluded.updated_at,last_checked_at=excluded.last_checked_at,last_error=excluded.last_error`)
      .run(status.year, data ? JSON.stringify(data) : null, status.origin, status.version, status.updatedAt, status.lastCheckedAt, status.lastError);
  }

  /** Run after migration. Verified bundled data fills missing content without overwriting a downloaded revision. */
  seed(): Result<void> {
    return this.ports.transaction((markWrite) => {
      for (const seed of holidaySeeds) {
        const previous = this.rows([seed.data.year])[0]!;
        if (previous.data) continue;
        const record = makeHolidayYear(seed.data, 'bundled', seed.version, seed.verifiedAt);
        record.status.lastCheckedAt = previous.status.lastCheckedAt;
        record.status.lastError = previous.status.lastError;
        markWrite(); this.save(record);
      }
      return success(undefined);
    });
  }

  query(input: unknown): Result<HolidaySnapshot> {
    const parsed = validate(holidayQuerySchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => success(projectHolidays(parsed.value, this.rows(holidayYearsForRange(parsed.value)))));
  }

  readYears(years: readonly number[]): Result<HolidayYearRecord[]> {
    return this.ports.read(() => success(this.rows(years)));
  }

  replaceYear(data: HolidayDataset, version: string, checkedAt: string): Result<HolidayYearStatus> {
    return this.ports.transaction((markWrite, events) => {
      const previous = this.rows([data.year])[0]!, unchanged = previous.status.version === version;
      const record = unchanged ? previous : makeHolidayYear(data, 'remote', version, checkedAt);
      record.status.lastCheckedAt = checkedAt; record.status.lastError = null;
      markWrite(); this.save(record);
      events.push({ type: 'holidays.changed', year: data.year, reason: unchanged ? 'checked' : 'updated' });
      return success(this.rows([data.year])[0]!.status);
    });
  }

  recordFailure(year: number, error: HolidayRefreshError, checkedAt: string): Result<HolidayYearStatus> {
    return this.ports.transaction((markWrite, events) => {
      const record = this.rows([year])[0]!;
      record.status.lastCheckedAt = checkedAt; record.status.lastError = error;
      markWrite(); this.save(record);
      events.push({ type: 'holidays.changed', year, reason: 'checked' });
      return success(this.rows([year])[0]!.status);
    });
  }
}
