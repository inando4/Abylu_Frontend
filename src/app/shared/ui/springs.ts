/** Resistencia progresiva al pasarse del límite (rubber-band de iOS). */
export function rubber(exceso: number, dimension: number, c = 0.55): number {
  return (exceso * dimension * c) / (dimension + c * exceso);
}

/**
 * Muelle de Apple (amortiguación ζ + respuesta en s) convertido a una curva CSS
 * `linear()` para WAAPI. `v0` es la velocidad inicial normalizada (distancia/s ÷
 * distancia total): así la animación arranca exactamente a la velocidad del dedo.
 * `tolerancia` corta la cola cuando el resto ya no se ve (salidas fuera de pantalla).
 */
export function muelle(z: number, respuesta: number, v0 = 0, tolerancia = 0.002): { easing: string; duration: number } {
  const w = (2 * Math.PI) / respuesta;
  const pos = (t: number): number => {
    if (z < 1) {
      const wd = w * Math.sqrt(1 - z * z);
      const b = (v0 - z * w) / wd;
      return 1 + Math.exp(-z * w * t) * (-Math.cos(wd * t) + b * Math.sin(wd * t));
    }
    return 1 + (-1 + (v0 - w) * t) * Math.exp(-w * t);
  };
  let fin = 0.016;
  for (let t = 0; t < 2; t += 0.004) {
    if (Math.abs(1 - pos(t)) > tolerancia) fin = t + 0.004;
  }
  const n = 40;
  const escala = tolerancia > 0.002 ? (pos(fin) || 1) : 1;
  const puntos: string[] = [];
  for (let i = 0; i <= n; i++) {
    const p = i === n ? 1 : pos((fin * i) / n) / escala;
    puntos.push(p.toFixed(4));
  }
  return { easing: `linear(${puntos.join(', ')})`, duration: Math.round(fin * 1000) };
}

/**
 * Hacia dónde va un gesto soltado con velocidad `v` (px/ms): la proyección de
 * deceleración de iOS (scroll con d≈0.99). Se elige el destino más cercano a ese
 * punto, no al punto donde se levantó el dedo.
 */
export function proyectar(v: number, d = 0.99): number {
  return (v * 1000 / 1000) * d / (1 - d);
}

export function movimientoReducido(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
