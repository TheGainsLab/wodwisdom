/**
 * engine-machine-names.ts: the machines and score units of the Engine, with
 * the names the app shows for them.
 *
 * One list for the app and the server (owner, 2026-12-19): the day page draws
 * its pickers from it, and the server uses the same names when it writes an
 * answer that names a machine. Pure and import-free, so the app (src/) can
 * import it.
 */
export interface EngineMachine { value: string; label: string; category: string }

export const ENGINE_MACHINES: EngineMachine[] = [
  { value: 'c2_row_erg', label: 'C2 Rowing Erg', category: 'Rowing' },
  { value: 'rogue_row_erg', label: 'Rogue Rowing Erg', category: 'Rowing' },
  { value: 'c2_bike_erg', label: 'C2 Bike Erg', category: 'Cycling' },
  { value: 'echo_bike', label: 'Echo Bike', category: 'Cycling' },
  { value: 'assault_bike', label: 'Assault Bike', category: 'Cycling' },
  { value: 'airdyne_bike', label: 'AirDyne Bike', category: 'Cycling' },
  { value: 'other_bike', label: 'Other Bike', category: 'Cycling' },
  { value: 'outdoor_bike_ride', label: 'Outdoor Ride', category: 'Cycling' },
  { value: 'c2_ski_erg', label: 'C2 Ski Erg', category: 'Ski' },
  { value: 'assault_runner', label: 'Assault Runner Treadmill', category: 'Treadmill' },
  { value: 'trueform_treadmill', label: 'TrueForm Treadmill', category: 'Treadmill' },
  { value: 'motorized_treadmill', label: 'Motorized Treadmill', category: 'Treadmill' },
  { value: 'outdoor_run', label: 'Outdoor Run', category: 'Running' },
  { value: 'road_run', label: 'Road Run', category: 'Running' },
  { value: 'track_run', label: 'Track Run', category: 'Running' },
  { value: 'trail_run', label: 'Trail Run', category: 'Running' },
  { value: 'trueform', label: 'True Form', category: 'Running' },
  { value: 'assault_runner_run', label: 'Assault Runner', category: 'Running' },
  { value: 'other_treadmill', label: 'Other Treadmill', category: 'Running' },
];

export const ENGINE_SCORE_UNITS: { value: string; label: string }[] = [
  { value: 'cal', label: 'Calories' },
  { value: 'watts', label: 'Watts' },
  { value: 'meters', label: 'Meters' },
  { value: 'kilometers', label: 'Kilometers' },
  { value: 'miles', label: 'Miles' },
];

/** A machine as the picker names it; a value not on the list is shown as it is, without underscores. */
export function engineMachineLabel(value: string): string {
  return ENGINE_MACHINES.find((m) => m.value === value)?.label ?? value.replace(/_/g, " ");
}

/** A score unit as the picker names it, in lower case ("watts", "calories"). */
export function engineUnitLabel(value: string): string {
  return (ENGINE_SCORE_UNITS.find((u) => u.value === value)?.label ?? value).toLowerCase();
}
