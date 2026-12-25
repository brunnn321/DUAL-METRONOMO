import { useState, useEffect, useRef, useCallback, useMemo } from "react";
// phase/cycle math lives in its own module so it can be unit-tested — see phase.test.js
import { gcd, polyCycleTarget, libreCycleTargets, cycleRemaining, derivedBpm, accentSet, effectiveGroups, fmtMMSS, reduceRatio, perceptualBand } from "./phase.js";
import { loadSettings, saveSettings } from "./settings.js";
// secuencia de compases — cálculo puro, testeable
import { pulseAt, normalizeSequence, normalizePresets, savePreset, deletePreset, DEFAULT_SEQUENCE } from "./sequence.js";
import { exportForState, downloadMidi } from "./midiExport.js";
// el búfer que sincroniza el dibujo con el audio
import { crearBuffer, anotarPulso, limpiarBuffer } from "./motion.js";
import Lienzo from "./Lienzo.jsx";
import { Boton, Paso, Acentos, FilaBpm, PanelSonido, PanelPractica, PanelSecuencia, Luces } from "./Controles.jsx";

// ─── constants ────────────────────────────────────────────────────────────────
const beatsPerMeasure = (sig) => parseInt(sig.split("/")[0]);
// effectiveGroups vive en phase.js: el scheduler y la exportación a .mid leen
// la agrupación con la misma función, no con dos copias que pueden divergir.

// lo que cambia la grilla obliga a empezar de nuevo; el tempo no
const NEEDS_RESTART = new Set(["timeSig", "subdivision"]);

// Cuánto agenda el scheduler por adelantado. rescaleGrid() ancla el cambio de
// tempo más allá de este horizonte para no pisar pulsos que ya salieron.
const LOOKAHEAD = 0.1;
// Un golpe que ya se atrasó más que esto no se toca: tras un cuelgue salían todos
// los pendientes juntos. La grilla avanza igual, así que se retoma en su lugar.
const TARDE = 0.05;

// Niveles relativos al volumen del pulso. Antes la subdivisión sonaba idéntica
// al pulso que divide, con lo cual no se distinguía el tiempo de sus divisiones
// y la subdivisión no cumplía su propósito.
const SUB_ACCENT_LEVEL = 0.75; // subdivisión que abre grupo
const SUB_LEVEL        = 0.45; // subdivisión normal

// ─── audio ────────────────────────────────────────────────────────────────────
// pan: -1 = full left, 0 = center, +1 = full right
function synthClick(ctx, time, soundKey, volume, pan = 0) {
  if (volume < 0.001) return;
  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(pan, time);
  panner.connect(ctx.destination);

  if (soundKey === "hat") {
    const len = Math.floor(ctx.sampleRate * 0.045);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 6000;
    const g = ctx.createGain();
    src.connect(f); f.connect(g); g.connect(panner);
    g.gain.setValueAtTime(volume * 0.7, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.04);
    src.start(time); return;
  }
  const C = { click:["square",900,.065], beep:["sine",660,.14], wood:["sine",280,.055], clave:["sine",1500,.042], rim:["triangle",420,.038] };
  const [type, freq, decay] = C[soundKey] ?? C.click;
  const osc = ctx.createOscillator(); const g = ctx.createGain();
  osc.connect(g); g.connect(panner);
  osc.type = type; osc.frequency.setValueAtTime(freq, time);
  g.gain.setValueAtTime(0, time);
  g.gain.linearRampToValueAtTime(volume * 0.85, time + 0.004);
  g.gain.exponentialRampToValueAtTime(0.001, time + decay);
  osc.start(time); osc.stop(time + decay + 0.01);
}

// ─── number select ────────────────────────────────────────────────────────────
// Reemplaza las grillas de botones numéricos. Con 20 valores la grilla ocupaba
// dos filas y empujaba el panel de práctica fuera de la pantalla; un <select>
// es un solo control, se elige escribiendo la cifra con el teclado y no admite
// valores inválidos.
// Nombre del grupo irregular que se forma al partir el pulso en N partes. El
// denominador del compás solo admite potencias de 2 —redonda, blanca, negra,
// corchea, semicorchea—, así que los quintillos y los sietesillos no pueden
// vivir ahí: son una subdivisión del pulso, y es acá donde se eligen.
const NOMBRE_SUBDIV = {
  1:"sin subdividir", 2:"dosillo", 3:"tresillo", 4:"cuatrillo", 5:"quintillo",
  6:"seisillo", 7:"sietesillo", 8:"ochillo", 9:"nuevesillo", 10:"diecisillo",
};
const nombreSubdiv = (n) => NOMBRE_SUBDIV[n] ?? `${n} partes`;

const DEFAULT_A = { bpm:120, baseBpm:120, timeSig:"4/4", volume:0.7, muted:false, beat:-1, lastBeat:-1, subTick:-1, strongSound:"click", weakSound:"beep",  subdivision:1, accentGroups:null, subAccents:null };
const DEFAULT_B = { bpm:90,  baseBpm:90,  timeSig:"4/4", volume:0.7, muted:false, beat:-1, lastBeat:-1, subTick:-1, strongSound:"click", weakSound:"wood",  subdivision:1, accentGroups:null, subAccents:null };

// remember the last configuration between sessions — only stable settings
// (bpm, sounds, mode params), never live playback state (beat/subTick/running)
const savedSettings = loadSettings();

// El compás de una voz cuando no manda la secuencia.
const compasDelModo = (voz, { mode = "metrica", relBase = 4, relDeriv = 4, polyBeatsA = 4, polyBeatsB = 4 }) => {
  if (mode === "libre") return "1/4";
  const [a, b] = mode === "polimetria" ? [polyBeatsA, polyBeatsB] : [relBase, relDeriv];
  return `${voz === "A" ? a : b}/4`;
};

// ─── main ─────────────────────────────────────────────────────────────────────
export default function DualMetronome() {
  // mode — polimetría is the primary / default mode
  const [mode, setMode] = useState(savedSettings.mode ?? "metrica");
  const modeRef = useRef(savedSettings.mode ?? "metrica");

  // polimetría params + refs (refs updated synchronously so restartNow can read them)
  const [relBase,    setRelBase]    = useState(savedSettings.relBase ?? 4);
  const [relDeriv,   setRelDeriv]   = useState(savedSettings.relDeriv ?? 4);
  const [relBpmBase, setRelBpmBase] = useState(savedSettings.relBpmBase ?? 90);
  const relBaseRef  = useRef(savedSettings.relBase ?? 4);
  const relDerivRef = useRef(savedSettings.relDeriv ?? 4);

  // polimetría (tercer modo) params
  const [polyBpm,    setPolyBpm]    = useState(savedSettings.polyBpm ?? 90);
  const [polyBeatsA, setPolyBeatsA] = useState(savedSettings.polyBeatsA ?? 4);
  const [polyBeatsB, setPolyBeatsB] = useState(savedSettings.polyBeatsB ?? 4);
  const polyBpmRef    = useRef(savedSettings.polyBpm ?? 90);
  const polyBeatsARef = useRef(savedSettings.polyBeatsA ?? 4);
  const polyBeatsBRef = useRef(savedSettings.polyBeatsB ?? 4);

  // shared audio state
  const [runningA, setRunningA] = useState(false);
  const [runningB, setRunningB] = useState(false);
  // metA/metB start already aligned with the default polimetría params
  // (relBase=4, relDeriv=5, relBpmBase=90) so the visualizer's ring counts
  // and MCM match the "5:4" label from the very first render — unless a
  // saved session overrides bpm/timeSig/sounds/subdivision/volume/muted
  const [metA, setMetA] = useState(() => ({ ...DEFAULT_A, bpm:90, baseBpm:90, ...savedSettings.metA, timeSig: compasDelModo("A", savedSettings) }));
  const [metB, setMetB] = useState(() => ({ ...DEFAULT_B, bpm:90, baseBpm:90, ...savedSettings.metB, timeSig: compasDelModo("B", savedSettings) }));
  const [measuresA, setMeasuresA] = useState(0);
  const [measuresB, setMeasuresB] = useState(0);
  const [flashOn, setFlashOn] = useState(false);
  const [vizStyle, setVizStyle] = useState("collar"); // "collar" | "aros" | "arbol"
  const [circleFullscreen, setCircleFullscreen] = useState(false);
  const [audioError, setAudioError] = useState(null);

  // real, beat-synced pulse counters (never a wall-clock timer) — feed the
  // POLY/LIBRE cycle countdowns and the sync ring in CircularVisualizer
  const [pulseCountA, setPulseCountA] = useState(0);
  const [practica, setPractica] = useState(null); // segundos que faltan, o null
  const [panel, setPanel] = useState(null); // "practica" | "secuencia" | "sonidoA" | "sonidoB"
  const [vib, setVib] = useState(savedSettings.vib ?? true); // vibrar en el tiempo 1
  // ── secuencia de compases ──────────────────────────────────────────────────
  // seqRef con la lista cuando está encendida, null cuando no: el scheduler
  // decide con eso y no necesita mirar más estado.
  // Una secuencia por voz, con su propia lista y su propio encendido. La doble
  // solo tiene sentido en DUAL TEMPO, el único modo con BPM independientes; en
  // SINC y POLY la interfaz ofrece nada más la de A.
  // Migración: lo guardado por la versión de una sola secuencia (`seqSteps`)
  // entra como la de A.
  const [seqStepsA, setSeqStepsA] = useState(() => normalizeSequence(savedSettings.seqStepsA ?? savedSettings.seqSteps ?? DEFAULT_SEQUENCE));
  const [seqStepsB, setSeqStepsB] = useState(() => normalizeSequence(savedSettings.seqStepsB ?? DEFAULT_SEQUENCE));
  const [seqOnA, setSeqOnA] = useState(false);
  const [seqOnB, setSeqOnB] = useState(false);
  // Los acentos propios de cada voz: la secuencia escribe los suyos encima
  // mientras suena, y al apagarla hay que devolver estos.
  const [propiosA, setPropiosA] = useState(null);
  const [propiosB, setPropiosB] = useState(null);
  // secuencias guardadas con nombre
  const [seqPresets, setSeqPresets] = useState(() => normalizePresets(savedSettings.seqPresets));
  const handleSavePreset   = useCallback((n, st) => setSeqPresets((l) => savePreset(l, n, st)), []);
  const handleDeletePreset = useCallback((n) => setSeqPresets((l) => deletePreset(l, n)), []);
  const [seqPosA, setSeqPosA] = useState(null); // { stepIdx, measureInStep } en vivo
  const [seqPosB, setSeqPosB] = useState(null);
  const seqRefA = useRef(null), seqRefB = useRef(null);
  const seqStepsRefA = useRef(seqStepsA), seqStepsRefB = useRef(seqStepsB);
  useEffect(() => {
    seqStepsRefA.current = seqStepsA;
    if (seqRefA.current) seqRefA.current = seqStepsA; // editar en vivo, sin parar
  }, [seqStepsA]);
  useEffect(() => {
    seqStepsRefB.current = seqStepsB;
    if (seqRefB.current) seqRefB.current = seqStepsB;
  }, [seqStepsB]);
  // destello del número de BPM cuando la práctica progresiva sube el tempo
  const [bpmFlash, setBpmFlash] = useState(false);
  const bpmFlashRef = useRef(null);
  useEffect(() => () => clearTimeout(bpmFlashRef.current), []);

  // audio refs — the scheduler reads exclusively from these, never from state
  // Cada voz anota acá los pulsos que ya agendó. El visualizador los lee con
  // ctx.currentTime, el mismo reloj que suena, así que la imagen no se puede
  // despegar del audio: no hay dos relojes, hay uno.
  const pulsosA = useRef(crearBuffer()), pulsosB = useRef(crearBuffer());

  const ctxRef     = useRef(null);
  const schedRef   = useRef(null);
  const sessionRef = useRef(0); // incremented on every hardStop — invalidates pending setTimeouts
  const runARef  = useRef(false);
  const runBRef  = useRef(false);
  const nextARef = useRef(0);
  const nextBRef = useRef(0);
  const tickARef = useRef(0);
  const tickBRef = useRef(0);
  const metARef  = useRef(metA);
  const metBRef  = useRef(metB);
  // keep metRefs in sync with state (for non-restart param changes like volume/mute)
  useEffect(() => { metARef.current = metA; }, [metA]);
  useEffect(() => { metBRef.current = metB; }, [metB]);
  useEffect(() => () => { clearInterval(schedRef.current); ctxRef.current?.close(); }, []);

  // ── scheduler ──────────────────────────────────────────────────────────────
  const scheduleBeats = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx || ctx.state === "closed") return;
    const ahead = ctx.currentTime + LOOKAHEAD;

    const sched = (runRef, otherRef, metRef, nextRef, tickRef, setMeasures, setMet, fixedPan, seqRef, setSeqPos, pulsos) => {
      if (!runRef.current) return;
      const sid = sessionRef.current; // snapshot — callbacks discard themselves if session changed
      const { bpm, timeSig, volume, muted, strongSound, weakSound, subdivision, accentGroups, subAccents } = metRef.current;
      // center if the other metronome is muted or not running
      const otherSilent = !otherRef.current || otherRef.current.muted;
      const pan = otherSilent ? 0 : fixedPan;
      const total     = beatsPerMeasure(timeSig);
      const accentIdx = accentSet(effectiveGroups(accentGroups, total));
      // agrupación interna del pulso: deja estudiar un 21 como 3+3+3+3+3+3+3
      const subAccentIdx = accentSet(effectiveGroups(subAccents, subdivision));
      const subInt = (60 / bpm) / subdivision;
      // SECUENCIA: el compás cambia paso a paso, así que el largo del ciclo y el
      // paso de tiempo no se calculan una vez, se preguntan pulso por pulso. El
      // 1 del compás nuevo cae donde tenía que caer porque el avance lo da el
      // propio pulso (`seconds`), no un intervalo fijo de arriba.
      const seq = seqRef?.current;
      while (seq && nextRef.current < ahead) {
        const info = pulseAt(tickRef.current, seq, bpm);
        const t = nextRef.current;
        const first = info.pulseInMeasure === 0;
        if (!muted && !info.muted && t > ctx.currentTime - TARDE) {
          if (first)                       synthClick(ctx, t, strongSound, volume, pan);
          else if (info.accent === "group") synthClick(ctx, t, strongSound, volume * SUB_ACCENT_LEVEL, pan);
          else                             synthClick(ctx, t, weakSound,   volume, pan);
          // Las partes de adentro del pulso: el tresillo, el quintillo o el
          // sietesillo del paso. Suenan un escalón por debajo, igual que las
          // subdivisiones fuera de la secuencia, y caen repartiendo el pulso en
          // partes iguales, así que el 1 del compás nunca se corre.
          const partes = info.sub || 1;
          if (partes > 1) {
            const dentro = info.seconds / partes;
            for (let k = 1; k < partes; k++) {
              synthClick(ctx, t + k * dentro, weakSound, volume * SUB_LEVEL, pan);
            }
          }
        }
        // el dibujo lee de acá, con el mismo reloj que suena
        anotarPulso(pulsos, { t, idx: info.pulseInMeasure, total: info.num,
          mudo: info.muted, acento: first ? "fuerte" : info.accent === "group" ? "grupo" : "normal",
          paso: info.seconds, groups: info.groups });
        const delay = Math.max(0, (t - ctx.currentTime) * 1000);
        const cb = info.pulseInMeasure, sig = `${info.num}/${info.den}`, grp = info.groups;
        const pos = { stepIdx: info.stepIdx, measureInStep: info.measureInStep };
        const bar = info.measureInCycle + 1;
        setTimeout(() => {
          if (sessionRef.current !== sid) return;
          // el compás y sus acentos se escriben en el estado: así las luces, el
          // visualizador y el editor de ACENTOS siguen al paso que suena sin
          // saber nada de la secuencia, y no hace falta un segundo editor
          setMet((p) => ({ ...p, timeSig: sig, accentGroups: grp, beat: cb, lastBeat: cb }));
          if (first) { setMeasures(bar); setSeqPos(pos); }
          setTimeout(() => { if (sessionRef.current !== sid) return; setMet((p) => ({ ...p, beat: -1 })); }, 75);
        }, delay);
        nextRef.current += info.seconds;
        tickRef.current++;
      }
      if (seq) return;
      while (nextRef.current < ahead) {
        const tick    = tickRef.current;
        const subIdx  = tick % subdivision;
        const beatIdx = Math.floor(tick / subdivision) % total;
        const isMain  = subIdx === 0;
        const isAcc   = isMain && accentIdx.has(beatIdx);
        const isSubAcc = !isMain && subAccentIdx.has(subIdx);
        const t       = nextRef.current;
        // Cuatro niveles, no dos: el pulso acentuado abre compás, el pulso
        // normal marca el tiempo, y las subdivisiones quedan por debajo — con
        // las que abren grupo un escalón arriba del resto. Antes el pulso y su
        // subdivisión sonaban idénticos y no se distinguía uno de otro.
        if (!muted && t > ctx.currentTime - TARDE) {
          if (isAcc)         synthClick(ctx, t, strongSound, volume, pan);
          else if (isMain)   synthClick(ctx, t, weakSound,   volume, pan);
          else if (isSubAcc) synthClick(ctx, t, weakSound,   volume * SUB_ACCENT_LEVEL, pan);
          else               synthClick(ctx, t, weakSound,   volume * SUB_LEVEL, pan);
        }
        if (isMain) {
          anotarPulso(pulsos, { t, idx: beatIdx, total,
            acento: isAcc ? "fuerte" : "normal", paso: subInt * subdivision, groups: accentGroups });
        }
        if (isAcc) {
          const bar   = Math.floor(tick / (subdivision * total)) + 1;
          const delay = Math.max(0, (t - ctx.currentTime) * 1000);
          setTimeout(() => { if (sessionRef.current !== sid) return; setMeasures(bar); }, delay);
        }
        if (isMain) {
          const cb    = beatIdx;
          const delay = Math.max(0, (t - ctx.currentTime) * 1000);
          setTimeout(() => {
            if (sessionRef.current !== sid) return;
            setMet((p) => ({ ...p, beat: cb, lastBeat: cb }));
            setTimeout(() => { if (sessionRef.current !== sid) return; setMet((p) => ({ ...p, beat: -1 })); }, 75);
          }, delay);
        }
        // subTick fires on every subdivision tick (used by the FIGURAS dot
        // ring in Dual Libre to visualize corchea/tresillo/etc. patterns)
        {
          const sb    = subIdx;
          const delay = Math.max(0, (t - ctx.currentTime) * 1000);
          setTimeout(() => {
            if (sessionRef.current !== sid) return;
            setMet((p) => ({ ...p, subTick: sb }));
            setTimeout(() => { if (sessionRef.current !== sid) return; setMet((p) => ({ ...p, subTick: -1 })); }, 60);
          }, delay);
        }
        nextRef.current += subInt;
        tickRef.current++;
      }
    };
    // cada voz con su propia secuencia; la que tenga seqRef en null sigue con
    // el compás del modo, como siempre
    sched(runARef, metBRef, metARef, nextARef, tickARef, setMeasuresA, setMetA, -1, seqRefA, setSeqPosA, pulsosA.current);
    sched(runBRef, metARef, metBRef, nextBRef, tickBRef, setMeasuresB, setMetB, +1, seqRefB, setSeqPosB, pulsosB.current);
  }, []);

  // centralized AudioContext creation — some browsers (old Safari, strict
  // autoplay policies, no audio hardware) throw here instead of failing
  // silently later, so surface it to the user instead of a dead click
  const createCtx = () => {
    try {
      return new AudioContext();
    } catch {
      setAudioError("No se pudo iniciar el audio en este navegador. Revisa los permisos de sonido o prueba con otro navegador.");
      return null;
    }
  };

  // ── restartNow ─────────────────────────────────────────────────────────────
  // Call AFTER writing new values into metARef / metBRef.
  // Immediately stops the current scheduler and restarts it from beat 0,
  // guaranteeing that both metronomes are in sync with no phase drift.
  const restartNow = useCallback(() => {
    sessionRef.current++;
    const wasA = runARef.current, wasB = runBRef.current;
    clearInterval(schedRef.current); schedRef.current = null;
    ctxRef.current?.close(); ctxRef.current = null;
    runARef.current = false; runBRef.current = false;
    if (!wasA && !wasB) return; // nothing was playing, nothing to restart
    limpiarBuffer(pulsosA.current); limpiarBuffer(pulsosB.current);
    setPulseCountA(0); // params changed mid-flight — cycle starts over
    const ctx = createCtx(); ctxRef.current = ctx;
    if (!ctx) return;
    const t0  = ctx.currentTime + 0.05;
    if (wasA) { nextARef.current = t0; tickARef.current = 0; runARef.current = true; }
    if (wasB) { nextBRef.current = t0; tickBRef.current = 0; runBRef.current = true; }
    setRunningA(wasA); setRunningB(wasB);
    setMeasuresA(0); setMeasuresB(0);
    scheduleBeats(); schedRef.current = setInterval(scheduleBeats, 25);
  }, [scheduleBeats]);

  // ── rescaleGrid ────────────────────────────────────────────────────────────
  // Cambio de tempo SIN reinicio. En vez de rehacer la grilla desde cero,
  // reescala lo que todavía no salió al audio.
  //
  // El scheduler avanza nextRef DESPUÉS de agendar cada tick, así que al salir
  // del bucle nextRef apunta siempre al próximo tick no agendado. Por eso se lo
  // puede mover sin pisar nada que ya esté sonando.
  //
  // Con T = ahora + LOOKAHEAD (más allá del horizonte ya agendado), todo lo que
  // viene después se mapea con t -> T + (t - T) * r. Como T es el mismo para A
  // y para B, y el intervalo se recalcula solo desde metRef.bpm en cada pasada,
  // el resultado es un mapeo lineal del eje temporal: TODA coincidencia de la
  // polirritmia se conserva exacta. Una voz cuyo BPM no cambió da r = 1 y queda
  // intacta.
  //
  // Llamar DESPUÉS de escribir el bpm nuevo en metARef/metBRef, pasando los
  // bpm viejos.
  const rescaleGrid = useCallback((oldBpmA, oldBpmB) => {
    const ctx = ctxRef.current;
    if (!ctx || ctx.state === "closed") return;
    if (!runARef.current && !runBRef.current) return;
    const T = ctx.currentTime + LOOKAHEAD;
    const newA = metARef.current.bpm, newB = metBRef.current.bpm;
    if (runARef.current && oldBpmA > 0 && newA > 0)
      nextARef.current = T + (nextARef.current - T) * (oldBpmA / newA);
    if (runBRef.current && oldBpmB > 0 && newB > 0)
      nextBRef.current = T + (nextBRef.current - T) * (oldBpmB / newB);
  }, []);

  // Aplica un cambio de tempo y nada más. Cualquier cambio de compás o de
  // subdivisión NO puede pasar por aquí: ahí el factor deja de ser común a las
  // dos voces y el reescalado dejaría de ser lineal. Eso va por restartNow().
  const applyTempo = useCallback((bpmA, bpmB) => {
    const oldA = metARef.current.bpm, oldB = metBRef.current.bpm;
    if (bpmA != null) { metARef.current = { ...metARef.current, bpm: bpmA }; setMetA((p) => ({ ...p, bpm: bpmA })); }
    if (bpmB != null) { metBRef.current = { ...metBRef.current, bpm: bpmB }; setMetB((p) => ({ ...p, bpm: bpmB })); }
    rescaleGrid(oldA, oldB);
  }, [rescaleGrid]);

  // ── engine ─────────────────────────────────────────────────────────────────
  const ensureCtx = () => {
    if (!ctxRef.current || ctxRef.current.state === "closed") ctxRef.current = createCtx();
    return ctxRef.current;
  };
  const hardStop = useCallback(() => {
    sessionRef.current++;
    runARef.current = false; runBRef.current = false;
    clearInterval(schedRef.current); schedRef.current = null;
    ctxRef.current?.close(); ctxRef.current = null;
    setRunningA(false); setRunningB(false);
    limpiarBuffer(pulsosA.current); limpiarBuffer(pulsosB.current);
    setMetA((p) => ({ ...p, beat:-1 })); setMetB((p) => ({ ...p, beat:-1 }));
    setMeasuresA(0); setMeasuresB(0);
    setPulseCountA(0);
  }, []);

  // Real, beat-synced pulse counters — increment exactly once per actual
  // audio pulse (subTick hits 0 on every main tick, in every mode), never on
  // a wall-clock timer. Both POLY's cycle countdown and LIBRE's phase
  // countdown are derived from these, so what's on screen always matches
  // what's actually sounding.
  useEffect(() => {
    if (!(mode === "libre" || mode === "polimetria") || !runningA) return;
    if (metA.subTick !== 0) return;
    // El setState va en un callback: llamarlo derecho en el cuerpo del efecto
    // encadena renders, y era uno de los cuatro errores viejos del lint.
    const id = setTimeout(() => setPulseCountA((n) => n + 1), 0);
    return () => clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metA.subTick]);

  const startDual = useCallback(() => {
    // defensive: never stack a second scheduler/context on top of a live one
    clearInterval(schedRef.current); schedRef.current = null;
    ctxRef.current?.close();
    limpiarBuffer(pulsosA.current); limpiarBuffer(pulsosB.current);
    setPulseCountA(0); // fresh cycle
    const ctx = createCtx(); ctxRef.current = ctx;
    if (!ctx) return;
    const t0  = ctx.currentTime + 0.1;
    nextARef.current = t0; nextBRef.current = t0;
    tickARef.current = 0;  tickBRef.current = 0;
    setMeasuresA(0); setMeasuresB(0);
    runARef.current = true; runBRef.current = true;
    setRunningA(true); setRunningB(true);
    scheduleBeats(); schedRef.current = setInterval(scheduleBeats, 25);
  }, [scheduleBeats]);

  // ── individual toggles (DUAL LIBRE only) ──────────────────────────────────
  const toggleA = () => {
    if (modeRef.current !== "libre") return;
    if (runARef.current) {
      runARef.current = false; setRunningA(false); setMetA((p) => ({ ...p, beat:-1 }));
      if (!runBRef.current) { clearInterval(schedRef.current); schedRef.current = null; ctxRef.current?.close(); ctxRef.current = null; }
    } else {
      const ctx = ensureCtx();
      nextARef.current = ctx.currentTime + 0.1; tickARef.current = 0; setMeasuresA(0);
      runARef.current = true; setRunningA(true);
      if (!schedRef.current) { scheduleBeats(); schedRef.current = setInterval(scheduleBeats, 25); }
    }
  };
  const toggleB = () => {
    if (modeRef.current !== "libre") return;
    if (runBRef.current) {
      runBRef.current = false; setRunningB(false); setMetB((p) => ({ ...p, beat:-1 }));
      if (!runARef.current) { clearInterval(schedRef.current); schedRef.current = null; ctxRef.current?.close(); ctxRef.current = null; }
    } else {
      const ctx = ensureCtx();
      nextBRef.current = ctx.currentTime + 0.1; tickBRef.current = 0; setMeasuresB(0);
      runBRef.current = true; setRunningB(true);
      if (!schedRef.current) { scheduleBeats(); schedRef.current = setInterval(scheduleBeats, 25); }
    }
  };
  // con una sola voz sonando también detiene
  const toggleDual = () => { if (runARef.current || runBRef.current) hardStop(); else startDual(); };

  // ── pantalla encendida mientras suena ───────────────────────────────────────
  // En el celular se apagaba en plena práctica. El sistema suelta el permiso al
  // cambiar de pestaña, así que se vuelve a pedir al regresar.
  const sonando = runningA || runningB;
  useEffect(() => {
    if (!sonando || !navigator.wakeLock) return;
    let lock = null, vivo = true;
    const pedir = async () => {
      if (document.hidden) return;
      try {
        const l = await navigator.wakeLock.request("screen");
        if (vivo) lock = l; else l.release();
      } catch { /* batería baja o sin permiso: sigue sin esto */ }
    };
    pedir();
    document.addEventListener("visibilitychange", pedir);
    return () => { vivo = false; document.removeEventListener("visibilitychange", pedir); lock?.release(); };
  }, [sonando]);

  // ── keyboard shortcuts: Space / Enter = INICIAR/DETENER ────────────────────
  const toggleDualRef = useRef(toggleDual);
  useEffect(() => { toggleDualRef.current = toggleDual; });
  useEffect(() => {
    const h = (e) => {
      const el = e.target, t = el.tagName;
      if (t === "SELECT" || t === "TEXTAREA" || (t === "INPUT" && el.type !== "range")) return;
      // Enter sobre un botón activa ese botón; Espacio siempre es el transporte
      const enter = (e.code === "Enter" || e.code === "NumpadEnter") && t !== "BUTTON";
      if (e.code !== "Space" && !enter) return;
      e.preventDefault();
      if (!e.repeat) toggleDualRef.current(); // mantenida no arranca y para sin fin
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // ── polimetría param handlers ──────────────────────────────────────────────
  // Solo cambia el tempo: continuo, sin reinicio. A y B se escalan por el mismo
  // factor, así que la relación A:B queda intacta.
  const applyPoliTempo = useCallback((bpmBase) => {
    applyTempo(
      bpmBase,
      derivedBpm(bpmBase, relBaseRef.current, relDerivRef.current),
    );
  }, [applyTempo]);

  // Cambia el compás: en ese caso sí hay que rehacer la grilla desde cero.
  const applyPoliParams = useCallback((bpmBase, base, deriv) => {
    const eff  = bpmBase;
    const bpmB = derivedBpm(bpmBase, base, deriv);
    // subdivision:1 — las FIGURAS de Dual Libre no aplican en este modo
    metARef.current = { ...metARef.current, bpm: eff,  timeSig: `${base}/4`,  subdivision:1 };
    metBRef.current = { ...metBRef.current, bpm: bpmB, timeSig: `${deriv}/4`, subdivision:1 };
    setMetA((p) => ({ ...p, bpm: eff,  timeSig: `${base}/4`,  subdivision:1 }));
    setMetB((p) => ({ ...p, bpm: bpmB, timeSig: `${deriv}/4`, subdivision:1 }));
    restartNow();
  }, [restartNow]);

  const handleRelBpmBase = useCallback((v) => {
    setRelBpmBase(v);
    applyPoliTempo(v);
  }, [applyPoliTempo]);

  const handleRelBase = useCallback((v) => {
    setRelBase(v); relBaseRef.current = v;
    applyPoliParams(relBpmBase, v, relDerivRef.current);
  // relBpmBase captured at call time; applyPoliParams is stable
   
  }, [applyPoliParams, relBpmBase]);

  const handleRelDeriv = useCallback((v) => {
    setRelDeriv(v); relDerivRef.current = v;
    applyPoliParams(relBpmBase, relBaseRef.current, v);
   
  }, [applyPoliParams, relBpmBase]);

  // ── polimetría handlers ────────────────────────────────────────────────────
  const applyPolyParams = useCallback((bpm, beatsA, beatsB) => {
    polyBpmRef.current = bpm; polyBeatsARef.current = beatsA; polyBeatsBRef.current = beatsB;
    const eff = bpm;
    metARef.current = { ...metARef.current, bpm: eff, timeSig: `${beatsA}/4`, subdivision:1 };
    metBRef.current = { ...metBRef.current, bpm: eff, timeSig: `${beatsB}/4`, subdivision:1 };
    setMetA((p) => ({ ...p, bpm: eff, timeSig: `${beatsA}/4`, subdivision:1 }));
    setMetB((p) => ({ ...p, bpm: eff, timeSig: `${beatsB}/4`, subdivision:1 }));
    restartNow();
  }, [restartNow]);

  // Solo el tempo: continuo, sin reinicio. Los dos lados comparten BPM, así que
  // se escalan por el mismo factor y el ciclo de coincidencia no se altera.
  const handlePolyBpm = useCallback((v) => {
    setPolyBpm(v); polyBpmRef.current = v;
    applyTempo(v, v);
  }, [applyTempo]);

  const handlePolyBeatsA = useCallback((v) => {
    setPolyBeatsA(v); polyBeatsARef.current = v;
    applyPolyParams(polyBpmRef.current, v, polyBeatsBRef.current);
  }, [applyPolyParams]);

  const handlePolyBeatsB = useCallback((v) => {
    setPolyBeatsB(v); polyBeatsBRef.current = v;
    applyPolyParams(polyBpmRef.current, polyBeatsARef.current, v);
  }, [applyPolyParams]);

  // ── dual libre param handlers ──────────────────────────────────────────────
  // Tres caminos: compás o subdivisión reinician la grilla; el BPM se aplica de
  // forma continua; sonido, volumen y acentos los toma el scheduler en la
  // próxima pasada sin tocar nada.
  const changeMetA = useCallback((patch) => {
    const structural = Object.keys(patch).some((k) => NEEDS_RESTART.has(k));
    const oldBpm = metARef.current.bpm;
    metARef.current = { ...metARef.current, ...patch };
    setMetA((p) => ({ ...p, ...patch }));
    if (!runARef.current) return;
    if (structural) restartNow();
    else if (patch.bpm != null) rescaleGrid(oldBpm, metBRef.current.bpm);
  }, [restartNow, rescaleGrid]);

  const changeMetB = useCallback((patch) => {
    const structural = Object.keys(patch).some((k) => NEEDS_RESTART.has(k));
    const oldBpm = metBRef.current.bpm;
    metBRef.current = { ...metBRef.current, ...patch };
    setMetB((p) => ({ ...p, ...patch }));
    if (!runBRef.current) return;
    if (structural) restartNow();
    else if (patch.bpm != null) rescaleGrid(metARef.current.bpm, oldBpm);
  }, [restartNow, rescaleGrid]);

  // ── mode switch ────────────────────────────────────────────────────────────
  // Devuelve a la voz su compás y sus acentos al apagar la secuencia.
  const soltarSecuencia = useCallback((voz) => {
    const [ref, setMet, propios] = voz === "A" ? [metARef, setMetA, propiosA] : [metBRef, setMetB, propiosB];
    const suyo = {
      timeSig: compasDelModo(voz, { mode: modeRef.current, relBase: relBaseRef.current, relDeriv: relDerivRef.current,
                                    polyBeatsA: polyBeatsARef.current, polyBeatsB: polyBeatsBRef.current }),
      accentGroups: propios,
    };
    ref.current = { ...ref.current, ...suyo };
    setMet((p) => ({ ...p, ...suyo }));
  }, [propiosA, propiosB]);

  const handleModeChange = useCallback((newMode) => {
    hardStop();
    if (seqRefA.current) soltarSecuencia("A");
    if (seqRefB.current) soltarSecuencia("B");
    // El compás de A tiene un solo autor a la vez. Mientras la secuencia está
    // encendida manda ella; al cambiar de modo, manda el modo, así que la
    // secuencia se apaga en vez de quedar los dos escribiendo el mismo dato.
    seqRefA.current = null; seqRefB.current = null;
    setSeqOnA(false); setSeqOnB(false);
    setSeqPosA(null);
    setSeqPosB(null);
    setMode(newMode); modeRef.current = newMode;
    if (newMode === "metrica") {
      const bpmB = derivedBpm(relBpmBase, relBaseRef.current, relDerivRef.current);
      metARef.current = { ...metARef.current, bpm: relBpmBase, timeSig: `${relBaseRef.current}/4`,  subdivision:1 };
      metBRef.current = { ...metBRef.current, bpm: bpmB,       timeSig: `${relDerivRef.current}/4`, subdivision:1 };
      setMetA((p) => ({ ...p, bpm: relBpmBase, timeSig: `${relBaseRef.current}/4`,  subdivision:1 }));
      setMetB((p) => ({ ...p, bpm: bpmB,       timeSig: `${relDerivRef.current}/4`, subdivision:1 }));
    } else if (newMode === "polimetria") {
      const bpm = polyBpmRef.current;
      metARef.current = { ...metARef.current, bpm, timeSig: `${polyBeatsARef.current}/4`, subdivision:1 };
      metBRef.current = { ...metBRef.current, bpm, timeSig: `${polyBeatsBRef.current}/4`, subdivision:1 };
      setMetA((p) => ({ ...p, bpm, timeSig: `${polyBeatsARef.current}/4`, subdivision:1 }));
      setMetB((p) => ({ ...p, bpm, timeSig: `${polyBeatsBRef.current}/4`, subdivision:1 }));
    } else {
      // Dual Libre has no "compás" concept anymore — fix timeSig to a single
      // beat per measure so the shared circular visualizer stays consistent.
      metARef.current = { ...metARef.current, timeSig: "1/4" };
      metBRef.current = { ...metBRef.current, timeSig: "1/4" };
      setMetA((p) => ({ ...p, timeSig: "1/4" }));
      setMetB((p) => ({ ...p, timeSig: "1/4" }));
    }
   
  }, [hardStop, relBpmBase, soltarSecuencia]);

  // ── progressive practice bpm handler ──────────────────────────────────────
  // Cada incremento pasa por el camino continuo, en los tres modos: nunca se
  // corta el audio ni se vuelve al pulso 1. Mueve A y B con el mismo factor,
  // así que el anillo de coincidencia también sigue exacto.
  const handlePracticeBpm = useCallback((bpm) => {
    if (modeRef.current === "metrica") {
      setRelBpmBase(bpm);
      applyPoliTempo(bpm);
    } else if (modeRef.current === "polimetria") {
      setPolyBpm(bpm); polyBpmRef.current = bpm;
      applyTempo(bpm, bpm);
    } else {
      // A va al tempo pedido y B la acompaña en la misma proporción. Si la más
      // rápida pasaría de 600, se frenan las dos: la relación no se rompe.
      const a = metARef.current.bpm, b = metBRef.current.bpm;
      const k = Math.min(bpm / a, 600 / Math.max(a, b));
      applyTempo(a * k, b * k);
    }
    // Sin señal, el cambio es tan suave que no se distingue de haberse apurado
    // uno mismo. El destello dice "fue el metrónomo".
    setBpmFlash(true);
    clearTimeout(bpmFlashRef.current);
    bpmFlashRef.current = setTimeout(() => setBpmFlash(false), 260);
  }, [applyPoliTempo, applyTempo]);

  const handlePracticeActivate = useCallback(() => {
    if (!runARef.current || !runBRef.current) startDual();
  }, [startDual]);

  // ── secuencia: encender / apagar ───────────────────────────────────────────
  // Siempre reinicia desde el paso 1: una secuencia que arranca a mitad de
  // compás no sirve para practicar.
  const handleSeqToggleA = useCallback(() => {
    const next = !seqRefA.current;
    if (next) setPropiosA(metARef.current.accentGroups);
    else soltarSecuencia("A");
    seqRefA.current = next ? seqStepsRefA.current : null;
    setSeqOnA(next);
    setSeqPosA(null);
    if (next && (!runARef.current || !runBRef.current)) startDual();
    else restartNow();
  }, [startDual, restartNow, soltarSecuencia]);

  const handleSeqToggleB = useCallback(() => {
    const next = !seqRefB.current;
    if (next) setPropiosB(metBRef.current.accentGroups);
    else soltarSecuencia("B");
    seqRefB.current = next ? seqStepsRefB.current : null;
    setSeqOnB(next);
    setSeqPosB(null);
    if (next && (!runARef.current || !runBRef.current)) startDual();
    else restartNow();
  }, [startDual, restartNow, soltarSecuencia]);

  // ── persist settings ────────────────────────────────────────────────────────
  // only stable config, never live playback state — so this can't fire on
  // every beat tick, only when the user actually changes a setting
  const settingsSnapshot = useMemo(() => ({
    mode, relBase, relDeriv, relBpmBase, polyBpm, polyBeatsA, polyBeatsB, seqStepsA, seqStepsB, seqPresets, vib,
    metA: { bpm:metA.bpm, baseBpm:metA.baseBpm, timeSig:metA.timeSig, subdivision:metA.subdivision, strongSound:metA.strongSound, weakSound:metA.weakSound, volume:metA.volume, muted:metA.muted, accentGroups: seqOnA ? propiosA : metA.accentGroups, subAccents:metA.subAccents },
    metB: { bpm:metB.bpm, baseBpm:metB.baseBpm, timeSig:metB.timeSig, subdivision:metB.subdivision, strongSound:metB.strongSound, weakSound:metB.weakSound, volume:metB.volume, muted:metB.muted, accentGroups: seqOnB ? propiosB : metB.accentGroups, subAccents:metB.subAccents },
   
  }), [mode, relBase, relDeriv, relBpmBase, polyBpm, polyBeatsA, polyBeatsB, seqStepsA, seqStepsB, seqPresets, vib,
    metA.bpm, metA.baseBpm, metA.timeSig, metA.subdivision, metA.strongSound, metA.weakSound, metA.volume, metA.muted, metA.accentGroups, metA.subAccents,
    metB.bpm, metB.baseBpm, metB.timeSig, metB.subdivision, metB.strongSound, metB.weakSound, metB.volume, metB.muted, metB.accentGroups, metB.subAccents, seqOnA, seqOnB, propiosA, propiosB]);
  useEffect(() => {
    saveSettings(settingsSnapshot); // best-effort — private mode or quota just skips
  }, [settingsSnapshot]);

  // ── exportar a MIDI ─────────────────────────────────────────────────────────
  // Un .mid guarda posiciones en ticks, no tiempos reales, así que lo exportado
  // cae exacto sobre la grilla del DAW. Reemplazó a la salida MIDI en vivo, que
  // no podía ser exacta porque dependía del reloj del navegador.
  // metARef/metBRef en vez de metA/metB: tienen los valores efectivos que usa el
  // scheduler y no cambian en cada pulso, así que el callback queda estable.
  const [exportFlash, setExportFlash] = useState(false);
  const handleExport = useCallback(() => {
    const { bytes, fileName } = exportForState({
      mode, relBase, relDeriv, relBpmBase, polyBpm, polyBeatsA, polyBeatsB,
      metA: metARef.current, metB: metBRef.current,
      // con la secuencia encendida, lo que se exporta es la secuencia
      seqOnA, seqStepsA, seqOnB, seqStepsB,
      seqBpmA: metARef.current.bpm, seqBpmB: metBRef.current.bpm,
    });
    downloadMidi(bytes, fileName);
    setExportFlash(true);
    setTimeout(() => setExportFlash(false), 900);
  }, [mode, relBase, relDeriv, relBpmBase, polyBpm, polyBeatsA, polyBeatsB, seqOnA, seqStepsA, seqOnB, seqStepsB]);

  // ── render ─────────────────────────────────────────────────────────────────
  const libre = mode === "libre", poly = mode === "polimetria";
  const lucesOn = flashOn && sonando;
  const solo = lucesOn || circleFullscreen;

  // Las dos voces, descritas igual en los tres modos. En DUAL TEMPO lo que se
  // cuenta es la subdivisión del pulso; en los otros, los pulsos del compás.
  const voces = [
    { voz: "a", met: metA, seqOn: seqOnA, steps: seqStepsA, pos: seqPosA, on: runningA, measures: measuresA },
    { voz: "b", met: metB, seqOn: seqOnB, steps: seqStepsB, pos: seqPosB, on: runningB, measures: measuresB },
  ].map((v) => {
    const sub = libre && !v.seqOn;
    const ring = sub ? v.met.subdivision : beatsPerMeasure(v.met.timeSig);
    const groups = sub ? v.met.subAccents : v.met.accentGroups;
    return { ...v, sub, ring, groups, acc: accentSet(effectiveGroups(groups, ring)) };
  });

  // Qué tan fácil es de oír la relación de DUAL SINC. Si un lado queda en 1 no
  // hay cruce: es el mismo pulso partido.
  const { num, den, isCoprime } = reduceRatio(relDeriv, relBase);
  const oido = mode !== "metrica" || seqOnA || relDeriv === relBase ? null
    : `${isCoprime ? "" : `= ${den}:${num} `}${num === 1 || den === 1 ? "subdivisión" : { integrable: "una figura", separable: "dos capas", textura: "textura" }[perceptualBand(relDeriv, relBase)]}`;

  const cambiar = (i, patch) => (i ? changeMetB : changeMetA)(patch);
  const ponerPulsos = (i, n) => {
    if (libre) cambiar(i, { subdivision: n });
    else if (poly) (i ? handlePolyBeatsB : handlePolyBeatsA)(n);
    else (i ? handleRelDeriv : handleRelBase)(n);
  };

  // Cuánto falta para que las dos caigan juntas: segundos con el metrónomo
  // quieto, pulsos de A mientras suena. Con secuencia, en qué compás va.
  const enSeq = voces.find((v) => v.seqOn);
  const libreCiclo = libreCycleTargets(metA.bpm, metB.bpm);
  const objetivo = poly ? polyCycleTarget(polyBeatsA, polyBeatsB) : libreCiclo.targetA;
  const seg = (s) => (s < 60 ? `${+s.toFixed(1)} s`.replace(".", ",") : fmtMMSS(Math.round(s)));
  const junta = enSeq
    ? (() => { const p = enSeq.pos, s = p && enSeq.steps[p.stepIdx]; return s ? `${s.num}/${s.den}  ${p.measureInStep + 1}/${s.measures}` : "–"; })()
    : mode === "metrica" ? seg(((relBase / gcd(relBase, relDeriv)) * 60) / relBpmBase)
    : runningA && runningB ? String(cycleRemaining(pulseCountA, objetivo))
    : poly ? String(objetivo) : seg(libreCiclo.seconds);

  // en el celular la hoja se abre debajo de la pantalla: se la trae a la vista
  useEffect(() => {
    if (panel) document.querySelector(".sheet:not([hidden])")?.scrollIntoView({ block: "nearest" });
  }, [panel]);
  const abrir = (k) => () => setPanel((p) => (p === k ? null : k));
  const puedeVibrar = "vibrate" in navigator && window.matchMedia?.("(pointer: coarse)").matches;
  const vibrar = (v) => { if (vib && puedeVibrar && !voces[v].met.muted) navigator.vibrate(v ? 30 : 60); };
  const VISTAS = ["collar", "aros", "arbol"];

  return (
    <main className={`${libre ? "libre" : ""} ${solo ? "solo" : ""} ${lucesOn ? "luces" : ""}`}>
      {audioError && (
        <div className="aviso" role="alert">
          <span>{audioError}</span>
          <button type="button" aria-label="Cerrar" onClick={() => setAudioError(null)}>×</button>
        </div>
      )}
      {lucesOn && <Luces voces={voces.map(({ voz, met, on, measures }) => ({ voz, met, measures, running: on }))} />}

      <header className="top">
        <div className="row tl">
          <Boton icono={vizStyle} nombre="Cambiar dibujo" onClick={() => setVizStyle((v) => VISTAS[(VISTAS.indexOf(v) + 1) % 3])} />
          <Boton icono="midi" nombre="Exportar a MIDI" className="no-solo" style={exportFlash ? { color: "var(--ok)" } : undefined} onClick={handleExport} />
        </div>
        <nav className="row modos" aria-label="Modo">
          {[["metrica", "sinc", "Dual Sinc"], ["libre", "tempo", "Dual Tempo"], ["polimetria", "poly", "Dual Poly"]].map(([k, icono, nombre]) => (
            <Boton key={k} icono={icono} nombre={nombre} activo={mode === k} onClick={() => { if (mode !== k) handleModeChange(k); }} />
          ))}
        </nav>
        <div className="row tr">
          <Boton icono="full" nombre="Pantalla completa" activo={circleFullscreen}
            onClick={() => { setCircleFullscreen((v) => !v); setFlashOn(false); }} />
        </div>
      </header>

      <section className="stage">
        <Lienzo ctxRef={ctxRef} pulsosA={pulsosA} pulsosB={pulsosB} voces={voces} vista={vizStyle} grilla={mode === "metrica" && !seqOnA} onUno={vibrar} />
        <div className="linea">
          <span className="g" title="Cuánto falta para que coincidan"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="12" r="6" stroke="var(--a)" /><circle cx="15" cy="12" r="6" stroke="var(--b)" /></svg>{junta}</span>
          {oido && <span title="Cómo la escucha el oído">· {oido}</span>}
          {sonando && <span title="Compases de A">· {String(measuresA).padStart(3, "0")}</span>}
          {practica != null && <span className="cuenta" title="Falta para el próximo aumento">▲ {fmtMMSS(practica)}</span>}
        </div>
      </section>

      <div className="ctl">
        <div className="card">
          {voces.map((v, i) => {
            const letra = "AB"[i], min = libre ? 1 : 2;
            return (
              <div key={v.voz} className={`voz ${v.voz}`}>
                {v.seqOn ? <span /> : <Paso icono="menos" nombre={`Un pulso menos en ${letra}`} onPaso={() => { if (v.ring > min) ponerPulsos(i, v.ring - 1); }} />}
                <div>
                  <Acentos key={v.seqOn} total={v.ring} groups={v.groups} bloqueado={v.seqOn}
                    onGroups={(g) => cambiar(i, libre ? { subAccents: g } : { accentGroups: g })} />
                  {v.sub && v.ring > 1 && <span className="nombre">{nombreSubdiv(v.ring)}</span>}
                </div>
                {v.seqOn ? <span /> : <Paso icono="mas" nombre={`Un pulso más en ${letra}`} onPaso={() => { if (v.ring < 21) ponerPulsos(i, v.ring + 1); }} />}
                <Boton icono={v.met.muted ? "mudo" : "son"} nombre={`Sonido de ${letra}`} className="sg" activo={panel === `sonido${letra}`} onClick={abrir(`sonido${letra}`)} />
              </div>
            );
          })}
          {libre ? voces.map((v, i) => (
            <FilaBpm key={v.voz} voz={v.voz} valor={v.met.bpm} sube={bpmFlash} onValor={(b) => cambiar(i, { bpm: b, baseBpm: b })}>
              <Boton icono={v.on ? "stop" : "play"} nombre={`${v.on ? "Detener" : "Reproducir"} ${"AB"[i]}`} className={`tocar ${v.on ? "on" : ""}`} onClick={i ? toggleB : toggleA} />
            </FilaBpm>
          )) : (
            <FilaBpm key={mode} valor={poly ? polyBpm : relBpmBase} sube={bpmFlash} onValor={poly ? handlePolyBpm : handleRelBpmBase}>
              {!poly && relBase !== relDeriv && <span className="otro" title="BPM de B">{String(+metB.bpm.toFixed(1)).replace(".", ",")}</span>}
            </FilaBpm>
          )}
        </div>
        <div className="trans">
          <div className="row bl">
            <Boton icono="sube" nombre="Subir tempo" className="no-solo" activo={panel === "practica" || practica != null} onClick={abrir("practica")} />
            {puedeVibrar && <Boton icono="vib" nombre="Vibrar en el tiempo 1" className="no-solo" activo={vib} onClick={() => { setVib(!vib); navigator.vibrate(vib ? 0 : 60); }} />}
          </div>
          <Boton icono={sonando ? "stop" : "play"} nombre={sonando ? "Detener" : "Iniciar"} className={`go ${sonando ? "on" : ""}`} onClick={toggleDual} />
          <div className="row br">
            <Boton icono="luz" nombre="Luces" activo={flashOn} onClick={() => { setFlashOn((v) => !v); setCircleFullscreen(false); }} />
            <Boton icono="sec" nombre="Secuencia de compases" className="no-solo" activo={panel === "secuencia" || !!enSeq} onClick={abrir("secuencia")} />
          </div>
        </div>
      </div>

      <div className="hojas">
        <PanelPractica hidden={panel !== "practica"} onBpmChange={handlePracticeBpm} onActivate={handlePracticeActivate} onStatus={setPractica} running={sonando} />
        <PanelSecuencia hidden={panel !== "secuencia"} presets={seqPresets} onSavePreset={handleSavePreset} onDeletePreset={handleDeletePreset}
          a={{ steps: seqStepsA, onSteps: setSeqStepsA, on: seqOnA, onToggle: handleSeqToggleA, pos: seqPosA }}
          b={libre ? { steps: seqStepsB, onSteps: setSeqStepsB, on: seqOnB, onToggle: handleSeqToggleB, pos: seqPosB } : null} />
        <PanelSonido voz="a" met={metA} onChange={changeMetA} hidden={panel !== "sonidoA"} />
        <PanelSonido voz="b" met={metB} onChange={changeMetB} hidden={panel !== "sonidoB"} />
      </div>
    </main>
  );
}
