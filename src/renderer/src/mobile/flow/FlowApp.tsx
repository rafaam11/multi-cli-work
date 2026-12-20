import { RemoteRoot } from "../core/RemoteRoot";
import { MobileFlowView } from "./MobileFlowView";

/**
 * 네이티브 폰 앱의 흐름 탭이 끼워 넣는 화면(`?ui=flow`, 셸 0.5.0부터).
 * 호스트가 `flow-v1`을 알리지 않으면 안내를 보이고, 세션 노드를 누르면 셸의 `openSession`으로
 * 네이티브 읽기 화면을 연다.
 */
export default function FlowApp() {
  return (
    <RemoteRoot>
      {({ client, bridge, state, flowCapable, leave }) => {
        if (state === "open" && !flowCapable) {
          return (
            <div className="flow-view mf-screen" role="region" aria-label="실시간 흐름">
              <p className="mf-loading" role="status">
                이 PC는 흐름 보기를 지원하지 않습니다. PC를 업데이트하세요.
              </p>
            </div>
          );
        }
        return (
          <MobileFlowView
            client={client}
            embedded
            onClose={leave}
            onOpenSession={(sessionId) => {
              if (bridge?.openSession) bridge.openSession(sessionId);
              else window.location.assign(`/mobile/#session=${encodeURIComponent(sessionId)}`);
            }}
          />
        );
      }}
    </RemoteRoot>
  );
}
