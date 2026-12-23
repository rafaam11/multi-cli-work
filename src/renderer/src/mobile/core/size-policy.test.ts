import { describe, expect, it, vi } from "vitest";
import { createSizePolicy, type SizeMode, type TerminalGrid } from "./size-policy";

function setup(pinned = false) {
  let blocked = false;
  let grid: TerminalGrid | null = { cols: 100, rows: 30 };
  const resize = vi.fn();
  const release = vi.fn();
  const modes: SizeMode[] = [];
  const policy = createSizePolicy({
    deviceId: "phone",
    pinned,
    measure: () => grid,
    blocked: () => blocked,
    resize,
    release,
    onChange: (mode) => modes.push(mode),
  });
  return {
    policy,
    resize,
    release,
    modes,
    setBlocked: (next: boolean) => {
      blocked = next;
    },
    setGrid: (next: TerminalGrid | null) => {
      grid = next;
    },
  };
}

describe("createSizePolicy", () => {
  it("starts as own and sends the measured size on the first attach even if the host owns it", () => {
    const { policy, resize } = setup();
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith({ cols: 100, rows: 30 });
    expect(policy.mode()).toBe("own");
  });

  it("claims on the first attach even when an owner notice arrived before it", () => {
    const { policy, resize } = setup();
    policy.owner("desktop");
    expect(policy.mode()).toBe("yielded");
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledTimes(1);
    expect(policy.mode()).toBe("own");
  });

  it("starts pinned without sending anything when the device keeps the host size", () => {
    const { policy, resize } = setup(true);
    policy.attached("desktop");
    expect(resize).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("pinned");
  });

  it("yields when another side takes the size and stops following the area", () => {
    const { policy, resize, setGrid, modes } = setup();
    policy.attached("phone");
    resize.mockClear();
    policy.owner("desktop");
    expect(policy.mode()).toBe("yielded");
    expect(modes).toEqual(["yielded"]);
    setGrid({ cols: 80, rows: 20 });
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
  });

  it("claims back on a touch, even when the PTY already has this size", () => {
    const { policy, resize } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    resize.mockClear();
    policy.claim();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(policy.mode()).toBe("own");
  });

  it("switches to own without sending when the owner is this device", () => {
    const { policy, resize } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    resize.mockClear();
    policy.owner("phone");
    expect(policy.mode()).toBe("own");
    expect(resize).not.toHaveBeenCalled();
  });

  it("re-sends on re-attach only while own", () => {
    const { policy, resize } = setup();
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledTimes(1);
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledTimes(2);
    policy.owner("desktop");
    resize.mockClear();
    policy.attached("desktop");
    expect(resize).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("yielded");
  });

  it("takes own on re-attach when yielded but the owner is this device", () => {
    const { policy, resize } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    resize.mockClear();
    policy.attached("phone");
    expect(policy.mode()).toBe("own");
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("skips an unchanged area while own", () => {
    const { policy, resize, setGrid } = setup();
    policy.attached("phone");
    resize.mockClear();
    policy.areaChanged();
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
    setGrid({ cols: 90, rows: 25 });
    policy.areaChanged();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith({ cols: 90, rows: 25 });
  });

  it("ignores area changes before the first attach", () => {
    const { policy, resize } = setup();
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
  });

  it("ignores area changes while frozen and catches up when unfrozen", () => {
    const { policy, resize, setGrid } = setup();
    policy.attached("phone");
    resize.mockClear();
    policy.setFrozen(true);
    setGrid({ cols: 100, rows: 12 });
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
    policy.setFrozen(false);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith({ cols: 100, rows: 12 });
  });

  it("sends the pre-freeze size on claim while frozen", () => {
    const { policy, resize, setGrid } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    resize.mockClear();
    policy.setFrozen(true);
    setGrid({ cols: 100, rows: 12 });
    policy.claim();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith({ cols: 100, rows: 30 });
  });

  it("keeps measuring while yielded so a frozen claim sends the current area, not the one before yielding", () => {
    const { policy, resize, setGrid } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    resize.mockClear();
    // 양보한 동안 폴드를 폈다 — 보내지는 않지만 재어 둔다.
    setGrid({ cols: 113, rows: 30 });
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
    // 입력 패널·키보드로 얼린 채 가져온다.
    policy.setFrozen(true);
    setGrid({ cols: 113, rows: 14 });
    policy.claim();
    expect(resize.mock.calls).toEqual([[{ cols: 113, rows: 30 }]]);
    // 풀어도 같은 크기면 다시 보내지 않는다.
    setGrid({ cols: 113, rows: 30 });
    policy.setFrozen(false);
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("falls back to measuring now when frozen with nothing measured before", () => {
    const { policy, resize } = setup();
    policy.setFrozen(true);
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledWith({ cols: 100, rows: 30 });
  });

  it("pins with a release and unpins with a fresh size", () => {
    const { policy, resize, release } = setup();
    policy.attached("phone");
    resize.mockClear();
    policy.pin(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(policy.mode()).toBe("pinned");
    policy.pin(false);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(policy.mode()).toBe("own");
  });

  it("keeps pinned through claim and owner notices", () => {
    const { policy, resize } = setup(true);
    policy.attached("desktop");
    policy.claim();
    policy.owner("desktop");
    policy.owner("phone");
    expect(resize).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("pinned");
  });

  it("fires onChange only when the mode changes", () => {
    const { policy, modes } = setup();
    policy.attached("phone");
    policy.owner("desktop");
    policy.owner("desktop");
    policy.claim();
    policy.claim();
    expect(modes).toEqual(["yielded", "own"]);
  });

  it("sends nothing when the area cannot be measured", () => {
    const { policy, resize, setGrid } = setup();
    setGrid(null);
    policy.claim();
    policy.attached("desktop");
    setGrid({ cols: 1, rows: 1 });
    policy.claim();
    policy.attached("desktop");
    expect(resize).not.toHaveBeenCalled();
  });

  it("does not send on claim before the first attach but becomes own", () => {
    const { policy, resize } = setup();
    policy.owner("desktop");
    policy.claim();
    expect(resize).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("own");
    policy.attached("desktop");
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("does not release on pin before the first attach", () => {
    const { policy, release } = setup();
    policy.pin(true);
    expect(release).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("pinned");
  });

  it("releases once on attach when created pinned and this device still holds the size", () => {
    const { policy, resize, release } = setup(true);
    policy.attached("phone");
    expect(release).toHaveBeenCalledTimes(1);
    expect(resize).not.toHaveBeenCalled();
    expect(policy.mode()).toBe("pinned");
  });

  it("releases once on attach when pinned before the first attach and this device holds the size", () => {
    const { policy, resize, release } = setup();
    policy.pin(true);
    policy.attached("phone");
    expect(release).toHaveBeenCalledTimes(1);
    expect(resize).not.toHaveBeenCalled();
  });

  it("neither releases nor resizes on attach while pinned when the host holds the size", () => {
    const { policy, resize, release } = setup(true);
    policy.attached("desktop");
    expect(release).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });
});

describe("size policy while someone else controls the session", () => {
  it("yields on the first attach instead of taking the size", () => {
    const { policy, resize, setBlocked } = setup();
    setBlocked(true);
    policy.attached("desktop");
    expect(policy.mode()).toBe("yielded");
    expect(resize).not.toHaveBeenCalled();
  });

  it("does not follow the area even if this device still owns the size", () => {
    const { policy, resize, setBlocked, setGrid } = setup();
    policy.attached("phone");
    resize.mockClear();
    setBlocked(true);
    setGrid({ cols: 80, rows: 20 });
    policy.areaChanged();
    policy.attached("phone");
    expect(resize).not.toHaveBeenCalled();
    setBlocked(false);
    policy.areaChanged();
    expect(resize).toHaveBeenCalledWith({ cols: 80, rows: 20 });
  });

  it("yields on a reattach when the size went to someone else while it was away", () => {
    const { policy, resize, setBlocked, setGrid } = setup();
    policy.attached("desktop");
    expect(policy.mode()).toBe("own");
    resize.mockClear();
    setBlocked(true);
    policy.attached("desktop");
    expect(policy.mode()).toBe("yielded");
    setBlocked(false);
    setGrid({ cols: 80, rows: 20 });
    policy.areaChanged();
    expect(resize).not.toHaveBeenCalled();
    policy.claim();
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("yields without a resize when unpinned", () => {
    const { policy, resize, setBlocked } = setup(true);
    setBlocked(true);
    policy.attached("desktop");
    policy.pin(false);
    expect(policy.mode()).toBe("yielded");
    expect(resize).not.toHaveBeenCalled();
  });

  it("still takes the size on an explicit claim", () => {
    const { policy, resize, setBlocked } = setup();
    setBlocked(true);
    policy.attached("desktop");
    policy.claim();
    expect(policy.mode()).toBe("own");
    expect(resize).toHaveBeenCalledTimes(1);
  });
});
