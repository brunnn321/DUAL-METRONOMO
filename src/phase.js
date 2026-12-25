// Pure phase/cycle math shared by the sync ring and the pulse countdowns.
// Kept free of React so it can be tested directly.

export const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
export const lcm = (a, b) => (a * b) / gcd(a, b);

// How many pulses a DUAL POLY cycle lasts: both sides share the tempo, so the
// two downbeats realign every lcm(beatsA, beatsB) pulses.
export function polyCycleTarget(beatsA, beatsB) {
  return lcm(Math.max(1, beatsA), Math.max(1, beatsB));
}

// How many pulses each DUAL LIBRE metronome fires before the pair realigns.
// Two independent BPMs starting together land back in phase after
// 60/gcd(bpmA,bpmB) seconds; A has fired bpmA/gcd pulses by then, B bpmB/gcd.
export function libreCycleTargets(bpmA, bpmB) {
  // en centésimas: la práctica conserva la relación y puede dejar 48,75
  const a = Math.round(bpmA * 100), b = Math.round(bpmB * 100);
  const g = gcd(a, b) || 1;
  return { targetA: a / g, targetB: b / g, seconds: 6000 / g };
}

// Reduces a DUAL SINC relation (deriv:base) to lowest terms and flags whether
// it's coprime. A non-coprime pair (e.g. 8:4 -> 2:1) is a nested subdivision,
// not a true polyrhythm: the two layers share a divisor and never conflict.
export function reduceRatio(deriv, base) {
  const g = gcd(Math.max(1, deriv), Math.max(1, base)) || 1;
  const num = deriv / g, den = base / g;
  return { num, den, isCoprime: g === 1 };
}

// Perceptual difficulty band of a polyrhythm, by the product of its reduced
// terms (C1: small ratios like 3:2 or 4:3 fuse into one felt figure; large
// ones like 7:5 or 11:8 split into two things the ear can't integrate).
// Pedagogical rule of thumb, not a law — thresholds are empirical, not exact.
export function perceptualBand(deriv, base) {
  const { num, den } = reduceRatio(deriv, base);
  const product = num * den;
  if (product <= 12) return "integrable";
  if (product <= 40) return "separable";
  return "textura";
}

// Accent indices for an additive (aksak) meter — groups like [3,3,2] for an
// 8-pulse cycle grouped 3+3+2 (Balkan/songo), instead of a flat total where
// only pulse 0 is strong. In additive metrics the accent IS the metre: an
// unaccented 8 is indistinguishable from a plain 4/4 (F1-ritmo-metrica.md).
// Returns the Set of pulse indices where a new group starts.
export function accentSet(groups) {
  const accents = new Set();
  let i = 0;
  for (const g of groups) {
    if (g > 0) { accents.add(i); i += g; }
  }
  return accents;
}

// Inverse of accentSet: turns a set of group-start pulse indices back into
// group sizes (e.g. {0,3,6} over 8 -> [3,3,2]), so the UI can let someone
// tap pulses on/off and store the result as groups. An empty or 0-only set
// is a flat meter — one group spanning the whole cycle.
export function groupsFromIndices(indices, total) {
  const sorted = [...indices].filter((i) => i > 0).sort((a, b) => a - b);
  const bounds = [0, ...sorted, total];
  const groups = [];
  for (let i = 0; i < bounds.length - 1; i++) groups.push(bounds[i + 1] - bounds[i]);
  return groups;
}

// Saved accentGroups only apply while they still sum to the current beat
// total — a timeSig change (base/derivado, tiempos) self-heals back to flat
// instead of leaving a stale pattern that no longer fits the cycle.
// Lives here, next to accentSet, so both the scheduler and the .mid export
// read the grouping the same way instead of each having its own idea.
export function effectiveGroups(groups, total) {
  return Array.isArray(groups) && groups.reduce((a, b) => a + b, 0) === total ? groups : [total];
}

// DUAL SINC: both metronomes span the same cycle, so B's tempo follows from
// how many pulses each side fits into it. `mult` is the ½ / ×1 / ×2 switch.
export function derivedBpm(bpmBase, base, deriv, mult = 1) {
  const b = Math.max(1, base);
  return (bpmBase * mult) * deriv / b;
}

// Position of a pulse inside its cycle, 0 = in phase (12 o'clock).
// pulseCount is 1-based: pulse 1 is the reference click where A and B start
// aligned, so it maps to index 0 — the cycle only returns to 0 on the pulse
// that actually lands back in phase, `target` pulses later.
export function cycleIndex(pulseCount, target) {
  if (!target || target <= 0) return 0;
  return pulseCount > 0 ? (pulseCount - 1) % target : 0;
}

// Pulses left until the pair is back in phase. Shows a full cycle both before
// starting and right after a sync, and 1 on the pulse just before the sync.
export function cycleRemaining(pulseCount, target) {
  if (!target || target <= 0) return 0;
  return target - cycleIndex(pulseCount, target);
}

// True only on a pulse that actually lands back in phase — never on pulse 1
// (the trivial starting alignment) and never before playback begins.
export function isSyncPulse(pulseCount, target) {
  if (!target || target <= 0) return false;
  return pulseCount > 1 && cycleIndex(pulseCount, target) === 0;
}

// Tap tempo: registra el toque en `taps` y devuelve el BPM, o null si todavía no
// alcanza. Tras una pausa larga se empieza de cero: el hueco no es un pulso.
export const TAP_PAUSA = 3000; // ms
export function tapTempo(taps, now) {
  if (taps.length && now - taps[taps.length - 1] > TAP_PAUSA) taps.length = 0;
  taps.push(now);
  if (taps.length > 6) taps.shift();
  if (taps.length < 2) return null;
  const v = Math.round((60000 * (taps.length - 1)) / (now - taps[0]));
  return v >= 1 && v <= 600 ? v : null;
}

// El siguiente escalón de la práctica progresiva. El máximo se toca un paso
// entero: recién cuando ya se practicó se decide qué hacer.
export function siguientePaso(actual, { bpmStart, bpmMax, increment, onMax }) {
  if (actual < bpmMax) return { bpm: Math.min(actual + increment, bpmMax), fin: false };
  if (onMax === "restart") return { bpm: bpmStart, fin: false };
  return { bpm: actual, fin: onMax === "stop" };
}
