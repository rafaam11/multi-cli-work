import {
  REMOTE_CONTROL_AGENT_ID,
  type RemoteControlSnapshot,
  type RemoteControlState,
  type RemoteControlStatus,
} from "../../shared/remote-control-types";
import type { StatusChip, StatusChipColor, TerminalEvent, TerminalKind } from "../../shared/terminal-types";
import { createRemoteControlScanner, type RemoteControlScanner } from "./remote-control-scanner";

export const REMOTE_CONTROL_CHIP_KEY = "remote-control";

const CHIP: Record<Exclude<RemoteControlState, "stopped">, { text: string; color: StatusChipColor }> = {
  starting: { text: "원격 시작 중", color: "blue" },
  "needs-input": { text: "원격 입력 필요", color: "amber" },
  on: { text: "원격 켜짐", color: "green" },
  error: { text: "원격 오류", color: "red" },
};

export interface RemoteControlMonitorOptions {
  /** 이 세션이 어떤 에이전트로 떴는지. 모르는 세션이면 null. */
  sessionKind(sessionId: string): TerminalKind | null;
  setChip(sessionId: string, chip: StatusChip): void;
  now(): string;
}

/**
 * `claude remote-control` 세션의 출력을 읽어 서버 상태를 들고 있는다. 패인 머리줄에는 칩으로, 폴더
 * 머리줄의 원격 제어 버튼에는 스냅숏으로 내보낸다. 종료된 서버도 마지막 문구와 함께 남겨 두어 왜
 * 꺼졌는지 보이게 하고, 세션이 지워지면 잊는다.
 */
export class RemoteControlMonitor {
  private readonly kinds = new Map<string, boolean>();
  private readonly scanners = new Map<string, RemoteControlScanner>();
  private readonly statuses = new Map<string, RemoteControlStatus>();
  private readonly listeners = new Set<(snapshot: RemoteControlSnapshot) => void>();

  constructor(private readonly options: RemoteControlMonitorOptions) {}

  handle(event: TerminalEvent): void {
    switch (event.type) {
      case "created":
        this.kinds.set(event.sessionId, event.session.kind === REMOTE_CONTROL_AGENT_ID);
        if (this.isRemoteControl(event.sessionId)) this.begin(event.sessionId);
        return;
      case "data": {
        if (!this.isRemoteControl(event.sessionId)) return;
        let scanner = this.scanners.get(event.sessionId);
        if (!scanner) scanner = this.begin(event.sessionId);
        const next = scanner.scan(event.data);
        if (next) this.publish(event.sessionId, next.state, next.url, next.message);
        return;
      }
      case "exit": {
        if (!this.isRemoteControl(event.sessionId)) return;
        const last = this.scanners.get(event.sessionId)?.current() ?? null;
        this.scanners.delete(event.sessionId);
        // 끄기·Ctrl+C로 멈춘 서버도 0이 아닌 코드로 끝날 수 있다(특히 Windows ConPTY). 그래서 오류는
        // CLI가 오류를 찍었을 때만이고, 코드만 0이 아니면 꺼짐으로 두고 코드를 문구로 남긴다.
        const failed = last?.state === "error";
        const message = last?.state === "error" || last?.state === "needs-input"
          ? last.message
          : event.exitCode !== 0 ? `종료 코드 ${event.exitCode}` : null;
        this.publish(event.sessionId, failed ? "error" : "stopped", null, message, false);
        // 표시 추적기가 끝난 세션의 칩을 이미 지웠다. 오류로 끝난 서버만 칩을 다시 붙여, 같은 폴더에 서버가
        // 이미 떠 있어 거절된 경우처럼 머리줄이 살아 있는 다른 서버를 가리켜도 이 패인에서 왜 끝났는지 보이게 한다.
        if (failed) this.options.setChip(event.sessionId, { key: REMOTE_CONTROL_CHIP_KEY, ...CHIP.error });
        return;
      }
      case "removed":
        this.kinds.delete(event.sessionId);
        this.scanners.delete(event.sessionId);
        if (this.statuses.delete(event.sessionId)) this.emit();
        return;
      default:
        return;
    }
  }

  snapshot(): RemoteControlSnapshot {
    return { servers: [...this.statuses.values()] };
  }

  onChange(listener: (snapshot: RemoteControlSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private isRemoteControl(sessionId: string): boolean {
    let known = this.kinds.get(sessionId);
    if (known === undefined) {
      known = this.options.sessionKind(sessionId) === REMOTE_CONTROL_AGENT_ID;
      this.kinds.set(sessionId, known);
    }
    return known;
  }

  /** 새로 뜬(또는 재개된) 서버는 이전 출력과 상관없이 처음부터 읽는다. */
  private begin(sessionId: string): RemoteControlScanner {
    const scanner = createRemoteControlScanner();
    this.scanners.set(sessionId, scanner);
    this.publish(sessionId, "starting", null, null);
    return scanner;
  }

  private publish(sessionId: string, state: RemoteControlState, url: string | null, message: string | null, chip = true): void {
    const previous = this.statuses.get(sessionId);
    if (previous && previous.state === state && previous.url === url && previous.message === message) return;
    this.statuses.set(sessionId, { sessionId, state, url, message, updatedAt: this.options.now() });
    // 끝난 세션의 칩은 표시 추적기가 지운다. 여기서 다시 붙이면 죽은 패인에 남는다.
    if (chip && state !== "stopped") this.options.setChip(sessionId, { key: REMOTE_CONTROL_CHIP_KEY, ...CHIP[state] });
    this.emit();
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
