// Lectura del pulso desde el reloj del audio. Cálculo puro, para poder testearlo.
//
// El scheduler anota cada pulso que agenda, y el bucle de dibujo pregunta
// "¿dónde estoy ahora?" leyendo el MISMO reloj con el que suena. Por eso la
// imagen no se puede despegar del sonido: no hay dos relojes, hay uno.

// ── búfer de pulsos ───────────────────────────────────────────────────────────
// Circular y de tamaño fijo: el scheduler escribe a ritmo de audio y nunca
// crece, así que no hay basura que recolectar en medio de la reproducción.
export const BUFFER = 64;

export function crearBuffer() {
  return { items: new Array(BUFFER).fill(null), n: 0 };
}

export function anotarPulso(buf, pulso) {
  buf.items[buf.n % BUFFER] = pulso;
  buf.n++;
  return buf;
}

export function limpiarBuffer(buf) {
  buf.items.fill(null);
  buf.n = 0;
  return buf;
}

/**
 * El último pulso que ya sonó en el instante `ahora`, y cuánto hace que sonó.
 *
 * Recorre el búfer entero porque son 64 posiciones: buscar linealmente 64 veces
 * por cuadro no se nota, y evita tener que mantener el búfer ordenado mientras
 * el scheduler escribe.
 *
 * @param {{items:Array, n:number}} buf
 * @param {number} ahora  ctx.currentTime
 * @returns {{ pulso:object, desde:number }|null}
 */
export function pulsoEn(buf, ahora) {
  let mejor = null;
  for (const p of buf.items) {
    if (!p || p.t > ahora) continue;
    if (!mejor || p.t > mejor.t) mejor = p;
  }
  return mejor ? { pulso: mejor, desde: ahora - mejor.t } : null;
}

/**
 * Fracción recorrida entre el pulso que sonó y el siguiente, de 0 a 1.
 * Sirve para el cabezal que avanza a ritmo constante: se interpola en vez de
 * saltar de pulso en pulso, que es lo que hacía que se viera a tirones.
 */
export function fraccionEntrePulsos(buf, ahora) {
  const act = pulsoEn(buf, ahora);
  if (!act) return 0;
  let siguiente = null;
  for (const p of buf.items) {
    if (!p || p.t <= act.pulso.t) continue;
    if (!siguiente || p.t < siguiente.t) siguiente = p;
  }
  const paso = siguiente ? siguiente.t - act.pulso.t : act.pulso.paso;
  if (!(paso > 0)) return 0;
  return Math.min(1, Math.max(0, act.desde / paso));
}

// ¿Hay que animar? Una sola pregunta, para no repetir la media query.
export const movimientoReducido = () => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false; // sin matchMedia (tests, entornos raros) se anima normal
  }
};
