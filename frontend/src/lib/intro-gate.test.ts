import { afterEach, describe, expect, it, vi } from "vitest";
import { isIntroActive, setIntroActive, whenIntroDone } from "./intro-gate";

describe("intro-gate", () => {
  afterEach(() => {
    setIntroActive(false);
  });

  it("runs callbacks immediately when intro is not active and defers while active", () => {
    const immediate = vi.fn();
    whenIntroDone(immediate);
    expect(immediate).toHaveBeenCalledTimes(1);

    setIntroActive(true);
    expect(isIntroActive()).toBe(true);

    const deferred = vi.fn();
    whenIntroDone(deferred);
    expect(deferred).not.toHaveBeenCalled();

    setIntroActive(false);
    expect(isIntroActive()).toBe(false);
    expect(deferred).toHaveBeenCalledTimes(1);
  });

  it("supports unsubscribing before intro completes", () => {
    setIntroActive(true);
    const cancelled = vi.fn();
    const cancel = whenIntroDone(cancelled);
    cancel();
    setIntroActive(false);
    expect(cancelled).not.toHaveBeenCalled();
  });
});
