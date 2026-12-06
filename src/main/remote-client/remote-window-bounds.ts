import fs from "node:fs";
import path from "node:path";

export interface SavedWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowBoundsStore {
  get(hostId: string): SavedWindowBounds | null;
  set(hostId: string, bounds: SavedWindowBounds): void;
}

type Rect = { x: number; y: number; width: number; height: number };

function isBounds(value: unknown): value is SavedWindowBounds {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    [v.x, v.y, v.width, v.height].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    (v.width as number) > 0 &&
    (v.height as number) > 0 &&
    typeof v.maximized === "boolean"
  );
}

function readAll(filePath: string): Record<string, SavedWindowBounds> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedWindowBounds> = {};
    for (const [hostId, value] of Object.entries(parsed)) {
      if (isBounds(value)) out[hostId] = value;
    }
    return out;
  } catch {
    // 파일이 없거나 깨졌으면 저장된 것이 없는 셈이다.
    return {};
  }
}

/**
 * 호스트별 창 위치·크기. 닫는 순간 저장하므로 쓰기는 동기다 — 앱이 곧바로 끝나도 남아야 한다.
 * 임시 파일에 쓰고 바꿔치기해서 쓰다 끊겨도 기존 파일이 깨지지 않는다.
 */
export function createWindowBoundsStore(filePath: string): WindowBoundsStore {
  return {
    get(hostId) {
      return readAll(filePath)[hostId] ?? null;
    },
    set(hostId, bounds) {
      const all = readAll(filePath);
      all[hostId] = bounds;
      const tmp = `${filePath}.${process.pid}.tmp`;
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8");
        fs.renameSync(tmp, filePath);
      } catch {
        // 창 위치를 못 적는 것이 창을 닫는 것을 막아서는 안 된다.
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* 이미 없다 */
        }
      }
    },
  };
}

const TITLE_STRIP_WIDTH = 40;
const TITLE_STRIP_HEIGHT = 40;

/** 창 위쪽 가운데 40px 띠가 어느 작업 영역과 겹치면 사용자가 잡아 끌 수 있다. */
export function fitsOnScreen(bounds: SavedWindowBounds, workAreas: Rect[]): boolean {
  const left = bounds.x + bounds.width / 2 - TITLE_STRIP_WIDTH / 2;
  const right = left + TITLE_STRIP_WIDTH;
  const top = bounds.y;
  const bottom = top + TITLE_STRIP_HEIGHT;
  return workAreas.some(
    (area) => left < area.x + area.width && right > area.x && top < area.y + area.height && bottom > area.y,
  );
}
