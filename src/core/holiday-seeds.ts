import raw2025 from './holiday-seeds/2025.json';
import raw2026 from './holiday-seeds/2026.json';
import { parseHolidayDataset } from './holiday-data';

/** Verified against the linked State Council notices; see holiday-seeds/README.md and LICENSE. */
export const holidaySeeds = [
  { data: parseHolidayDataset(raw2025, 2025), version: 'eacc89522e4d354dc362edfc070ba9ab0c607717f51446d48e5074e7187e4022', verifiedAt: '2026-10-19T17:01:18.000Z' },
  { data: parseHolidayDataset(raw2026, 2026), version: '0bd4c7dc5d9d4ab7778068a989ec2698a21613803c2c59e81b89356036b05ad0', verifiedAt: '2026-10-19T17:01:18.000Z' },
] as const;
