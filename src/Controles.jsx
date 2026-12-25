// Botones, campos y paneles. Toda la app usa estos: mismo tamaño, misma línea,
// mismo hueco, y cada símbolo lleva su nombre para quien lee con el lector.
import { useEffect, useRef, useState } from "react";
import { accentSet, effectiveGroups, groupsFromIndices, siguientePaso, tapTempo } from "./phase.js";
import { normalizeStep, sequenceLabel, DEN_VALUES, MAX_MEASURES, MAX_NUM, MAX_SUB } from "./sequence.js";
import { ICONOS } from "./iconos.jsx";

export function Icono({ n }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">{ICONOS[n]}</svg>;
}

export function Boton({ icono, nombre, activo, className, ...resto }) {
  return (
    <button type="button" title={nombre} aria-label={nombre} aria-pressed={activo} className={className} {...resto}>
      <Icono n={icono} />
    </button>
  );
}

// Un paso por toque, y si se mantiene apretado sigue solo.
export function Paso({ icono, nombre, onPaso }) {
  const ref = useRef(onPaso), reloj = useRef(null);
  useEffect(() => { ref.current = onPaso; });
  const soltar = () => clearTimeout(reloj.current);
  useEffect(() => soltar, []);
  const seguir = () => { ref.current(); reloj.current = setTimeout(seguir, 70); };
  return (
    <Boton icono={icono} nombre={nombre}
      onPointerDown={(e) => { if (e.button) return; ref.current(); reloj.current = setTimeout(seguir, 450); }}
      onPointerUp={soltar} onPointerLeave={soltar} onPointerCancel={soltar}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => { if (e.detail === 0) ref.current(); /* teclado */ }} />
  );
}

// Campo numérico: se escribe libre y vale al salir o con Enter.
export function Numero({ valor, min, max, nombre, onValor, entero = true, ...resto }) {
  const ref = useRef(null), ultimo = useRef(null);
  useEffect(() => { ultimo.current = { valor, onValor }; });
  useEffect(() => {
    const el = ref.current;
    const rueda = (e) => {
      if (document.activeElement !== el) return;
      e.preventDefault();
      const { valor: v, onValor: f } = ultimo.current;
      f(Math.min(max, Math.max(min, Math.round(v) - Math.sign(e.deltaY))));
    };
    el.addEventListener("wheel", rueda, { passive: false });
    return () => el.removeEventListener("wheel", rueda);
  }, [min, max]);
  // lo que cambia desde afuera (práctica, tap) se escribe sin remontar el campo
  useEffect(() => { ref.current.value = valor; }, [valor]);
  const aplicar = () => {
    const n = parseFloat(ref.current.value.replace(",", "."));
    const v = Number.isFinite(n) ? Math.min(max, Math.max(min, entero ? Math.round(n) : n)) : valor;
    ref.current.value = v;
    if (v !== valor) onValor(v);
  };
  return (
    <input ref={ref} type="number" inputMode="decimal" step="any" defaultValue={valor} min={min} max={max}
      title={nombre} aria-label={nombre} onBlur={aplicar} onFocus={(e) => e.target.select()}
      onKeyDown={(e) => { if (e.key === "Enter") { aplicar(); e.currentTarget.blur(); } }} {...resto} />
  );
}

export function Acentos({ total, groups, onGroups, bloqueado }) {
  const acc = accentSet(effectiveGroups(groups, total));
  const tocar = (i) => {
    const next = new Set(acc);
    if (!next.delete(i)) next.add(i);
    onGroups(groupsFromIndices(next, total));
  };
  return (
    <div className="acc">
      {Array.from({ length: total }, (_, i) => (
        // el primero siempre abre: no se puede apagar
        <button key={i} type="button" aria-pressed={acc.has(i)} aria-label={`Acento en el ${i + 1}`}
          disabled={bloqueado || i === 0} style={bloqueado || !i ? { opacity: 1 } : undefined} onClick={() => tocar(i)}><i /></button>
      ))}
    </div>
  );
}

export function FilaBpm({ voz, valor, onValor, sube, children }) {
  const taps = useRef([]);
  const marcar = () => { const v = tapTempo(taps.current, performance.now()); if (v) onValor(v); };
  const mover = (d) => onValor(Math.min(600, Math.max(1, Math.round(valor) + d)));
  return (
    <div className={`bpm ${voz ?? ""} ${sube ? "sube" : ""}`}>
      <Paso icono="menos" nombre="Más lento" onPaso={() => mover(-1)} />
      <div className="num">
        <Numero valor={+valor.toFixed(2)} min={1} max={600} nombre="BPM" entero={false} onValor={onValor} />
        {children}
      </div>
      <Paso icono="mas" nombre="Más rápido" onPaso={() => mover(1)} />
      <Boton icono="tap" nombre="Marcar el tempo" onClick={marcar} />
    </div>
  );
}

const SONIDOS = [["click", "Click"], ["beep", "Beep"], ["wood", "Madera"], ["clave", "Clave"], ["rim", "Aro"], ["hat", "Hi-hat"]];

export function PanelSonido({ voz, met, onChange, hidden }) {
  const elegir = (k, nombre, signo) => (
    <span className="g">{signo}
      <select value={met[k]} title={nombre} aria-label={nombre} onChange={(e) => onChange({ [k]: e.target.value })}>
        {SONIDOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </span>
  );
  return (
    <section className={`sheet ${voz}`} hidden={hidden}>
      <div className="row f">
        <span className="row">
          <Boton icono={met.muted ? "mudo" : "son"} nombre={met.muted ? "Activar voz" : "Silenciar voz"} className="sg"
            onClick={() => onChange({ muted: !met.muted })} />
          <input type="range" min={0} max={1} step={0.01} value={met.volume} aria-label="Volumen"
            onChange={(e) => onChange({ volume: +e.target.value })} />
        </span>
        {elegir("strongSound", "Sonido fuerte", "●")}
        {elegir("weakSound", "Sonido débil", "○")}
      </div>
    </section>
  );
}

// ── práctica progresiva ──────────────────────────────────────────────────────
// Se oculta, no se desmonta: así sigue contando con el panel cerrado.
const FINES = [["hold", "sigue", "Al llegar: seguir"], ["restart", "vuelve", "Al llegar: volver al inicio"], ["stop", "stop", "Al llegar: detener"]];

export function PanelPractica({ onBpmChange, onActivate, onStatus, running, hidden }) {
  const [on, setOn] = useState(false);
  const [cfg, setCfg] = useState({ bpmStart: 30, bpmMax: 140, increment: 5, intervalSec: 120, onMax: "stop" });
  const [curBpm, setCurBpm] = useState(0);
  const curBpmRef = useRef(0);
  const leftRef = useRef(0); // cuenta regresiva del paso, fuera del render
  const vivo = useRef(null);
  useEffect(() => { vivo.current = { cfg, running, onBpmChange, onStatus }; });

  const parar = () => { setOn(false); vivo.current.onStatus(null); };
  const iniciar = () => {
    const desde = Math.min(cfg.bpmStart, cfg.bpmMax), hasta = Math.max(cfg.bpmStart, cfg.bpmMax);
    setCfg((c) => ({ ...c, bpmStart: desde, bpmMax: hasta }));
    curBpmRef.current = desde; leftRef.current = cfg.intervalSec;
    setCurBpm(desde); onStatus(cfg.intervalSec);
    onBpmChange(desde); onActivate(); setOn(true);
  };

  // Los efectos ocurren en el callback del interval, no dentro de un updater de
  // setState: React puede invocar un updater más de una vez, y cada paso subía
  // el tempo dos veces.
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => {
      const { cfg: c, running: suena, onBpmChange: aplicar, onStatus: avisar } = vivo.current;
      if (!suena) { parar(); return; } // sin sonido no hay práctica
      if (leftRef.current > 1) { avisar(--leftRef.current); return; }
      const { bpm, fin } = siguientePaso(curBpmRef.current, c);
      if (fin) { parar(); return; }
      if (bpm !== curBpmRef.current) { curBpmRef.current = bpm; setCurBpm(bpm); aplicar(bpm); }
      leftRef.current = c.intervalSec;
      avisar(c.intervalSec);
    }, 1000);
    return () => clearInterval(id);
  }, [on]);

  const campo = (k, min, max, nombre) => (
    <Numero valor={cfg[k]} min={min} max={max} nombre={nombre} disabled={on} onValor={(v) => setCfg((c) => ({ ...c, [k]: v }))} />
  );
  const a = Math.min(cfg.bpmStart, cfg.bpmMax), z = Math.max(cfg.bpmStart, cfg.bpmMax);
  const pasos = [];
  for (let b = a; b < z; b += cfg.increment) pasos.push(b);
  pasos.push(z);
  const salto = Math.ceil(pasos.length / 40);
  return (
    <section className="sheet" hidden={hidden}>
      <div className="row" style={{ alignItems: "end", gap: 14 }}>
        <Boton icono={on ? "stop" : "play"} nombre={on ? "Detener práctica" : "Iniciar práctica"} className="cuenta" onClick={on ? parar : iniciar} />
        <div className="lad" style={{ flex: 1 }}>
          {pasos.filter((_, i) => i % salto === 0).map((b) => (
            <i key={b} className={!on || b > curBpm ? "" : b + cfg.increment * salto > curBpm && b <= curBpm ? "on" : "ya"}
              style={{ height: `${12 + (88 * b) / z}%` }} />
          ))}
        </div>
      </div>
      <div className="row f">
        <span className="g">{campo("bpmStart", 1, 599, "Desde (BPM)")}<Icono n="sigue" />{campo("bpmMax", 2, 600, "Hasta (BPM)")}</span>
        <span className="g">+{campo("increment", 1, 20, "Cuánto sube")}</span>
        <span className="g"><Icono n="reloj" />{campo("intervalSec", 1, 600, "Segundos por paso")}</span>
        <span className="row">
          {FINES.map(([k, icono, nombre]) => (
            <Boton key={k} icono={icono} nombre={nombre} activo={cfg.onMax === k} disabled={on} onClick={() => setCfg((c) => ({ ...c, onMax: k }))} />
          ))}
        </span>
      </div>
    </section>
  );
}

// ── secuencia de compases ────────────────────────────────────────────────────
// La cinta muestra los pasos con su largo real; abajo se edita uno. Sin elegir,
// el editor sigue al paso que suena; al tocar algo queda elegido ese paso, para
// que un cambio de compás no se lleve la edición a otro.
function Cinta({ voz, steps, onSteps, on, onToggle, pos }) {
  const [sel, setSel] = useState(null);
  const elegido = sel != null && sel < steps.length ? sel : null;
  const i = elegido ?? (on && pos && pos.stepIdx < steps.length ? pos.stepIdx : 0);
  const s = steps[i];
  const set = (patch) => { setSel(i); onSteps(steps.map((x, j) => (j === i ? normalizeStep({ ...x, ...patch }) : x))); };
  const campo = (k, max, nombre) => <Numero valor={s[k]} min={1} max={max} nombre={nombre} onValor={(v) => set({ [k]: v })} />;
  return (
    <div className={voz} style={{ display: "grid", gap: 10 }}>
      <div className="row">
        <Boton icono={on ? "stop" : "play"} nombre={on ? "Apagar secuencia" : "Tocar secuencia"} className="sg" onClick={onToggle} />
        <div className="tape">
          {steps.map((x, j) => {
            const vivo = on && pos?.stepIdx === j;
            return (
              <button key={j} type="button" aria-pressed={j === i} className={x.muted ? "mu" : ""} title={`Paso ${j + 1}`}
                style={{ flex: `${(x.measures * x.num * 4) / x.den} 1 0` }} onClick={() => setSel(elegido === j ? null : j)}>
                <span>{x.measures}×{x.num}/{x.den}</span>
                <span className="bars">{Array.from({ length: x.measures }, (_, m) => <i key={m} className={vivo && m <= pos.measureInStep ? "on" : ""} />)}</span>
              </button>
            );
          })}
        </div>
        <Boton icono="mas" nombre="Agregar compás" disabled={steps.length >= 32}
          onClick={() => { onSteps([...steps, normalizeStep({})]); setSel(steps.length); }} />
      </div>
      <div className="row f">
        <span className="g">
          {campo("measures", MAX_MEASURES, "Compases")}×{campo("num", MAX_NUM, "Pulsos")}/
          <select value={s.den} title="Figura" aria-label="Figura" onChange={(e) => set({ den: +e.target.value })}>
            {DEN_VALUES.map((v) => <option key={v}>{v}</option>)}
          </select>
        </span>
        <span className="g" title="Partes por pulso: 3 tresillo, 5 quintillo, 7 sietesillo">÷{campo("sub", MAX_SUB, "Partes por pulso")}</span>
        <Acentos total={s.num} groups={s.groups} onGroups={(groups) => set({ groups })} />
        <span className="row">
          <Boton icono={s.muted ? "mudo" : "son"} nombre={s.muted ? "Compás mudo" : "Silenciar compás"} onClick={() => set({ muted: !s.muted })} />
          <Boton icono="borra" nombre="Quitar compás" disabled={steps.length < 2}
            onClick={() => { onSteps(steps.filter((_, j) => j !== i)); setSel(null); }} />
        </span>
      </div>
    </div>
  );
}

export function PanelSecuencia({ a, b, presets, onSavePreset, onDeletePreset, hidden }) {
  const [nombre, setNombre] = useState("");
  const [destino, setDestino] = useState("A");
  const voz = b && destino === "B" ? b : a;
  const guardar = () => { if (nombre.trim()) { onSavePreset(nombre, voz.steps); setNombre(""); } };
  return (
    <section className="sheet" hidden={hidden}>
      <Cinta voz="a" {...a} />
      {b && <><div className="sep" /><Cinta voz="b" {...b} /></>}
      <div className="sep" />
      <div className="row">
        {b && ["A", "B"].map((v) => (
          <button key={v} type="button" className={`${v.toLowerCase()} sg`} aria-pressed={destino === v} title={`Guardar y cargar en ${v}`}
            onClick={() => setDestino(v)}>{v}</button>
        ))}
        <input type="text" value={nombre} maxLength={40} placeholder="Nombre" aria-label="Nombre de la secuencia"
          onChange={(e) => setNombre(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") guardar(); }} />
        <Boton icono="guarda" nombre="Guardar secuencia" disabled={!nombre.trim()} onClick={guardar} />
      </div>
      {presets.length > 0 && (
        <div className="row f pre">
          {presets.map((p) => (
            <span key={p.name} className="row">
              <button type="button" title={sequenceLabel(p.steps)} onClick={() => voz.onSteps(p.steps)}>{p.name}</button>
              <button type="button" title="Borrar" aria-label={`Borrar ${p.name}`} onClick={() => onDeletePreset(p.name)}>×</button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

// ── luces ────────────────────────────────────────────────────────────────────
export function Luces({ voces }) {
  return voces.map(({ voz, met, running, measures }) => {
    const on = running && met.beat >= 0;
    return (
      <div key={voz} className={`luz ${voz} ${on ? "on" : ""}`}>
        {running && <>
          <span>{met.lastBeat >= 0 ? met.lastBeat + 1 : "–"}<small>/{parseInt(met.timeSig)}</small></span>
          <span className="bar">{String(measures).padStart(3, "0")}</span>
        </>}
      </div>
    );
  });
}
