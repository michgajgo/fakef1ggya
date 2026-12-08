// Game-only longitudinal speed assistance. All speeds are m/s, distances in metres.
// The track speed profile is already curvature- and elevation-aware. A conservative
// lookahead braking envelope adds margin for changing grip, rain and manual steering.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export function adaptiveSpeedPedals(speed, manualBrake, wetness, rain, grip, grade, offRoad, drs, profile, headingError = 0, lateralFraction = 0) {
  const v = Math.max(0, speed);
  const weather = clamp(Math.max(wetness, rain * 0.8), 0, 1);
  const traction = clamp(grip, 0.35, 1.05);
  const gripFactor = Math.min(1, Math.sqrt(traction));
  const weatherFactor = 1 - 0.20 * weather;
  const pace = 0.87 * weatherFactor * gripFactor;
  // 295 km/h dry, 225 km/h fully wet. DRS offers a small dry-road benefit only.
  const cap = (295 - 70 * weather + (drs ? 8 * (1 - weather) : 0)) / 3.6;
  const decel = Math.max(2.5, (8.5 - 3.5 * weather) * traction + 9.81 * grade);
  const horizon = clamp(v * 2.7 + 20, 65, 245);
  const reaction = 5 + v * 0.18;
  // Scan ahead in seven bounded samples (plus current position). Use a braking
  // envelope so slowing begins before a tight corner, not halfway through it.
  let targetSq = Math.min(cap, profile(0) * pace) ** 2;
  for (let i = 1; i <= 7; i++) {
    const distance = horizon * i / 7;
    const upcoming = Math.min(cap, profile(distance) * pace);
    const allowedSq = upcoming * upcoming + 2 * decel * Math.max(0, distance - reaction);
    targetSq = Math.min(targetSq, allowedSq);
  }
  let target = Math.sqrt(Math.max(0, targetSq));
  // A car pointed away from the line or near the verge needs extra recovery room.
  target *= 1 - 0.28 * clamp(Math.abs(headingError) / 0.65, 0, 1);
  target *= 1 - 0.13 * clamp((lateralFraction - 0.70) / 0.30, 0, 1);
  if (offRoad) target = Math.min(target * 0.65, 20);
  if (manualBrake > 0) return { target, throttle: 0, brake: clamp(manualBrake, 0, 1) };
  const error = target - v;
  const throttle = error > 0 ? clamp(error / 9, 0, 0.84 - 0.23 * weather) : 0;
  const brake = error < -0.6 ? clamp((-error - 0.6) / 11, 0, 0.88) : 0;
  return { target, throttle, brake };
}
