/** OBD adapter supply-voltage display helpers. AT RV is an adapter command. */

export const OBD_VOLTAGE_POLL_MS = 5000;

/** Parse the adapter's ATRV text without guessing from unrelated replies. */
export function parseAdapterVoltage(reply) {
  const text = String(reply ?? '').trim();
  const match = /(?:^|[\s,;])(\d{1,3}(?:\.\d+)?)\s*V(?:\s|$)/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

export function formatAdapterVoltage(value) {
  return Number.isFinite(value) && value >= 0 ? `${value.toFixed(1)} V` : '-- V';
}

/**
 * Foreground-only, single-flight ATRV monitor. Each completed read schedules
 * the next; pause/stop invalidates in-flight results so a stale reply cannot
 * overwrite a newer connection or a disconnected badge.
 */
export function createAdapterVoltageMonitor({
  readVoltage,
  onChange = () => {},
  intervalMs = OBD_VOLTAGE_POLL_MS,
  isForeground = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let active = false;
  let generation = 0;
  let timer = null;
  const emit = (value, phase) => onChange({
    value,
    formatted: formatAdapterVoltage(value),
    phase,
  });
  const cancel = () => {
    if (timer != null) clearTimer(timer);
    timer = null;
  };
  const schedule = (token) => {
    cancel();
    if (!active || token !== generation) return;
    timer = setTimer(() => { timer = null; void tick(token); }, intervalMs);
  };
  const tick = async (token) => {
    if (!active || token !== generation) return;
    if (!isForeground()) {
      emit(null, 'paused');
      return;
    }
    let value = null;
    try {
      value = parseAdapterVoltage(await readVoltage());
    } catch {
      value = null;
    }
    if (!active || token !== generation) return;
    emit(value, value == null ? 'unavailable' : 'ready');
    schedule(token);
  };
  const kick = () => {
    cancel();
    const token = ++generation;
    if (!active) return;
    if (isForeground()) {
      emit(null, 'loading');
      void tick(token);
    } else {
      emit(null, 'paused');
    }
  };
  return {
    start({ initial } = {}) {
      cancel();
      active = true;
      const token = ++generation;
      if (!isForeground()) {
        emit(null, 'paused');
        return;
      }
      if (Number.isFinite(initial)) {
        emit(initial, 'ready');
        schedule(token);
      } else {
        emit(null, 'loading');
        void tick(token);
      }
    },
    pause() {
      if (!active) return;
      cancel();
      generation += 1;
      emit(null, 'paused');
    },
    resume() {
      if (!active) return;
      kick();
    },
    refresh() {
      if (!active) return;
      kick();
    },
    stop() {
      cancel();
      active = false;
      generation += 1;
      emit(null, 'idle');
    },
    get active() { return active; },
  };
}
