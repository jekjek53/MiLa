/**
 * Баллистический переход (пружина) вместо экспоненциального ease.
 *
 * Экспонента from + (to-from)*(1-e^{-rate·dt}) бесконечно замедляется к цели:
 * живое лицо так не двигается. Мышцы дают рывок с набором скорости и короткую
 * доводку; при ζ<1 есть лёгкий перелёт (mood-каналы) — именно он читается
 * как «живое», а не «плавающее». Решаем пружину второго порядка аналитически
 * (точное решение для постоянного dt), поэтому шаг стабилен на любом fps:
 * на swiftshader rAF идёт ~7 кадров/с, явный интегратор там взорвался бы.
 *
 * x(t): x'' = ω²(target − x) − 2ζω·x'
 */
export type Spring = { x: number; v: number };

export function springStep(s: Spring, target: number, omega: number, zeta: number, dt: number): Spring {
  const w = Math.max(1e-6, omega);
  const z = Math.min(1, Math.max(0, zeta));
  if (z >= 1) {
    // критическое затухание: x = t→ (A + B t) e^{-ωt}
    const A = s.x - target;
    const B = s.v + w * A;
    const e = Math.exp(-w * dt);
    return { x: target + (A + B * dt) * e, v: (B - w * (A + B * dt)) * e };
  }
  const wd = w * Math.sqrt(1 - z * z);
  const A = s.x - target;
  const B = (s.v + z * w * A) / wd;
  const c = Math.cos(wd * dt);
  const sn = Math.sin(wd * dt);
  const e = Math.exp(-z * w * dt);
  const x = e * (A * c + B * sn);
  // x' = e·[(Bωd − ζωA)cos − (Aωd + ζωBω/ω·ω… )sin] — вывод:
  const v = e * ((B * wd - z * w * A) * c - (A * wd + z * w * B) * sn);
  return { x: target + x, v };
}

/** Скольким процентам пути достигнет пружина {0→1} через t секунд. */
export function springProgress(t: number, omega: number, zeta = 1): number {
  let s: Spring = { x: 0, v: 0 };
  let x = 0;
  const dt = 1 / 120;
  for (let i = 0; i < Math.round(t / dt); i++) {
    s = springStep(s, 1, omega, zeta, dt);
    x = s.x;
  }
  return x;
}
