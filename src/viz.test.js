import { describe, it, expect } from "vitest";
import { leerVoz } from "./viz.js";
import { crearBuffer, anotarPulso } from "./motion.js";

const compas = (mudo = false) => {
  const b = crearBuffer();
  for (let i = 0; i < 6; i++) anotarPulso(b, { t: 1 + i * 0.5, idx: i % 4, total: 4, paso: 0.5, acento: i % 4 ? "normal" : "fuerte", groups: null, mudo });
  return b;
};

describe("leerVoz", () => {
  it("no hay nada antes del primer pulso", () => {
    expect(leerVoz(compas(), 0.9)).toBeNull();
  });
  it("lee pulso, fracción del compás y golpes recientes", () => {
    const v = leerVoz(compas(), 1.75);
    expect([v.ring, v.i, v.uno, v.suena]).toEqual([4, 1, false, true]);
    expect(v.frac).toBeCloseTo(1.5 / 4);
    expect(v.golpes.map((g) => g.i)).toEqual([1]);
    expect(leerVoz(compas(), 3.1).uno).toBe(true);
  });
  it("un compás mudo avanza pero no enciende", () => {
    const v = leerVoz(compas(true), 1.75);
    expect(v.suena).toBe(false);
    expect(v.golpes).toEqual([]);
  });
  it("en DUAL TEMPO recorre todas las partes del pulso", () => {
    const b = crearBuffer();
    anotarPulso(b, { t: 1, idx: 0, total: 1, paso: 0.5, acento: "fuerte", groups: null });
    const partes = { ring: 5, acc: new Set([0, 3]) };
    expect([0, 1, 2, 3, 4].map((k) => leerVoz(b, 1.001 + k * 0.1, partes).i)).toEqual([0, 1, 2, 3, 4]);
    expect(leerVoz(b, 1.31, partes).golpes[0]).toMatchObject({ i: 3, fuerte: true });
  });
});
