// El dibujo del metrónomo, en canvas y a la resolución física de la pantalla.
// Lo que no se mueve se pinta una vez en un lienzo aparte y se copia en cada
// cuadro; el brillo sale de imágenes ya hechas, no de filtros. Por eso cuesta
// poco aunque la pantalla sea 4K.
import { gcd, accentSet, effectiveGroups } from "./phase.js";
import { BUFFER, pulsoEn, fraccionEntrePulsos, movimientoReducido } from "./motion.js";

export const VIDA = 0.7; // segundos que se ve un golpe

/**
 * Dónde está una voz en el instante `ahora`, leído del reloj del audio.
 * Con `partes` (DUAL TEMPO) el búfer guarda un pulso por tiempo y lo que se
 * dibuja es su subdivisión, así que el índice sale de repartir el pulso.
 */
export function leerVoz(buf, ahora, partes = null) {
  const p = pulsoEn(buf, ahora);
  if (!p) return null;
  const q = p.pulso;
  const ring = partes ? partes.ring : Math.max(1, q.total);
  const acc = partes ? partes.acc : accentSet(effectiveGroups(q.groups, ring));
  const parte = q.paso / ring;
  const i = Math.min(ring - 1, partes ? Math.floor(p.desde / parte + 1e-6) : q.idx);
  const golpes = [];
  for (const h of buf.items) {
    if (!h || h.mudo || h.t > ahora) continue;
    if (!partes) {
      if (ahora - h.t < VIDA && h.total === q.total)
        golpes.push({ t: h.t, i: h.idx, fuerte: h.acento !== "normal" });
      continue;
    }
    for (let k = 0; k < ring; k++) {
      const t = h.t + k * parte;
      if (t <= ahora + 1e-6 && ahora - t < VIDA) golpes.push({ t, i: k, fuerte: acc.has(k) });
    }
  }
  golpes.sort((a, b) => b.t - a.t);
  return {
    ring,
    acc,
    i,
    t: partes ? q.t + i * parte : q.t,
    suena: !q.mudo,
    uno: i === 0,
    frac: partes ? Math.min(1, p.desde / q.paso) : (i + fraccionEntrePulsos(buf, ahora)) / ring,
    ciclo: partes ? q.paso : q.paso * ring,
    sonado: buf.n <= BUFFER && buf.items[0] ? ahora - buf.items[0].t : Infinity,
    golpes: golpes.slice(0, 5),
  };
}

const V = 440,
  C = 220,
  R = [168, 114],
  RGB = ["255,107,74", "74,217,255"],
  ORO = "255,208,74",
  DARK = ["#7a2a1a", "#12586c"],
  LITE = ["#ffc4b3", "#c4f3ff"];
const cl = (v, a, b) => Math.min(b, Math.max(a, v));
const pt = (r, f) => {
  const t = f * 2 * Math.PI;
  return [C + r * Math.sin(t), C - r * Math.cos(t)];
};
const enPol = (vista, v, f, n) => {
  f = ((f % 1) + 1) % 1;
  if (vista !== "collar" || n < 3) return pt(R[v], f);
  const s = f * n,
    i = s | 0,
    A = pt(R[v], i / n),
    B = pt(R[v], (i + 1) / n);
  return [A[0] + (B[0] - A[0]) * (s - i), A[1] + (B[1] - A[1]) * (s - i)];
};

// una línea de vidrio: halo, cuerpo oscuro, color y filo de luz
const tubo = (x, p, v, w = 1) => {
  x.lineCap = x.lineJoin = "round";
  for (const [l, c] of [
    [16 * w, `rgba(${RGB[v]},.035)`],
    [9 * w, `rgba(${RGB[v]},.07)`],
    [5 * w, DARK[v]],
    [2.6 * w, `rgba(${RGB[v]},.75)`],
  ]) {
    x.lineWidth = l;
    x.strokeStyle = c;
    x.stroke(p);
  }
  const q = x.createLinearGradient(0, 40, 0, 400);
  q.addColorStop(0, LITE[v]);
  q.addColorStop(0.5, `rgba(${RGB[v]},.1)`);
  q.addColorStop(1, `rgba(${RGB[v]},.55)`);
  x.lineWidth = 0.8 * w;
  x.strokeStyle = q;
  x.stroke(p);
};
const perla = (x, a, b, r, v, lleno) => {
  let q = x.createRadialGradient(a - r * 0.35, b - r * 0.45, r * 0.05, a, b, r);
  if (lleno) {
    q.addColorStop(0, "#fff");
    q.addColorStop(0.22, LITE[v]);
    q.addColorStop(0.6, `rgb(${RGB[v]})`);
    q.addColorStop(1, DARK[v]);
  } else {
    q.addColorStop(0, "#59606f");
    q.addColorStop(0.4, "#262a34");
    q.addColorStop(1, "#0d0f13");
  }
  x.beginPath();
  x.arc(a, b, r, 0, 7);
  x.fillStyle = q;
  x.fill();
  x.lineWidth = Math.max(1, r * 0.17);
  x.strokeStyle = lleno ? LITE[v] : `rgb(${RGB[v]})`;
  x.stroke();
  x.beginPath();
  x.ellipse(a - r * 0.28, b - r * 0.42, r * 0.36, r * 0.18, -0.5, 0, 7);
  x.fillStyle = `rgba(255,255,255,${lleno ? 0.75 : 0.35})`;
  x.fill();
};
const cifra = (x, t, a, b, z, v, al = "center") => {
  x.font = `700 ${z}px 'JetBrains Mono Variable', monospace`;
  x.textAlign = al;
  x.textBaseline = "alphabetic";
  const q = x.createLinearGradient(0, b - z * 0.75, 0, b);
  if (v < 2) {
    q.addColorStop(0, LITE[v]);
    q.addColorStop(0.45, `rgb(${RGB[v]})`);
    q.addColorStop(1, `rgb(${RGB[v]})`);
  } else {
    q.addColorStop(0, "#c3c9d4");
    q.addColorStop(1, "#6d7585");
  }
  x.fillStyle = q;
  x.fillText(t, a, b);
};
const az = (n) => {
    const s = Math.sin(n * 127.1) * 43758.5453;
    return s - Math.floor(s);
  },
  sale = (t) => 1 - (1 - t) ** 3;

// recorta la línea para no tapar el número de cada nodo
const corta = (a, b, r, s) => {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]),
    x = (b[0] - a[0]) / d,
    y = (b[1] - a[1]) / d;
  return [
    [a[0] + x * r, a[1] + y * r],
    [b[0] - x * s, b[1] - y * s],
  ];
};

export function crearDibujo(cv) {
  const g = cv.getContext("2d"),
    fijo = document.createElement("canvas"),
    f0 = fijo.getContext("2d");
  const mk = (c) => {
    const e = document.createElement("canvas");
    e.width = e.height = 256;
    const x = e.getContext("2d"),
      q = x.createRadialGradient(128, 128, 0, 128, 128, 128);
    for (const [p, a] of [
      [0, 1],
      [0.12, 0.62],
      [0.3, 0.24],
      [0.6, 0.06],
      [1, 0],
    ])
      q.addColorStop(p, `rgba(${c},${a})`);
    x.fillStyle = q;
    x.fillRect(0, 0, 256, 256);
    return e;
  };
  const GL = [mk(RGB[0]), mk(RGB[1])],
    GO = mk(ORO),
    GW = mk("255,255,255");
  const luzEn = (s, x, y, r, a) => {
    if (a < 0.01) return;
    g.globalAlpha = Math.min(1, a);
    g.drawImage(s, x - r, y - r, 2 * r, 2 * r);
  };
  let G = [{}, {}],
    px = 0,
    key = "",
    sucio = true,
    quieto = false;
  const armar = (us, vista, grilla) => {
    const x = f0;
    x.setTransform(px / V, 0, 0, px / V, 0, 0);
    x.clearRect(0, 0, V, V);
    G = [{ p: [] }, { p: [] }];
    if (vista === "arbol") {
      const n = Math.max(...us.map((u) => u.ring)),
        W = 360,
        x0 = 40 + W / n / 2,
        W2 = W - W / n;
      const base = new Path2D(`M${x0 - 10} ${C}H${x0 + W2 + 10}`);
      x.lineCap = "round";
      x.lineWidth = 5;
      x.strokeStyle = "#0b0d11";
      x.stroke(base);
      x.lineWidth = 1.5;
      x.strokeStyle = "#565d6d";
      x.stroke(base);
      us.forEach((u, v) => {
        const s = v ? 1 : -1,
          X = (i) => x0 + (W * i) / u.ring,
          k = [...[...u.acc].sort((p, q) => p - q), u.ring],
          mid = (x0 + X(u.ring - 1)) / 2,
          r = cl(130 / u.ring, 4, 9),
          o = G[v];
        Object.assign(o, { raiz: [mid, C + s * 178], gr: [], de: [], r, X, fin: x0 + W2 + 10 });
        for (let i = 0; i < k.length - 1; i++) {
          const m = (X(k[i]) + X(k[i + 1] - 1)) / 2;
          o.gr.push([m, C + s * 100, k[i + 1] - k[i]]);
          tubo(x, new Path2D(`M${mid} ${C + s * 178}L${m} ${C + s * 100}`), v, 0.9);
          for (let j = k[i]; j < k[i + 1]; j++) {
            o.de[j] = i;
            o.p[j] = [X(j), C + s * 22];
            tubo(x, new Path2D(`M${m} ${C + s * 100}L${X(j)} ${C + s * 22}`), v, 0.65);
          }
        }
        o.p.forEach((p, j) => perla(x, p[0], p[1], r, v, u.acc.has(j)));
        for (const [a, b, z, t] of [[...o.raiz, 21, u.ring], ...o.gr.map((q) => [q[0], q[1], 13, q[2]])]) {
          perla(x, a, b, z, v, false);
          cifra(x, t, a, b + z * 0.36, z, v);
        }
      });
      return;
    }
    const h = x.createRadialGradient(C, C, 20, C, C, 205);
    h.addColorStop(0, "rgba(120,135,170,.10)");
    h.addColorStop(0.7, "rgba(90,100,130,.035)");
    h.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = h;
    x.fillRect(0, 0, V, V);
    // la graduación es la grilla común: cada marca es un lugar donde puede caer A o B
    const [a, b] = us.map((u) => u.ring),
      l = (a * b) / gcd(a, b);
    if (grilla && l <= 160)
      for (let i = 0; i < l; i++) {
        const A = i % (l / a) === 0,
          B = i % (l / b) === 0,
          p = pt(A || B ? 188 : 191, i / l),
          q = pt(A && B ? 203 : A || B ? 198 : 195, i / l);
        x.beginPath();
        x.moveTo(...p);
        x.lineTo(...q);
        x.lineCap = "round";
        x.lineWidth = A && B ? 2.6 : A || B ? 1.8 : 1;
        x.strokeStyle =
          A && B ? `rgb(${ORO})` : A ? `rgb(${RGB[0]})` : B ? `rgb(${RGB[1]})` : "rgba(160,172,195,.45)";
        x.stroke();
      }
    us.forEach((u, v) => {
      const n = u.ring,
        P = [...Array(n)].map((_, i) => pt(R[v], i / n)),
        p = new Path2D();
      if (vista === "collar" && n > 2) {
        P.forEach((q, i) => (i ? p.lineTo(...q) : p.moveTo(...q)));
        p.closePath();
      } else p.arc(C, C, R[v], 0, 7);
      tubo(x, p, v);
      const r = cl(118 / n, 5, 11);
      G[v] = { p: P, r };
      P.forEach((q, i) => {
        const m = u.acc.has(i);
        perla(x, q[0], q[1], r * (m ? 1.3 : 0.9), v, m);
      });
    });
    const z = a > 9 || b > 9 ? 46 : 62;
    cifra(x, a, C - z * 0.36, C + z * 0.36, z, 0, "right");
    cifra(x, ":", C, C + z * 0.32, z * 0.8, 2);
    cifra(x, b, C + z * 0.36, C + z * 0.36, z, 1, "left");
  };
  const linea = (a, b, w, c, al) => {
    g.globalAlpha = al;
    g.lineWidth = w;
    g.strokeStyle = c;
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  };
  const golpe = (v, h, now) => {
    const e = now - h.t,
      q = G[v].p[h.i];
    if (!q) return;
    const [a, b] = q,
      r = G[v].r,
      k = Math.max(0, 1 - e / 0.38) ** 2,
      fu = h.fuerte,
      n = Math.round(h.t * 1000) % 997;
    luzEn(GL[v], a, b, r * (3 + 3.5 * k) * (fu ? 1.35 : 1), k * 1.1);
    luzEn(GW, a, b, r * 2.4, k);
    if (quieto) return;
    const t = e / 0.7,
      A = (1 - t) ** 2;
    g.globalAlpha = A * 0.7;
    g.lineWidth = 2.2 * (1 - t) + 0.3;
    g.strokeStyle = `rgb(${RGB[v]})`;
    g.beginPath();
    g.arc(a, b, r + (fu ? 46 : 26) * sale(t), 0, 7);
    g.stroke();
    if (fu)
      for (let j = 0; j < 12; j++) {
        const w = ((j + az(n * 13 + j)) / 12) * 6.283,
          d = r + (18 + 44 * az(n * 7 + j + 3)) * sale(t),
          d2 = d - 9 * (1 - t);
        linea(
          [a + Math.cos(w) * d2, b + Math.sin(w) * d2],
          [a + Math.cos(w) * d, b + Math.sin(w) * d],
          1.3,
          LITE[v],
          A,
        );
      }
  };
  const pintar = (cs, vista, now) => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(0, 0, px, px);
    g.drawImage(fijo, 0, 0);
    if (!cs[0] && !cs[1]) return;
    g.setTransform(px / V, 0, 0, px / V, 0, 0);
    g.globalCompositeOperation = "lighter";
    g.lineCap = "round";
    cs.forEach((c, v) => {
      if (!c) return;
      const f = c.frac,
        n = c.ring,
        k = c.suena ? Math.max(0, 1 - (now - c.t) / 0.4) ** 2 : 0;
      if (vista === "arbol") {
        const o = G[v],
          q = o.gr[o.de[c.i]],
          col = `rgb(${RGB[v]})`;
        if (q && k) {
          const h = o.p[c.i],
            [a, b] = corta(o.raiz, q, 23, 15),
            [c1, d1] = corta(q, h, 15, 0);
          linea(a, b, 7, col, k * 0.45);
          linea(a, b, 2, LITE[v], k);
          linea(c1, d1, 6, col, k * 0.45);
          linea(c1, d1, 2, LITE[v], k);
          luzEn(GL[v], q[0], q[1], 30, k * 0.7);
          luzEn(GL[v], ...o.raiz, 40, k * (c.i ? 0.35 : 0.9));
        }
        // la barra termina en el último pulso: más allá no hay dónde apoyar el cabezal
        const x = Math.min(o.X((f % 1) * n), o.fin);
        luzEn(GL[v], x, C, 16, 0.9);
        luzEn(GW, x, C, 5, 0.9);
      } else {
        if (k) luzEn(GL[v], C + (v ? 46 : -46), C - 4, 80, k * 0.35);
        if (!quieto) {
          let a = enPol(vista, v, f, n);
          for (let i = 1; i <= 44; i++) {
            if (i * 0.0045 * c.ciclo > c.sonado) break;
            const b = enPol(vista, v, f - i * 0.0045, n),
              w = 1 - i / 45;
            linea(a, b, 7 * w, `rgb(${RGB[v]})`, w * w * 0.5);
            if (i < 20) linea(a, b, 2.2 * w, LITE[v], w * w * 0.9);
            a = b;
          }
        }
        const h = enPol(vista, v, quieto ? c.i / n : f, n);
        luzEn(GL[v], h[0], h[1], 24, 0.85);
        luzEn(GW, h[0], h[1], 8, 1);
      }
      for (const h of c.golpes) golpe(v, h, now);
    });
    // las dos voces caen juntas: destello dorado que las une
    const [a, b] = cs;
    if (a && b && a.suena && b.suena && Math.abs(a.t - b.t) < 0.004) {
      const k = Math.max(0, 1 - (now - a.t) / 0.6) ** 2,
        p = G[0].p[a.i],
        q = G[1].p[b.i];
      if (p && q && k) {
        linea(p, q, 9, `rgb(${ORO})`, k * 0.35);
        linea(p, q, 2, "#fff", k * 0.9);
        luzEn(GO, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 70, k * 0.8);
        if (!quieto)
          for (const w of [0, 1.571]) {
            const l = 52 * k;
            linea(
              [p[0] - Math.cos(w) * l, p[1] - Math.sin(w) * l],
              [p[0] + Math.cos(w) * l, p[1] + Math.sin(w) * l],
              1.2,
              `rgb(${ORO})`,
              k * 0.8,
            );
          }
      }
    }
  };
  return {
    // ajusta el lienzo a los píxeles reales, con tope 4K
    medir() {
      const n = Math.min(2160, Math.round(cv.clientWidth * (devicePixelRatio || 1)));
      if (n && n !== px) {
        px = n;
        cv.width = cv.height = fijo.width = fijo.height = n;
        key = "";
      }
    },
    rearmar() {
      key = "";
    },
    cuadro(cs, quietas, vista, grilla, now) {
      if (!px) return;
      const us = cs.map((c, v) => c ?? quietas[v]),
        k = vista + grilla + us.map((u) => u.ring + "." + [...u.acc]).join("|");
      quieto = movimientoReducido();
      if (k !== key) {
        key = k;
        armar(us, vista, grilla);
        sucio = true;
      }
      const vivo = !!(cs[0] || cs[1]);
      if (vivo || sucio) {
        pintar(cs, vista, now);
        sucio = vivo;
      }
    },
  };
}
