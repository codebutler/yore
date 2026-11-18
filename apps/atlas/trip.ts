// Trip types shared by the itinerary model (Task 7) and the stop list and
// Trip Settings (Task 9). Pure: no imports, loads headless.

/** A stop the user has settled on: where it is and what to call it. */
export interface ResolvedStop {
  lon: number;
  lat: number;
  label: string;
}

/**
 * Trip Settings: when the first day's driving starts (local clock time; every
 * later day starts at the same time), fuel economy and price (gallons =
 * miles / mpg, cost = gallons × fuelPrice), and the driving hours per day
 * that place the overnight rows.
 */
export interface TripSettings {
  departHour: number;
  departMinute: number;
  mpg: number;
  fuelPrice: number;
  hoursPerDay: number;
}

export const DEFAULT_TRIP: TripSettings = {
  departHour: 8,
  departMinute: 0,
  mpg: 24,
  fuelPrice: 1.98,
  hoursPerDay: 8,
};
