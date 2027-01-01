import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentView } from "@shared/agent-types";
import type { AppSettings, AppSettingsPatch, FileOpenTarget, NotifiableStatus } from "@shared/settings-types";
import { TERMINAL_FONT_SIZE_RANGE, TERMINAL_LINE_HEIGHT_RANGE, TERMINAL_SCROLLBACK_RANGE } from "@shared/settings-types";
import type { ToolCommand } from "@shared/terminal-types";
import { BrowserLoginButton, useAgentBrowserState } from "../../agent-browser";
import { useConfirmDialog } from "../../confirm-dialog";
import { errorMessage } from "../../ipc-error";
import { normalizeKeyEvent } from "../../keymap";
import { toolAvailable, toolDetails } from "../../session-labels";
import { UsageHistoryPanel } from "../../UsageHistoryPanel";
import { NumberRow, SelectRow, SettingRow, SettingSection, ToggleRow } from "../SettingRow";

/** 즉시 저장 탭이 받는 것: 지금 설정과, 바뀐 조각을 저장하는 함수. */
export interface TabProps {
  settings: AppSettings;
  update(patch: AppSettingsPatch): void;
}

const NEW_SESSIONS = "새 세션부터";

export function AppearanceTab({ settings, update }: TabProps) {
  const { appearance, general } = settings;
  return (
    <>
      <h2>모양</h2>
      <SettingSection title="테마">
        <SelectRow
          id="settings-theme"
          label="테마"
          value={appearance.theme}
          options={[
            { value: "dark", label: "다크" },
            { value: "light", label: "라이트" },
            { value: "system", label: "시스템 설정 따르기" },
          ]}
          onChange={(theme) => update({ appearance: { theme } })}
        />
        <ToggleRow
          id="settings-claude-theme"
          label="Claude Code 화면도 앱 테마 따라가기"
          when={NEW_SESSIONS}
          hint="앱이 띄우는 세션에만 적용합니다. 내 Claude 설정은 바꾸지 않습니다."
          checked={appearance.claudeTheme}
          onChange={(claudeTheme) => update({ appearance: { claudeTheme } })}
        />
      </SettingSection>
      <SettingSection title="화면">
        <SelectRow
          id="settings-density"
          label="화면 밀도"
          value={appearance.density}
          options={[
            { value: "comfortable", label: "여유 있게" },
            { value: "compact", label: "촘촘하게" },
          ]}
          onChange={(density) => update({ appearance: { density } })}
        />
        <SelectRow
          id="settings-effects"
          label="시각 효과"
          value={appearance.effects}
          options={[
            { value: "rich", label: "풍부하게" },
            { value: "balanced", label: "기본" },
            { value: "minimal", label: "최소" },
          ]}
          onChange={(effects) => update({ appearance: { effects } })}
        />
        <ToggleRow
          id="settings-reduce-motion"
          label="애니메이션 줄이기"
          hint="Windows의 애니메이션 효과가 꺼져 있으면 이 설정과 무관하게 줄입니다."
          checked={general.reduceMotion}
          onChange={(reduceMotion) => update({ general: { reduceMotion } })}
        />
      </SettingSection>
    </>
  );
}

const TOOL_COMMANDS: ToolCommand[] = ["all-update", "claude-update", "codex-update", "agy-update"];

interface GeneralTabProps extends TabProps {
  agents: AgentView[];
  toolsBusy: boolean;
  /** 없으면 CLI 업데이트 버튼을 그리지 않는다. */
  onStartTool?(tool: ToolCommand): void;
}

function BrowserDataButton() {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const { confirm, dialog } = useConfirmDialog();
  const clear = async () => {
    const confirmed = await confirm({
      title: "로그인·쿠키 모두 지우기",
      message: "세션 브라우저를 닫고 로그인·쿠키를 모두 지웁니다. 모든 세션의 브라우저가 닫히고, 사이트에 다시 로그인해야 합니다.",
      confirmLabel: "지우기",
      danger: true,
    });
    if (!confirmed) return;
    setState("busy");
    setFailure(null);
    try {
      await window.multiCliWork.agentBrowser.clearData();
      setState("done");
    } catch (error) {
      setState("idle");
      setFailure(errorMessage(error));
    }
  };
  return (
    <>
      {failure ? <span className="browser-login-open" role="alert">{failure}</span> : null}
      <button type="button" className="text-button" disabled={state === "busy"} onClick={() => void clear()}>
        {state === "done" ? "지웠습니다" : "로그인·쿠키 모두 지우기"}
      </button>
      {dialog ? createPortal(dialog, document.body) : null}
    </>
  );
}

/** Which browser sessions get, and a path to use another. Saved when the field loses focus. */
function BrowserExecutableField({ value, onSave }: { value: string; onSave(path: string): void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const clean = (text: string) => text.trim().replace(/^"(.*)"$/, "$1").trim();
  // Closing settings with the field still focused never blurs it: save what was typed on the way out.
  const latest = useRef({ draft, value, onSave });
  latest.current = { draft, value, onSave };
  useEffect(
    () => () => {
      const last = latest.current;
      if (clean(last.draft) !== last.value) last.onSave(clean(last.draft));
    },
    [],
  );
  return (
    <input
      type="text"
      className="browser-executable-path"
      value={draft}
      spellCheck={false}
      placeholder="비우면 자동으로 찾습니다"
      aria-label="세션 브라우저 실행 파일 경로"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (clean(draft) !== value) onSave(clean(draft));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

function browserFoundHint(browser: "chrome" | "edge" | null, hasPath: boolean): string {
  const found = browser === "chrome" ? "Chrome" : browser === "edge" ? "Edge" : null;
  if (hasPath) return found ? `적어 둔 경로의 ${found}을(를) 씁니다. 비우면 Chrome을 자동으로 찾습니다.` : "적어 둔 경로에 파일이 없습니다. 고치거나 비우세요.";
  return found ? `자동: ${found}. 다른 Chrome을 쓰려면 실행 파일 경로를 적습니다.` : "찾지 못함 — Chrome을 설치하거나 실행 파일 경로를 적으세요.";
}

export function GeneralTab({ settings, update, agents, toolsBusy, onStartTool }: GeneralTabProps) {
  const { general } = settings;
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const agentBrowser = useAgentBrowserState();

  // The summon key is system-wide, so it needs Ctrl or Alt — a bare key would be stolen from every app.
  useEffect(() => {
    if (!capturing) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(false);
        setNotice(null);
        return;
      }
      const accelerator = normalizeKeyEvent(event);
      if (!accelerator) return;
      if (!/(?:^|\+)(?:Ctrl|Alt)\+/.test(accelerator)) {
        setNotice("전역 단축키에는 Ctrl이나 Alt가 필요합니다");
        return;
      }
      setCapturing(false);
      setNotice(null);
      update({ general: { summonShortcut: accelerator } });
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [capturing, update]);

  return (
    <>
      <h2>일반</h2>
      <SettingSection title="창과 시작">
        <ToggleRow
          id="settings-close-to-tray"
          label="창을 닫으면 트레이에 남기기"
          checked={general.closeToTray}
          onChange={(closeToTray) => update({ general: { closeToTray } })}
        />
        <SettingRow
          label="창 불러오기 단축키"
          hint="트레이에 숨어 있을 때도 이 키로 창을 불러옵니다. 다른 프로그램에서도 먹는 키라 Ctrl이나 Alt가 필요합니다."
        >
          <span className="settings-key-controls">
            <span className="settings-key" aria-label="창 불러오기 단축키 값">
              {capturing ? "키를 누르세요…" : (general.summonShortcut ?? "없음")}
            </span>
            <button type="button" className="text-button compact" disabled={capturing} onClick={() => setCapturing(true)}>
              키 지정
            </button>
            <button
              type="button"
              className="text-button compact"
              disabled={general.summonShortcut === null}
              onClick={() => update({ general: { summonShortcut: null } })}
            >
              해제
            </button>
          </span>
        </SettingRow>
        {capturing && notice ? (
          <p className="settings-error" role="alert">
            {notice}
          </p>
        ) : null}
        <ToggleRow
          id="settings-taskbar-progress"
          label="작업표시줄 아이콘에 세션 진행률 표시"
          checked={general.taskbarProgress}
          onChange={(taskbarProgress) => update({ general: { taskbarProgress } })}
        />
        <ToggleRow
          id="settings-auto-updates"
          label="시작 시 업데이트 자동 확인"
          hint="꺼도 도움말 › 업데이트 확인은 동작합니다."
          checked={general.autoCheckUpdates}
          onChange={(autoCheckUpdates) => update({ general: { autoCheckUpdates } })}
        />
      </SettingSection>
      <SettingSection title="세션">
        <ToggleRow
          id="settings-auto-resume"
          label="시작 시 이전 세션 자동 재개"
          checked={general.autoResumeSessions}
          onChange={(autoResumeSessions) => update({ general: { autoResumeSessions } })}
        />
        <ToggleRow
          id="settings-jk-mcp"
          label="세션에 jk 도구(MCP) 제공"
          when={NEW_SESSIONS}
          hint="Claude·Codex 세션이 다른 세션에 일을 넘기고 팀 보드에 글을 남길 수 있습니다."
          checked={general.jkMcp}
          onChange={(jkMcp) => update({ general: { jkMcp } })}
        />
        <ToggleRow
          id="settings-peer-awareness"
          label="세션끼리 서로 알리기"
          hint="같은 업무 프로젝트의 에이전트 세션에게 다른 세션이 하는 일을 턴 시작 때 알려 주고, 맡긴 일이 끝나면 맡긴 세션에 알립니다."
          checked={general.peerAwareness}
          onChange={(peerAwareness) => update({ general: { peerAwareness } })}
        />
        <ToggleRow
          id="settings-repo-sync-on-start"
          label="세션 시작 때 레포 최신화"
          hint="업무 프로젝트의 레포를 fast-forward로만 받고 결과를 세션에 알립니다. 최대 3초 기다립니다."
          checked={general.repoSyncOnSessionStart}
          onChange={(repoSyncOnSessionStart) => update({ general: { repoSyncOnSessionStart } })}
        />
      </SettingSection>
      <SettingSection title="세션 브라우저">
        <ToggleRow
          id="settings-browser"
          label="세션에 브라우저 제공"
          when={NEW_SESSIONS}
          hint="Claude·Codex 세션이 전용 프로필의 Chrome 창으로 페이지를 열어 조작하고 콘솔·네트워크 오류를 읽습니다. localhost와 세션 폴더의 파일은 바로 열리고, 다른 사이트는 처음 열 때 묻습니다."
          checked={settings.browser.enabled}
          onChange={(enabled) => update({ browser: { enabled } })}
        />
        <SettingRow
          label="허용한 사이트"
          hint={
            settings.browser.allowedSites.length === 0
              ? "아직 없습니다. 세션이 새 사이트를 열 때 '허용'을 누르면 여기에 쌓입니다."
              : "묻지 않고 여는 사이트입니다. 누르면 목록에서 뺍니다."
          }
        >
          <span className="browser-site-list">
            {settings.browser.allowedSites.map((site) => (
              <button
                key={site}
                type="button"
                className="text-button compact"
                title={`${site} 허용 취소`}
                onClick={() => update({ browser: { allowedSites: settings.browser.allowedSites.filter((other) => other !== site) } })}
              >
                {site} ✕
              </button>
            ))}
          </span>
        </SettingRow>
        <SettingRow
          label="로그인"
          hint="세션들의 브라우저를 닫고 Chrome 창을 띄웁니다. 구글 등에 로그인한 뒤 창을 닫으면 끝납니다. Chrome 동기화(“Chrome에 로그인”)는 켜지 마세요."
        >
          <BrowserLoginButton label="로그인 창 열기" />
        </SettingRow>
        <SettingRow label="브라우저" hint={browserFoundHint(agentBrowser.browser, settings.browser.executablePath !== "")}>
          <BrowserExecutableField value={settings.browser.executablePath} onSave={(executablePath) => update({ browser: { executablePath } })} />
        </SettingRow>
        <SettingRow label="데이터" hint="세션 브라우저를 닫고 프로필(로그인·쿠키·저장 데이터)을 지웁니다. 모든 세션의 브라우저에서 로그아웃됩니다.">
          <BrowserDataButton />
        </SettingRow>
      </SettingSection>
      {onStartTool ? (
        <SettingSection title="CLI 업데이트">
          <div className="tool-update-row">
            {TOOL_COMMANDS.map((tool) => (
              <button
                key={tool}
                type="button"
                className="text-button"
                disabled={toolsBusy || !toolAvailable(agents, tool)}
                onClick={() => onStartTool(tool)}
              >
                {toolDetails[tool].menuLabel}
              </button>
            ))}
          </div>
        </SettingSection>
      ) : null}
    </>
  );
}

export function TerminalTab({ settings, update }: TabProps) {
  const { terminal } = settings;
  return (
    <>
      <h2>터미널</h2>
      <p className="settings-hint">열려 있는 모든 세션에 바로 반영됩니다.</p>
      <SettingSection title="글꼴">
        <SettingRow label="글꼴" htmlFor="settings-font-family">
          <input
            id="settings-font-family"
            type="text"
            defaultValue={terminal.fontFamily}
            onBlur={(event) => {
              const next = event.target.value.trim();
              if (next.length > 0 && next !== terminal.fontFamily) update({ terminal: { fontFamily: next } });
            }}
          />
        </SettingRow>
        <NumberRow
          id="settings-font-size"
          label="글꼴 크기"
          value={terminal.fontSize}
          range={TERMINAL_FONT_SIZE_RANGE}
          step={1}
          onChange={(fontSize) => update({ terminal: { fontSize } })}
        />
        <NumberRow
          id="settings-line-height"
          label="행간"
          value={terminal.lineHeight}
          range={TERMINAL_LINE_HEIGHT_RANGE}
          step={0.05}
          onChange={(lineHeight) => update({ terminal: { lineHeight } })}
        />
      </SettingSection>
      <SettingSection title="커서와 기록">
        <SelectRow
          id="settings-cursor-style"
          label="커서 스타일"
          value={terminal.cursorStyle}
          options={[
            { value: "bar", label: "bar" },
            { value: "block", label: "block" },
            { value: "underline", label: "underline" },
          ]}
          onChange={(cursorStyle) => update({ terminal: { cursorStyle } })}
        />
        <ToggleRow
          id="settings-cursor-blink"
          label="커서 깜빡임"
          checked={terminal.cursorBlink}
          onChange={(cursorBlink) => update({ terminal: { cursorBlink } })}
        />
        <NumberRow
          id="settings-scrollback"
          label="스크롤백(줄)"
          value={terminal.scrollback}
          range={TERMINAL_SCROLLBACK_RANGE}
          step={1_000}
          onChange={(scrollback) => update({ terminal: { scrollback: Math.floor(scrollback) } })}
        />
      </SettingSection>
    </>
  );
}

const STATUS_LABELS: Array<{ status: NotifiableStatus; label: string }> = [
  { status: "awaiting-input", label: "입력 대기" },
  { status: "awaiting-approval", label: "승인 대기" },
  { status: "exited", label: "종료" },
  { status: "error", label: "오류" },
];

export function NotificationsTab({ settings, update }: TabProps) {
  const { notifications } = settings;
  const until = notifications.snoozedUntil;
  const snoozed = until !== null && Date.parse(until) > Date.now();
  return (
    <>
      <h2>알림</h2>
      <p className="settings-hint">배지와 트레이 표시는 이 설정과 무관하게 동작합니다.</p>
      <SettingSection title="데스크톱 알림">
        <ToggleRow
          id="settings-desktop-notifications"
          label="데스크톱 알림"
          checked={notifications.desktop}
          onChange={(desktop) => update({ notifications: { desktop } })}
        />
        {STATUS_LABELS.map(({ status, label }) => (
          <ToggleRow
            key={status}
            id={`settings-notify-${status}`}
            label={label}
            checked={notifications.statuses[status]}
            onChange={(next) => update({ notifications: { statuses: { [status]: next } } })}
          />
        ))}
        {notifications.mutedProjectIds.length > 0 ? (
          <SettingRow label={`알림 꺼둔 폴더 ${notifications.mutedProjectIds.length}개`}>
            <button type="button" className="text-button compact" onClick={() => update({ notifications: { mutedProjectIds: [] } })}>
              모두 다시 켜기
            </button>
          </SettingRow>
        ) : null}
      </SettingSection>
      <SettingSection
        title="방해 금지"
        hint="이 동안에는 데스크톱 알림만 멈춥니다. 트레이의 알림 메뉴로도 끄고 켤 수 있습니다."
      >
        <ToggleRow
          id="settings-quiet-hours"
          label="방해 금지 시간"
          checked={notifications.quietHours.enabled}
          onChange={(enabled) => update({ notifications: { quietHours: { enabled } } })}
        />
        <SettingRow label="매일">
          <span className="settings-key-controls">
            <input
              type="time"
              aria-label="방해 금지 시작"
              value={notifications.quietHours.start}
              disabled={!notifications.quietHours.enabled}
              onChange={(event) => {
                if (event.target.value) update({ notifications: { quietHours: { start: event.target.value } } });
              }}
            />
            <span>부터</span>
            <input
              type="time"
              aria-label="방해 금지 끝"
              value={notifications.quietHours.end}
              disabled={!notifications.quietHours.enabled}
              onChange={(event) => {
                if (event.target.value) update({ notifications: { quietHours: { end: event.target.value } } });
              }}
            />
            <span>까지</span>
          </span>
        </SettingRow>
        <SettingRow
          label={
            snoozed
              ? `${new Date(until).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}까지 알림을 끕니다`
              : "지금 잠깐 조용히"
          }
        >
          {snoozed ? (
            <button type="button" className="text-button compact" onClick={() => update({ notifications: { snoozedUntil: null } })}>
              다시 켜기
            </button>
          ) : (
            <button
              type="button"
              className="text-button compact"
              onClick={() => update({ notifications: { snoozedUntil: new Date(Date.now() + 60 * 60_000).toISOString() } })}
            >
              1시간 끄기
            </button>
          )}
        </SettingRow>
      </SettingSection>
    </>
  );
}

export function UsageTab({ settings, update }: TabProps) {
  const { usage } = settings;
  return (
    <>
      <h2>사용량</h2>
      <p className="settings-hint">
        상단 바 오른쪽에 Claude·Codex·Antigravity의 5시간 한도가 몇 퍼센트 남았는지 보입니다. 주간 한도는 60% 넘게 썼을 때만 나타나고, 게이지를 누르면 전부 보입니다.
      </p>
      <SettingSection title="게이지">
        <ToggleRow
          id="settings-usage-enabled"
          label="상단 바에 사용량 게이지 표시"
          checked={usage.enabled}
          onChange={(enabled) => update({ usage: { enabled } })}
        />
        <ToggleRow
          id="settings-usage-notify"
          label="한도 90%를 넘으면 알림"
          checked={usage.notifyAt90}
          onChange={(notifyAt90) => update({ usage: { notifyAt90 } })}
        />
      </SettingSection>
      <SettingSection title="시스템 상태">
        <ToggleRow
          id="settings-system-monitor-enabled"
          label="상단 바에 CPU·RAM 막대 표시"
          checked={settings.systemMonitor.enabled}
          onChange={(enabled) => update({ systemMonitor: { enabled } })}
        />
        <p className="settings-hint">
          Windows에서만 보입니다. 막대를 누르면 CPU·메모리·GPU를 많이 쓰는 순서로 앱과 세션이 나오고, 거기서 바로 종료할 수 있습니다.
        </p>
      </SettingSection>
      <details className="settings-details">
        <summary>사용량을 읽는 방법</summary>
        <p className="settings-hint">
          Claude는 로그인 토큰으로 Anthropic 사용량 API를, Antigravity는 agy usage 명령을 씁니다(각각 세션이 있는 동안
          5분마다). Codex는 이 PC의 세션 기록을 읽습니다. 게이지의 새로 읽기는 세션이 없어도 바로 읽습니다.
        </p>
      </details>
      {usage.enabled ? <UsageHistoryPanel /> : null}
    </>
  );
}

const FILE_OPEN_TARGETS: ReadonlyArray<{ value: FileOpenTarget; label: string }> = [
  { value: "in-app", label: "인앱" },
  { value: "os", label: "연결 프로그램" },
  { value: "vscode", label: "VS Code" },
];

// UI 힌트용 사본 — settings-types.ts의 FILE_OPEN_WITH_EXTENSION_PATTERN과 같은 규칙이다.
// 실제 검증은 메인 프로세스의 parseSettings가 맡으므로, 여기서 놓쳐도 저장 단계에서 걸러진다.
const FILE_EXTENSION_INPUT_PATTERN = /^[a-z0-9]{1,16}$/;

const cleanExtension = (raw: string): string => raw.trim().toLowerCase().replace(/^\./, "");

export function FilesTab({ settings, update }: TabProps) {
  const { files } = settings;
  const [newExtension, setNewExtension] = useState("");
  const [newOpenTarget, setNewOpenTarget] = useState<FileOpenTarget>("os");
  const entries = Object.entries(files.openWith);
  return (
    <>
      <h2>파일</h2>
      <p className="settings-hint">
        오른쪽 사이드바에서 파일을 더블클릭하거나 터미널의 경로를 Ctrl+클릭할 때 여는 방법입니다.
      </p>
      <SettingSection title="열기">
        <SelectRow
          id="settings-default-open-with"
          label="기본 열기"
          value={files.defaultOpenWith}
          options={FILE_OPEN_TARGETS}
          onChange={(defaultOpenWith) => update({ files: { defaultOpenWith } })}
        />
        <ToggleRow
          id="settings-unsupported-opens-with-os"
          label="미리보기가 안 되는 파일은 연결 프로그램으로 열기"
          hint="인앱으로 열 때만 해당합니다."
          checked={files.unsupportedOpensWithOs}
          onChange={(unsupportedOpensWithOs) => update({ files: { unsupportedOpensWithOs } })}
        />
      </SettingSection>
      <SettingSection title="확장자별 열기" hint="여기 적은 확장자는 기본 열기보다 먼저 따릅니다.">
        {entries.length === 0 ? <p className="settings-empty">지정된 확장자가 없습니다.</p> : null}
        {entries.map(([extension, openTarget]) => (
          <SettingRow key={extension} label={`.${extension}`}>
            <span className="settings-key-controls">
              <select
                aria-label={`.${extension} 여는 방법`}
                value={openTarget}
                onChange={(event) =>
                  update({ files: { openWith: { ...files.openWith, [extension]: event.target.value as FileOpenTarget } } })
                }
              >
                {FILE_OPEN_TARGETS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="text-button compact"
                onClick={() => {
                  const next = { ...files.openWith };
                  delete next[extension];
                  update({ files: { openWith: next } });
                }}
              >
                삭제
              </button>
            </span>
          </SettingRow>
        ))}
        <SettingRow label="확장자 추가" htmlFor="settings-new-extension">
          <span className="settings-key-controls">
            <input
              id="settings-new-extension"
              type="text"
              placeholder="예: pdf"
              value={newExtension}
              onChange={(event) => setNewExtension(event.target.value)}
            />
            <select
              aria-label="추가할 확장자를 여는 방법"
              value={newOpenTarget}
              onChange={(event) => setNewOpenTarget(event.target.value as FileOpenTarget)}
            >
              {FILE_OPEN_TARGETS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="text-button compact"
              disabled={!FILE_EXTENSION_INPUT_PATTERN.test(cleanExtension(newExtension))}
              onClick={() => {
                update({ files: { openWith: { ...files.openWith, [cleanExtension(newExtension)]: newOpenTarget } } });
                setNewExtension("");
              }}
            >
              추가
            </button>
          </span>
        </SettingRow>
      </SettingSection>
      <SettingSection title="탐색기">
        <ToggleRow
          id="settings-compact-folders"
          label="단일 하위 폴더 한 줄로 접기"
          hint="자식이 폴더 하나뿐인 경로를 a/b/c 한 줄로 보입니다."
          checked={files.compactFolders}
          onChange={(compactFolders) => update({ files: { compactFolders } })}
        />
      </SettingSection>
    </>
  );
}
