/**
 * The backend's usual-ranges answer as hid-system serves it today (VIT-1, c381cab2, staging-novu-ci-20261005:
 * services/ehr-api/src/ehr/vitals/usual-ranges.ts usualRanges()), row for row, for the SpO2 A tests.
 */
export const USUAL_RANGES_ANSWER = {
  version: '2026-11-adult-1',
  appliesTo: 'adults (18 and over)',
  approvedBy: null,
  ranges: [
    { measure: 'respiratoryRate', level: 'far_outside_usual', atOrBelow: 8 },
    { measure: 'respiratoryRate', level: 'outside_usual', from: 9, to: 11 },
    { measure: 'respiratoryRate', level: 'outside_usual', from: 21, to: 24 },
    { measure: 'respiratoryRate', level: 'far_outside_usual', atOrAbove: 25 },
    { measure: 'respiratoryRate', level: 'check_entry', atOrAbove: 61 },
    { measure: 'oxygenSaturationPercent', level: 'check_entry', below: 50 },
    { measure: 'oxygenSaturationPercent', level: 'far_outside_usual', below: 92 },
    { measure: 'oxygenSaturationPercent', level: 'outside_usual', from: 92, below: 96 },
    { measure: 'systolicMmhg', level: 'far_outside_usual', atOrBelow: 90 },
    { measure: 'systolicMmhg', level: 'outside_usual', from: 91, to: 100 },
    { measure: 'systolicMmhg', level: 'outside_usual', from: 180, to: 219 },
    { measure: 'systolicMmhg', level: 'far_outside_usual', atOrAbove: 220 },
    { measure: 'systolicMmhg', level: 'check_entry', above: 300 },
    { measure: 'diastolicMmhg', level: 'outside_usual', atOrBelow: 40 },
    { measure: 'diastolicMmhg', level: 'outside_usual', atOrAbove: 110 },
    { measure: 'diastolicMmhg', level: 'check_entry', above: 200 },
    { measure: 'pulseBpm', level: 'far_outside_usual', atOrBelow: 40 },
    { measure: 'pulseBpm', level: 'outside_usual', from: 41, to: 50 },
    { measure: 'pulseBpm', level: 'outside_usual', from: 111, to: 130 },
    { measure: 'pulseBpm', level: 'far_outside_usual', atOrAbove: 131 },
    { measure: 'pulseBpm', level: 'check_entry', above: 250 },
    { measure: 'temperatureC', level: 'check_entry', below: 30 },
    { measure: 'temperatureC', level: 'far_outside_usual', atOrBelow: 35 },
    { measure: 'temperatureC', level: 'outside_usual', from: 38.1, to: 39 },
    { measure: 'temperatureC', level: 'far_outside_usual', atOrAbove: 39.1 },
    { measure: 'temperatureC', level: 'check_entry', above: 44 },
  ],
}
