// Near-a-place tasks (contract.ts NEAR_RULES). A worker's position is shared by their page only when they ask
// to see tasks near them, and again when they answer one. It is kept in this process's memory for
// NEAR_RULES.positionMaxAgeMs and never written to the database or the event log. What is stored with an
// answer is only the distance to the AI's place, rounded to NEAR_RULES.roundM.
import { NEAR_RULES, type NearPlace, type PositionRes } from '../contract.ts';
import { now } from '../db.ts';
import { fail } from '../session.ts';

interface Position { lat: number; lng: number; accuracyM: number; at: number }

const positions = new Map<string, Position>();
/** Most people we keep a position for at once; the oldest go first. */
const MAX_KEPT = 50_000;
/** A reported accuracy worse than this does not tell us whether someone is near a place. (our choice) */
export const WORST_ACCURACY_M = 2_000;
/** How much of the phone's own accuracy we allow on top of the radius. (our choice) */
export const ACCURACY_ALLOWANCE_M = 250;

const isLat = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= -90 && x <= 90;
const isLng = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= -180 && x <= 180;

export function setPosition(workerId: string, body: Record<string, unknown>, at: number = now()): PositionRes {
  const { lat, lng, accuracyM } = body;
  if (!isLat(lat) || !isLng(lng)) return fail(400, 'bad_position', 'lat must be -90..90 and lng -180..180.');
  if (typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM < 0) return fail(400, 'bad_position', 'accuracyM must be a number of metres.');
  if (accuracyM > WORST_ACCURACY_M) {
    return fail(422, 'position_too_rough', 'Your phone could not tell where you are closely enough. Try again outside, or turn on precise location.');
  }
  positions.delete(workerId);
  positions.set(workerId, { lat, lng, accuracyM, at });
  if (positions.size > MAX_KEPT) positions.delete(positions.keys().next().value!);
  return { keptUntil: at + NEAR_RULES.positionMaxAgeMs };
}

/** The worker's position if they shared it recently enough. */
export function positionOf(workerId: string, at: number = now()): Position | null {
  const p = positions.get(workerId);
  if (!p) return null;
  if (at - p.at > NEAR_RULES.positionMaxAgeMs) {
    positions.delete(workerId);
    return null;
  }
  return p;
}

export function forgetPosition(workerId: string): void {
  positions.delete(workerId);
}

/** Tests only. */
export function clearPositionsForTests(): void {
  positions.clear();
}

/** Great-circle distance in metres (haversine, mean Earth radius). */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const roundDistance = (m: number) => Math.round(m / NEAR_RULES.roundM) * NEAR_RULES.roundM;

/** Inside the place's radius, allowing for part of the phone's own uncertainty. */
export function isInside(p: Position, place: NearPlace): boolean {
  return distanceM(p, place) <= place.radiusM + Math.min(p.accuracyM, ACCURACY_ALLOWANCE_M);
}

/** The place of a task row, or null when the task is not tied to one. */
export function placeOf(t: { near_lat?: number | null; near_lng?: number | null; near_radius_m?: number | null }): NearPlace | null {
  return t.near_lat == null || t.near_lng == null || t.near_radius_m == null ? null : { lat: t.near_lat, lng: t.near_lng, radiusM: t.near_radius_m };
}

/**
 * For starting or answering a near-a-place task: the worker must have shared a recent position inside the
 * radius. Returns the rounded distance to store with the answer.
 */
export function requireNear(workerId: string, place: NearPlace, at: number = now()): number {
  const p = positionOf(workerId, at);
  if (!p) return fail(409, 'position_needed', 'This task is for people near a place. Please share your location first.');
  if (!isInside(p, place)) return fail(409, 'not_near', 'You are too far from the place this task is about.');
  return roundDistance(distanceM(p, place));
}
