type Listener = () => void;

let introActive = false;
const listeners = new Set<Listener>();

export function isIntroActive(): boolean {
  return introActive;
}

export function setIntroActive(active: boolean): void {
  if (introActive === active) return;
  introActive = active;
  if (!introActive) {
    const callbacks = Array.from(listeners);
    listeners.clear();
    for (const cb of callbacks) {
      cb();
    }
  }
}

export function whenIntroDone(callback: Listener): () => void {
  if (!introActive) {
    callback();
    return () => undefined;
  }
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}
