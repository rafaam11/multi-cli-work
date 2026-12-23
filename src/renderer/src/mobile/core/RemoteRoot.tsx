import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  REMOTE_CONTROL_CAPABILITY,
  type RemoteCatalog,
  type RemoteDeviceRole,
  type RemoteMirror,
  type RemoteSessionSummary,
} from "@shared/remote-types";
import { REMOTE_ASSISTANTS_CAPABILITY } from "@shared/remote-assistant-types";
import { REMOTE_FLOW_CAPABILITY } from "@shared/remote-flow-types";
import { setHostTheme } from "../color-scheme";
import { PairScreen } from "../PairScreen";
import {
  clearPairing,
  loadPairing,
  RemoteClient,
  remoteSocketUrl,
  savePairing,
  type RemoteClientState,
  type StoredPairing,
} from "../remote-client";
import { applySessionMessage } from "../session-list-model";
import { readShellBridge, type ShellBridge } from "../shell-bridge";

/** 페어링·연결·세션 상태 — 데스크 앱과 폰 앱이 함께 쓴다. */
export interface RemoteConnection {
  client: RemoteClient;
  pairing: StoredPairing;
  bridge: ShellBridge | null;
  state: RemoteClientState;
  hostId: string;
  /** 호스트 번호 이름(labels)을 입힌 목록 */
  sessions: RemoteSessionSummary[];
  catalog: RemoteCatalog | null;
  requestCatalog(): void;
  refusal: string | null;
  clearRefusal(): void;
  seenCapable: boolean;
  /** 호스트가 흐름 보기(flow-v1)를 보낼 수 있다. 아니면 흐름 토글을 숨긴다. */
  flowCapable: boolean;
  /** 호스트가 비서 우편함(assistants-v1)을 보낼 수 있다. 아니면 비서 버튼을 숨긴다. */
  assistantsCapable: boolean;
  /** 호스트가 제어권(control-v1)을 안다. 아니면 claim-control을 보내지 않는다. */
  controlCapable: boolean;
  /** 이 기기의 권한. 호스트가 알려 주지 않으면 control이다. */
  role: RemoteDeviceRole;
  onStarted(listener: (sessionId: string) => void): () => void;
  leave(): void;
  leaveLabel: string;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function RemoteRoot({ children }: { children(connection: RemoteConnection): ReactNode }) {
  // 네이티브 셸의 옛 호스트 어댑터가 세대 인식 보기 신호와 겹치지 않게 한다.
  useEffect(() => { (window as unknown as { __mcwSessionViewingV2: boolean }).__mcwSessionViewingV2 = true; }, []);
  const [bridge] = useState(() => readShellBridge(window as unknown as { McwShell?: unknown }));
  const [pairing, setPairing] = useState<StoredPairing | null>(() => bridge?.pairing ?? loadPairing(storage()));
  const [notice, setNotice] = useState<string | null>(null);
  const [state, setState] = useState<RemoteClientState>("connecting");
  const [sessions, setSessions] = useState<RemoteSessionSummary[]>([]);
  const [hostId, setHostId] = useState(window.location.origin);
  const [seenCapable, setSeenCapable] = useState(false);
  const [flowCapable, setFlowCapable] = useState(false);
  const [assistantsCapable, setAssistantsCapable] = useState(false);
  const [controlCapable, setControlCapable] = useState(false);
  const [role, setRole] = useState<RemoteDeviceRole>("control");
  const [catalog, setCatalog] = useState<RemoteCatalog | null>(null);
  /** 호스트가 거절한 이유 — 이미 끝난 세션, 지울 수 없는 세션 같은 것. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [mirror, setMirror] = useState<RemoteMirror | null>(null);
  const [client, setClient] = useState<RemoteClient | null>(null);
  const startedListeners = useRef(new Set<(sessionId: string) => void>());

  // 호스트 창과 같은 테마로 — 호스트가 알려 주지 않으면 이 기기 설정을 따른다.
  const hostTheme = mirror?.theme ?? null;
  useEffect(() => setHostTheme(hostTheme), [hostTheme]);

  // 클라이언트는 effect 안에서 만들고 cleanup에서 닫는다 — 닫힌 RemoteClient는 다시 connect하지
  // 않으므로, StrictMode의 이중 실행에서도 매번 새 인스턴스여야 한다.
  useEffect(() => {
    if (!pairing) return;
    const next = new RemoteClient({ url: remoteSocketUrl(window.location), token: pairing.token });
    const offMessage = next.onMessage((message) => {
      setSessions((current) => applySessionMessage(current, message));
      if (message.type === "welcome") {
        setHostId(message.hostId);
        setSeenCapable(message.capabilities?.includes("session-seen-v1") ?? false);
        setFlowCapable(message.capabilities?.includes(REMOTE_FLOW_CAPABILITY) ?? false);
        setAssistantsCapable(message.capabilities?.includes(REMOTE_ASSISTANTS_CAPABILITY) ?? false);
        setControlCapable(message.capabilities?.includes(REMOTE_CONTROL_CAPABILITY) ?? false);
        setRole(message.role ?? "control");
      } else if (message.type === "role") {
        setRole(message.role);
      } else if (message.type === "catalog") setCatalog({ projects: message.projects, agents: message.agents });
      // 이 화면이 만들거나 다시 시작한 세션 — 어떻게 열지는 앱이 정한다.
      else if (message.type === "started") startedListeners.current.forEach((listener) => listener(message.sessionId));
      else if (message.type === "mirror") setMirror(message.mirror);
      // 인증·버전 오류는 연결이 끊기며 따로 처리되고, 제어권 거절은 터미널 위의 띠가 이미 알린다.
      // 여기서는 요청이 거절된 이유만 보인다.
      else if (
        message.type === "error" &&
        message.code !== "unauthorized" &&
        message.code !== "protocol" &&
        message.code !== "controlled"
      ) {
        setRefusal(message.message);
      }
    });
    const offState = next.onState((nextState) => {
      setState(nextState);
      if (nextState === "unauthorized") {
        if (bridge) {
          bridge.unpaired();
          return;
        }
        clearPairing(storage());
        setNotice("이 기기의 연결이 해제되었습니다. 다시 페어링하세요.");
        setPairing(null);
      }
    });
    next.connect();
    setClient(next);
    return () => {
      offMessage();
      offState();
      next.close();
      setClient(null);
      setMirror(null);
    };
  }, [pairing, bridge]);

  const labels = mirror?.labels;
  const named = useMemo(
    () =>
      labels
        ? sessions.map((session) => {
            const label = labels[session.id];
            return label && label !== session.label ? { ...session, label } : session;
          })
        : sessions,
    [sessions, labels],
  );

  const onStarted = useCallback((listener: (sessionId: string) => void) => {
    startedListeners.current.add(listener);
    return () => { startedListeners.current.delete(listener); };
  }, []);
  const clearRefusal = useCallback(() => setRefusal(null), []);
  const requestCatalog = useCallback(() => {
    // 폴더·에이전트는 열 때마다 다시 묻는다 — 호스트에서 그사이 바뀌었을 수 있다.
    setCatalog(null);
    client?.send({ type: "catalog" });
  }, [client]);

  if (bridge && !pairing) {
    return <p className="m-banner">셸에 이 PC의 페어링 정보가 없습니다. 호스트 목록에서 다시 추가하세요.</p>;
  }
  if (pairing && !client) return <p className="m-banner">연결 중…</p>;
  if (!pairing || !client) {
    return (
      <PairScreen
        notice={notice}
        onPaired={(next) => {
          savePairing(storage(), next);
          setNotice(null);
          setPairing(next);
        }}
      />
    );
  }

  /** 셸(앱) 안이면 호스트 목록으로 돌아가고, 브라우저면 이 기기의 연결을 끊는다. */
  const leave = () => {
    if (bridge) {
      bridge.backToHosts();
      return;
    }
    clearPairing(storage());
    setPairing(null);
  };

  return (
    <>
      {children({
        client,
        pairing,
        bridge,
        state,
        hostId,
        sessions: named,
        catalog,
        requestCatalog,
        refusal,
        clearRefusal,
        seenCapable,
        flowCapable,
        assistantsCapable,
        controlCapable,
        role,
        onStarted,
        leave,
        leaveLabel: bridge ? "호스트 목록" : "연결 해제",
      })}
    </>
  );
}
