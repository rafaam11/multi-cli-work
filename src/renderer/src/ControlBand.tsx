import { sameController, type HumanController, type SessionControlHolder } from "@shared/session-control";

interface ControlBandProps {
  holder: SessionControlHolder | null;
  /** 이 화면을 보는 쪽. */
  self: HumanController;
  /** 보기 전용 기기. 가져오기 버튼이 없다. */
  viewOnly?: boolean;
  onClaim(): void;
}

function holderText(holder: SessionControlHolder): string {
  if (holder.kind === "local") return "PC에서 제어 중";
  return holder.kind === "remote" ? `원격(${holder.name})이 제어 중` : "비서가 작업 중";
}

/** 다른 곳에서 제어 중인 세션에만 뜨는 띠. 터미널 위에 겹쳐서 터미널 크기를 바꾸지 않는다. */
export function ControlBand({ holder, self, viewOnly = false, onClaim }: ControlBandProps) {
  if (!viewOnly && (holder === null || sameController(holder, self))) return null;
  return (
    <div className="control-band-anchor">
      <div className="control-band" role="status">
        <span className="control-band-label">{viewOnly || holder === null ? "보기 전용" : holderText(holder)}</span>
        {viewOnly ? null : (
          <button type="button" className="control-band-claim" onClick={onClaim}>
            가져오기
          </button>
        )}
      </div>
    </div>
  );
}
