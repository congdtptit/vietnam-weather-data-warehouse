import type { HourlyPoint } from '../types/weather';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const VIETNAM_OFFSET = 7 * HOUR;
const LAUNDRY_HANDLING = 15 * MINUTE;
const ACTIVITIES = ['run', 'laundry', 'picnic'] as const;

export type Activity = typeof ACTIVITIES[number];
export type Transport = 'motorbike' | 'walk' | 'car' | 'bus';
export type HeatPreference = 'cool' | 'neutral' | 'warm';
export type Feedback = 'suitable' | 'too_hot' | 'too_cold' | 'too_windy' | 'unsuitable';
type Priority = 'low' | 'normal' | 'high';

export interface ActivityPreference {
  earliest?: string;
  latest?: string;
  priority?: Priority;
  flexible?: boolean;
}

export interface Profile {
  departure: string;
  returnAt: string;
  transport: Transport;
  heat: HeatPreference;
  run: boolean;
  laundry: boolean;
  runMinutes: number;
  laundryMinutes: number;
  picnic?: boolean;
  picnicMinutes?: number;
  occupation?: 'student' | 'office' | 'outdoor' | 'other';
  commuteMinutes?: number;
  preferredMinC?: number;
  preferredMaxC?: number;
  rainTolerance?: 'low' | 'normal' | 'high';
  freeFrom?: string;
  freeUntil?: string;
  flexibleReturn?: boolean;
  activityPreferences?: Partial<Record<Activity, ActivityPreference>>;
}

export const PROFILE_KEY = 'weather.activity.profile.v1';

export const DEFAULT_PROFILE: Profile = {
  departure: '07:00', returnAt: '17:00', transport: 'motorbike', heat: 'neutral',
  run: true, laundry: true, runMinutes: 45, laundryMinutes: 180, picnic: false, picnicMinutes: 120,
  occupation: 'student', commuteMinutes: 60, rainTolerance: 'normal', flexibleReturn: false,
};

export interface Conditions {
  temperature: number;
  maxTemperature: number;
  humidity: number;
  rainProbability: number;
  rainMm: number;
  maxHourlyRainMm: number;
  gustMs: number | null;
  windMs: number | null;
  shortwave: number | null;
}

interface Interval {
  start: number;
  end: number;
}

export interface Window extends Interval {
  conditions: Conditions;
}

export interface Candidate extends Window {
  activity: Activity;
  score: number;
  warnings: string[];
}

export interface Commute extends Window {
  label: 'departure' | 'return';
  score: number;
  warnings: string[];
}

interface Plan {
  suggestions: Candidate[];
  commutes: Commute[];
  alternatives: Partial<Record<Activity, Candidate[]>>;
  returnAlternatives: Commute[];
}

export function timeMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function formatLocal(time: number): string {
  const [day, clock] = new Date(time + VIETNAM_OFFSET).toISOString().split('T');
  return [clock.slice(0, 5), day.slice(8) + '/' + day.slice(5, 7)].join(' · ');
}

const defaultHours: Record<Activity, [number, number]> = {
  run: [5 * 60, 21 * 60],
  laundry: [6 * 60, 19 * 60],
  picnic: [7 * 60, 19 * 60],
};

function activityHours(activity: Activity, preference?: ActivityPreference): [number, number] {
  const [opens, closes] = defaultHours[activity];
  const earliest = preference?.earliest && timeMinutes(preference.earliest);
  const latest = preference?.latest && timeMinutes(preference.latest);
  return [typeof earliest === 'number' ? earliest : opens, typeof latest === 'number' ? latest : closes];
}

export function validProfile(profile: Profile): boolean {
  const departure = timeMinutes(profile.departure);
  const returnAt = timeMinutes(profile.returnAt);
  const wholeIn = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  const optionalTime = (value?: string) => !value || timeMinutes(value) !== null;
  const temperatureSpan = preferredTemperature(profile);
  const commuteMinutes = profile.commuteMinutes ?? 60;
  if (departure === null || returnAt === null || (returnAt - departure + 1440) % 1440 < commuteMinutes ||
      (departure - returnAt + 1440) % 1440 < commuteMinutes) return false;
  return ['motorbike', 'walk', 'car', 'bus'].includes(profile.transport) &&
    ['cool', 'neutral', 'warm'].includes(profile.heat) &&
    ['low', 'normal', 'high'].includes(profile.rainTolerance ?? 'normal') &&
    typeof profile.run === 'boolean' && typeof profile.laundry === 'boolean' &&
    (profile.picnic === undefined || typeof profile.picnic === 'boolean') &&
    wholeIn(profile.runMinutes, 15, 180) && wholeIn(profile.laundryMinutes, 30, 720) &&
    wholeIn(profile.picnicMinutes ?? 120, 30, 360) && wholeIn(commuteMinutes, 10, 180) &&
    temperatureSpan.every(value => Number.isFinite(value) && value >= 5 && value <= 40) &&
    temperatureSpan[0] <= temperatureSpan[1] &&
    optionalTime(profile.freeFrom) && optionalTime(profile.freeUntil) &&
    !(profile.freeFrom && profile.freeUntil && profile.freeFrom === profile.freeUntil) &&
    ACTIVITIES.every(activity => {
      const preference = profile.activityPreferences?.[activity];
      const [opens, closes] = activityHours(activity, preference);
      return optionalTime(preference?.earliest) && optionalTime(preference?.latest) &&
        opens < closes && ['low', 'normal', 'high'].includes(preference?.priority ?? 'normal');
    });
}

function overlaps(first: Interval, second: Interval): boolean {
  return first.start < second.end && second.start < first.end;
}

function busyIntervals(activity: Activity, interval: Interval): Interval[] {
  if (activity !== 'laundry') return [interval];
  return [
    { start: interval.start, end: interval.start + LAUNDRY_HANDLING },
    { start: interval.end, end: interval.end + LAUNDRY_HANDLING },
  ];
}

function conflicts(candidate: Candidate, selected: Candidate): boolean {
  return busyIntervals(candidate.activity, candidate).some(interval =>
    busyIntervals(selected.activity, selected).some(other => overlaps(interval, other)));
}

type Sample = { point: HourlyPoint; end: number };

function conditionsFor(samples: Sample[], start: number, end: number): Conditions | null {
  const included = samples.flatMap(sample => {
    const duration = Math.min(end, sample.end) - Math.max(start, sample.end - HOUR);
    return duration > 0 ? [{ point: sample.point, duration }] : [];
  });
  if (included.reduce((total, point) => total + point.duration, 0) !== end - start) return null;
  const average = (get: (p: HourlyPoint) => number) =>
    included.reduce((sum, { point, duration }) => sum + get(point) * duration, 0) / (end - start);
  const maximum = (get: (p: HourlyPoint) => number) =>
    Math.max(...included.map(({ point }) => get(point)));
  const optional = (key: 'wind_gusts_ms' | 'wind_speed_ms' | 'shortwave_radiation_wm2', max = false) => {
    if (included.some(({ point }) => !Number.isFinite(point[key]))) return null;
    return (max ? maximum : average)(point => point[key] as number);
  };
  return {
    temperature: average(point => point.temperature_c),
    maxTemperature: maximum(point => point.temperature_c),
    humidity: average(point => point.humidity_percent),
    rainProbability: maximum(point => point.rain_probability),
    rainMm: included.reduce((sum, { point, duration }) => sum + point.precipitation_mm * duration / HOUR, 0),
    maxHourlyRainMm: maximum(point => point.precipitation_mm),
    gustMs: optional('wind_gusts_ms', true),
    windMs: optional('wind_speed_ms'),
    shortwave: optional('shortwave_radiation_wm2'),
  };
}

function preferredTemperature(profile: Profile): [number, number] {
  const comfort = { cool: 22, neutral: 25, warm: 28 }[profile.heat] ?? 25;
  return [profile.preferredMinC ?? comfort - 1, profile.preferredMaxC ?? comfort + 1];
}

function limitedScore(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)));
}

// Planning thresholds are conservative product rules, separate from the relative score.
function hardWeather(c: Conditions, activity?: Activity): boolean {
  return c.rainProbability >= 0.85 || c.maxHourlyRainMm >= 5 || (c.gustMs ?? 0) >= 15 ||
    ((activity === 'run' || activity === 'picnic') && c.maxTemperature >= 38);
}

function warningCodes(c: Conditions, activity?: Activity): string[] {
  const warnings: string[] = [];
  if (hardWeather(c, activity)) warnings.push('weather_exclusion');
  if (c.rainProbability >= 0.35 || c.maxHourlyRainMm >= 0.2) warnings.push('rain');
  if ((c.gustMs ?? 0) >= 8) warnings.push('gust');
  if (c.maxTemperature >= 33) warnings.push('heat');
  if ((c.shortwave ?? 0) >= 400) warnings.push('sun');
  if (c.gustMs === null || c.shortwave === null || c.windMs === null) warnings.push('missing_extended_weather');
  return warnings;
}

function activityScore(activity: Activity, c: Conditions, profile: Profile): number {
  if (activity === 'laundry') {
    return limitedScore(100 - 115 * c.rainProbability - 10 * c.rainMm - 0.75 * c.humidity
      + Math.min(c.shortwave ?? 0, 650) / 22 + Math.min(c.windMs ?? 0, 6) * 2
      - Math.max(0, (c.gustMs ?? 0) - 8) * 3);
  }

  const [min, max] = preferredTemperature(profile);
  const temperaturePenalty = Math.max(0, min - c.temperature, c.temperature - max);
  const rainWeight = { low: 95, normal: 70, high: 45 }[profile.rainTolerance ?? 'normal'];
  return limitedScore(100 - rainWeight * c.rainProbability - 8 * c.rainMm
    - (activity === 'run' ? 4 : 3) * temperaturePenalty
    - Math.max(0, c.humidity - 65) * 0.55 - (c.shortwave ?? 0) / (activity === 'run' ? 35 : 50)
    - Math.max(0, (c.gustMs ?? 0) - 6) * 2);
}

function commuteScore(c: Conditions, profile: Profile): number {
  const exposed = profile.transport === 'motorbike' || profile.transport === 'walk';
  const rainWeight = { low: 90, normal: 70, high: 50 }[profile.rainTolerance ?? 'normal'];
  return limitedScore(100 - (exposed ? rainWeight : rainWeight / 2) * c.rainProbability
    - c.rainMm * (exposed ? 10 : 5) - Math.max(0, (c.gustMs ?? 0) - 5) * (exposed ? 3 : 1));
}

function candidateOrder(a: Candidate, b: Candidate): number {
  return b.score - a.score || a.start - b.start;
}

function rankActivities(candidates: Record<Activity, Candidate[]>, profile: Profile): Candidate[] {
  const priority = { low: 100, normal: 250, high: 500 };
  let best: Candidate[] = [];
  let bestTotal = -1;
  function choose(index: number, selected: Candidate[], total: number): void {
    if (index === ACTIVITIES.length) {
      if (total > bestTotal) {
        best = selected;
        bestTotal = total;
      }
      return;
    }
    const activity = ACTIVITIES[index];
    const weight = priority[profile.activityPreferences?.[activity]?.priority ?? 'normal'];
    for (const candidate of candidates[activity]) {
      if (selected.some(other => conflicts(candidate, other))) continue;
      choose(index + 1, [...selected, candidate], total + weight + candidate.score);
    }
    choose(index + 1, selected, total);
  }
  choose(0, [], 0);
  return best.sort((a, b) => a.start - b.start);
}

function fitsAvailability(interval: Interval, profile: Profile): boolean {
  const from = profile.freeFrom ? timeMinutes(profile.freeFrom) : 0;
  const until = profile.freeUntil ? timeMinutes(profile.freeUntil) : 1440;
  if (from === null || until === null) return false;
  const localStart = (interval.start + VIETNAM_OFFSET) % DAY;
  const localEnd = localStart + interval.end - interval.start;
  if (from <= until) return localStart >= from * MINUTE && localEnd <= until * MINUTE;
  return (localStart >= from * MINUTE && localEnd <= DAY + until * MINUTE) ||
    (localStart < until * MINUTE && localEnd <= until * MINUTE);
}

export function buildPlan(points: HourlyPoint[], profile: Profile, earliest: number): Plan {
  const samplesByEnd = new Map<number, Sample>();
  for (const point of points) {
    const end = Date.parse(point.target_utc);
    if ([end, point.temperature_c, point.humidity_percent, point.rain_probability,
      point.precipitation_mm].every(Number.isFinite)) samplesByEnd.set(end, { point, end });
  }
  const samples = [...samplesByEnd.values()].sort((a, b) => a.end - b.end);
  if (!samples.length || !Number.isFinite(earliest) || !validProfile(profile)) {
    return { suggestions: [], commutes: [], alternatives: {}, returnAlternatives: [] };
  }

  const start = Math.max(earliest, samples[0].end - HOUR);
  const end = samples[samples.length - 1].end;
  const midnight = Math.floor((start + VIETNAM_OFFSET) / DAY) * DAY - VIETNAM_OFFSET;
  const departureMinute = timeMinutes(profile.departure)!;
  const returnMinute = timeMinutes(profile.returnAt)!;
  const commuteDuration = (profile.commuteMinutes ?? 60) * MINUTE;
  const commitments: Interval[] = [];
  const commutes: Commute[] = [];

  function makeCommute(label: Commute['label'], time: number): Commute | null {
    if (time < start || time + commuteDuration > end) return null;
    const conditions = conditionsFor(samples, time, time + commuteDuration);
    return conditions && {
      label, start: time, end: time + commuteDuration, conditions,
      score: commuteScore(conditions, profile), warnings: warningCodes(conditions),
    };
  }

  for (const day of [midnight - DAY, midnight, midnight + DAY]) {
    const departure = day + departureMinute * MINUTE;
    const returnAt = day + returnMinute * MINUTE + (returnMinute < departureMinute ? DAY : 0);
    commitments.push({ start: departure, end: returnAt + commuteDuration });
    for (const [label, time] of [['departure', departure], ['return', returnAt]] as const) {
      const commute = makeCommute(label, time);
      if (commute) commutes.push(commute);
    }
  }
  commutes.sort((a, b) => a.start - b.start);

  const candidates: Record<Activity, Candidate[]> = { run: [], laundry: [], picnic: [] };
  const lengths = { run: profile.runMinutes, laundry: profile.laundryMinutes, picnic: profile.picnicMinutes ?? 120 };
  for (const activity of ACTIVITIES) {
    if (!profile[activity]) continue;
    const preference = profile.activityPreferences?.[activity];
    const [opens, closes] = activityHours(activity, preference);
    const duration = lengths[activity] * MINUTE;
    const step = 30 * MINUTE;

    for (const day of [midnight, midnight + DAY]) {
      const open = day + opens * MINUTE;
      const close = Math.min(end, day + closes * MINUTE);
      const flexible = preference?.flexible !== false;
      const first = flexible ? open + Math.max(0, Math.ceil((start - open) / step)) * step : open;
      const handling = activity === 'laundry' ? LAUNDRY_HANDLING : 0;
      for (let slot = first; slot + duration + handling <= close; slot += step) {
        if (slot >= start) {
          const finish = slot + duration;
          const intervals = busyIntervals(activity, { start: slot, end: finish });
          const available = intervals.every(interval => fitsAvailability(interval, profile) &&
            commitments.every(commitment => !overlaps(interval, commitment)));
          const conditions = available ? conditionsFor(samples, slot, finish) : null;
          if (conditions && !hardWeather(conditions, activity)) candidates[activity].push({
            activity, start: slot, end: finish, conditions,
            score: activityScore(activity, conditions, profile), warnings: warningCodes(conditions, activity),
          });
        }
        if (!flexible) break;
      }
    }
    candidates[activity].sort(candidateOrder);
  }

  const suggestions = rankActivities(candidates, profile);
  const alternatives: Plan['alternatives'] = {};
  for (const suggestion of suggestions) {
    alternatives[suggestion.activity] = candidates[suggestion.activity]
      .filter(candidate => candidate.start !== suggestion.start && suggestions.every(other =>
        other.activity === candidate.activity || !conflicts(candidate, other)))
      .slice(0, 2);
  }
  const returnAlternatives: Commute[] = [];
  if (profile.flexibleReturn) {
    for (const fixed of commutes.filter(commute => commute.label === 'return')) {
      for (const delay of [30, 60, 90, 120]) {
        const option = makeCommute('return', fixed.start + delay * MINUTE);
        const longerCommitment = { start: fixed.start, end: option?.end ?? fixed.end };
        if (option && option.score > fixed.score && !hardWeather(option.conditions) &&
            !suggestions.some(suggestion => busyIntervals(suggestion.activity, suggestion)
              .some(interval => overlaps(interval, longerCommitment))) &&
            !commutes.some(commute => commute !== fixed && overlaps(commute, longerCommitment))) {
          returnAlternatives.push(option);
        }
      }
    }
  }
  return {
    suggestions,
    commutes,
    alternatives,
    returnAlternatives: returnAlternatives.sort((a, b) => b.score - a.score || a.start - b.start).slice(0, 2),
  };
}
