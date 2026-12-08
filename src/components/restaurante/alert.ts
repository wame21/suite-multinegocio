"use client";

import { useEffect } from "react";

/** Tono corto. El navegador solo deja sonar después de un toque en la página: por eso el aviso se enciende con un botón. */
export function beep(frequency = 880, ms = 250) {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    osc.frequency.value = frequency;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + ms / 1000);
    setTimeout(() => void ctx.close(), ms + 150);
  } catch {
    // sin audio disponible: el aviso visual basta
  }
}

/** Vibración del celular. En iPhone (Safari) no existe: ahí solo suena. */
export function buzz(pattern: number[] = [200, 100, 200]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // sin vibración disponible
  }
}

/** Mantiene la pantalla encendida mientras `on`; el navegador suelta el candado al cambiar de pestaña, así que se pide de nuevo al volver. */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let off = false;
    const request = () =>
      navigator.wakeLock.request("screen").then(
        (l) => (off ? void l.release() : (lock = l)),
        () => {}, // batería baja o permiso negado: la pantalla se apaga como siempre
      );
    const onVisible = () => document.visibilityState === "visible" && void request();
    void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, [on]);
}
