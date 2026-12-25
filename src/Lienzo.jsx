import { useEffect, useRef } from "react";
import { crearDibujo, leerVoz } from "./viz.js";

// Monta el canvas y lo mueve leyendo ctx.currentTime, el mismo reloj que suena.
// `voces`: [{ on, ring, acc, sub }] de A y B; con `sub` el anillo es la
// subdivisión del pulso y no el compás.
export default function Lienzo({ ctxRef, pulsosA, pulsosB, voces, vista, grilla, onUno }) {
  const cv = useRef(null), props = useRef(null);
  useEffect(() => { props.current = { voces, vista, grilla, onUno }; });
  useEffect(() => {
    const dibujo = crearDibujo(cv.current);
    const ro = new ResizeObserver(dibujo.medir);
    ro.observe(cv.current);
    document.fonts?.load("700 60px 'JetBrains Mono Variable'").then(dibujo.rearmar);
    let raf;
    const ultimo = [0, 0];
    const cuadro = () => {
      const { voces: vs, vista: vi, grilla: gr, onUno: uno } = props.current;
      const ctx = ctxRef.current;
      const vivo = ctx && ctx.state !== "closed";
      const ahora = vivo ? ctx.currentTime : 0;
      const cs = vs.map((v, i) => (v.on && vivo ? leerVoz((i ? pulsosB : pulsosA).current, ahora, v.sub ? v : null) : null));
      dibujo.cuadro(cs, vs, vi, gr, ahora);
      // el tiempo 1 de cada voz, una sola vez; A al final para que mande si caen juntas
      for (const v of [1, 0]) {
        const c = cs[v];
        if (!c) { ultimo[v] = 0; continue; }
        if (c.t === ultimo[v]) continue;
        ultimo[v] = c.t;
        if (c.uno && c.suena && ahora - c.t < 0.1) uno?.(v);
      }
      raf = requestAnimationFrame(cuadro);
    };
    raf = requestAnimationFrame(cuadro);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [ctxRef, pulsosA, pulsosB]);
  return <canvas ref={cv} className="lienzo" role="img" aria-label="Pulsos de las dos voces" />;
}
