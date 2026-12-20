import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  DEFAULT_PROJECT_CATEGORIES,
  mergeSettingsPatch,
  notificationsMuted,
  parseSettings,
  resolveFileOpenTarget,
} from "./settings-types";

describe("parseSettings", () => {
  it("clamps the Duet watch interval to whole minutes in range", () => {
    expect(parseSettings({ general: { duetWatch: false, duetWatchMinutes: 12.7 } }).general).toMatchObject({
      duetWatch: false,
      duetWatchMinutes: 12,
    });
    expect(parseSettings({ general: { duetWatchMinutes: 999 } }).general.duetWatchMinutes).toBe(5);
    expect(parseSettings({ general: { duetWatchMinutes: "x" } }).general.duetWatchMinutes).toBe(5);
  });

  it("비서 우편함 폴더는 경로 문자열만 받고 빈 값은 자동 찾기로 되돌린다", () => {
    expect(parseSettings({ general: { assistantMailbox: false, assistantMailboxDir: " D:\\mail " } }).general).toMatchObject({
      assistantMailbox: false,
      assistantMailboxDir: "D:\\mail",
    });
    expect(parseSettings({ general: { assistantMailboxDir: "  " } }).general.assistantMailboxDir).toBeNull();
    expect(parseSettings({ general: { assistantMailboxDir: 3 } }).general.assistantMailboxDir).toBeNull();
  });

  it("비서에게 답할 때 여는 주소는 https만 받고, 비운 것은 비운 채로 둔다", () => {
    const links = (assistantReplyLinks: unknown) => parseSettings({ general: { assistantReplyLinks } }).general.assistantReplyLinks;
    expect(links({ pickle: "https://example.com/room", duet: null })).toEqual({
      pickle: "https://example.com/room",
      muse: null,
      duet: null,
      dots: "https://chatgpt.com/dots",
    });
    for (const unsafe of ["javascript:alert(1)", "http://example.com", "file:///C:/x", "https://id:pw@example.com", 3]) {
      expect(links({ duet: unsafe }).duet).toBeNull();
    }
  });

  it("빈 입력을 기본값으로 채운다 — settings.json 없는 기동은 오늘의 앱과 같다", () => {
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("not an object")).toEqual(DEFAULT_SETTINGS);
  });

  it("현행 하드코딩 값이 그대로 기본값이다", () => {
    // TerminalPane.tsx 생성자·notification 정책·index.ts 트레이 동작의 현행 리터럴.
    // renderer-typography.test.ts가 CONTENT_TYPOGRAPHY(13/1.25)를 같은 값으로 고정하고 있다.
    expect(DEFAULT_SETTINGS.terminal).toEqual({
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 10_000,
      cursorStyle: "bar",
      cursorBlink: false,
    });
    expect(DEFAULT_SETTINGS.general).toEqual({
      closeToTray: true,
      autoResumeSessions: true,
      autoCheckUpdates: true,
      summonShortcut: null,
      taskbarProgress: true,
      reduceMotion: false,
      jkMcp: true,
      repoSyncOnSessionStart: true,
      linearBrief: true,
      linearRecordReminder: true,
      duetWatch: true,
      duetWatchMinutes: 5,
      assistantMailbox: true,
      assistantMailboxDir: null,
      assistantReplyLinks: { pickle: null, muse: null, duet: "https://claude.ai/duet", dots: "https://chatgpt.com/dots" },
    });
    expect(DEFAULT_SETTINGS.notifications).toEqual({
      desktop: true,
      assistantMail: true,
      statuses: { "awaiting-input": true, "awaiting-approval": true, exited: false, error: false },
      quietHours: { enabled: false, start: "22:00", end: "08:00" },
      snoozedUntil: null,
      mutedProjectIds: [],
    });
    expect(DEFAULT_SETTINGS.language).toBe("ko");
    expect(DEFAULT_SETTINGS.keybindings).toEqual({});
    expect(DEFAULT_SETTINGS.files).toEqual({
      defaultOpenWith: "os",
      openWith: {},
      unsupportedOpensWithOs: true,
      compactFolders: true,
    });
  });

  it("Linear 플래그는 불리언만 받고 아니면 기본값(true)으로 되돌린다", () => {
    const parsed = parseSettings({ general: { linearBrief: false, linearRecordReminder: "no" } });
    expect(parsed.general.linearBrief).toBe(false);
    expect(parsed.general.linearRecordReminder).toBe(true);
  });

  it("모르는 필드는 버리고, 범위 밖·타입 불일치 값은 필드 단위로 기본값에 되돌린다", () => {
    const parsed = parseSettings({
      language: "fr",
      unknownField: true,
      terminal: { fontSize: 200, scrollback: "많이", cursorStyle: "beam", fontFamily: "D2Coding" },
      notifications: { desktop: "yes", statuses: { exited: true } },
    });
    expect(parsed.language).toBe("ko");
    expect(parsed.terminal.fontSize).toBe(13);
    expect(parsed.terminal.scrollback).toBe(10_000);
    expect(parsed.terminal.cursorStyle).toBe("bar");
    expect(parsed.terminal.fontFamily).toBe("D2Coding");
    expect(parsed.notifications.desktop).toBe(true);
    expect(parsed.notifications.statuses.exited).toBe(true);
    expect("unknownField" in parsed).toBe(false);
  });

  it("keybindings는 짧은 문자열과 null만 남긴다", () => {
    const parsed = parseSettings({
      keybindings: { "view.quick-open": "Ctrl+K", "session.refresh": null, "view.zoom-in": 3 },
    });
    expect(parsed.keybindings).toEqual({ "view.quick-open": "Ctrl+K", "session.refresh": null });
  });

  it("files.openWith는 유효한 키·값 쌍만 남기고 나머지는 버린다", () => {
    const parsed = parseSettings({
      files: {
        openWith: {
          md: "os",
          PDF: "os", // 대문자 키는 패턴에 안 맞아 버려진다
          "": "os", // 빈 키
          "toolongextensionx": "os", // 16자 초과
          js: "not-a-target", // 값이 유니온 밖
          exe: "vscode",
        },
        unsupportedOpensWithOs: false,
      },
    });
    expect(parsed.files.openWith).toEqual({ md: "os", exe: "vscode" });
    expect(parsed.files.unsupportedOpensWithOs).toBe(false);
  });

  it("files.openWith 항목 수는 상한을 넘지 않는다", () => {
    const openWith: Record<string, string> = {};
    for (let i = 0; i < 250; i++) openWith[`ext${i}`.slice(0, 16)] = "os";
    const parsed = parseSettings({ files: { openWith } });
    expect(Object.keys(parsed.files.openWith).length).toBeLessThanOrEqual(200);
  });

  it("files가 빠지면 기본값을 쓴다", () => {
    expect(parseSettings({ language: "en" }).files).toEqual(DEFAULT_SETTINGS.files);
  });

  it("files.defaultOpenWith는 유효한 대상만 받고, 아니면 연결 프로그램으로 되돌린다", () => {
    expect(parseSettings({ files: { defaultOpenWith: "in-app" } }).files.defaultOpenWith).toBe("in-app");
    expect(parseSettings({ files: { defaultOpenWith: "browser" } }).files.defaultOpenWith).toBe("os");
  });
});

describe("resolveFileOpenTarget", () => {
  const files = { defaultOpenWith: "os" as const, openWith: { md: "in-app" as const }, unsupportedOpensWithOs: true, compactFolders: true };

  it("확장자별 지정이 기본값보다 우선한다", () => {
    expect(resolveFileOpenTarget(files, "md")).toBe("in-app");
    expect(resolveFileOpenTarget(files, "html")).toBe("os");
    expect(resolveFileOpenTarget(files, null)).toBe("os");
  });

  it("호출한 쪽의 fallback은 기본값만 대신하고 확장자별 지정은 넘지 않는다", () => {
    expect(resolveFileOpenTarget(files, "html", "in-app")).toBe("in-app");
    expect(resolveFileOpenTarget({ ...files, openWith: { md: "vscode" } }, "md", "in-app")).toBe("vscode");
  });
});

describe("mergeSettingsPatch", () => {
  it("부분 패치는 깊이 병합하고 keybindings는 통째로 교체한다", () => {
    const base = parseSettings({ keybindings: { "view.quick-open": "Ctrl+K" } });
    const merged = mergeSettingsPatch(base, {
      terminal: { fontSize: 16 },
      keybindings: { "session.refresh": null },
    });
    expect(merged.terminal.fontSize).toBe(16);
    expect(merged.terminal.lineHeight).toBe(1.25);
    expect(merged.keybindings).toEqual({ "session.refresh": null });
    expect(merged.general).toEqual(DEFAULT_SETTINGS.general);
  });

  it("keybindings가 빠진 패치는 기존 오버라이드를 유지한다", () => {
    const base = parseSettings({ keybindings: { "view.quick-open": "Ctrl+K" } });
    const merged = mergeSettingsPatch(base, { language: "en" });
    expect(merged.keybindings).toEqual({ "view.quick-open": "Ctrl+K" });
    expect(merged.language).toBe("en");
  });

  it("files.openWith는 통째로 교체하고, 빠진 패치는 기존 값을 유지한다", () => {
    const base = parseSettings({ files: { openWith: { md: "os" }, unsupportedOpensWithOs: false } });
    const merged = mergeSettingsPatch(base, { files: { openWith: { pdf: "os" } } });
    expect(merged.files.openWith).toEqual({ pdf: "os" });
    expect(merged.files.unsupportedOpensWithOs).toBe(false);

    const unchanged = mergeSettingsPatch(base, { language: "en" });
    expect(unchanged.files).toEqual(base.files);
  });
});

describe("projects 구분 설정", () => {
  it("기본 구분 목록은 범용값이고 기본 구분은 '기타'이며 색 4개가 서로 다르다", () => {
    expect(DEFAULT_PROJECT_CATEGORIES.map((category) => category.name)).toEqual(["업무", "개인", "연구", "기타"]);
    expect(DEFAULT_SETTINGS.projects.defaultCategory).toBe("기타");
    const colors = DEFAULT_PROJECT_CATEGORIES.map((category) => category.color);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it("projects가 없는 구버전 파일은 기본 구분 설정을 그대로 쓴다", () => {
    expect(parseSettings({}).projects).toEqual(DEFAULT_SETTINGS.projects);
  });

  it("이름 공백을 정리하고 중복을 버리며, 잘못된 색은 순환 기본값으로, 없는 기본 구분은 첫 항목으로 떨어진다", () => {
    const parsed = parseSettings({
      projects: {
        categories: [
          { name: " 업무 ", color: 2 },
          { name: "업무", color: 3 },
          { name: "", color: 1 },
          { name: "연구", color: 0 },
          { name: "기타", color: "파랑" },
        ],
        defaultCategory: "없는 것",
      },
    });
    expect(parsed.projects.categories).toEqual([
      { name: "업무", color: 2 },
      { name: "연구", color: 2 },
      { name: "기타", color: 3 },
    ]);
    expect(parsed.projects.defaultCategory).toBe("업무");
  });

  it("빈 구분 목록은 기본 목록으로 되돌아가고, 기본 목록에 있는 기본 구분은 유지된다", () => {
    const parsed = parseSettings({ projects: { categories: [], defaultCategory: "업무" } });
    expect(parsed.projects.categories).toEqual(DEFAULT_PROJECT_CATEGORIES);
    expect(parsed.projects.defaultCategory).toBe("업무");
  });

  it("patch로 지워진 기본 구분은 write 경로의 파서가 남은 목록의 첫 항목으로 되돌린다", () => {
    // json-store의 updateJsonStore가 mergeSettingsPatch 결과에도 parseSettings를 돌리므로,
    // 얕은 병합만으로 저장해도 디스크·current() 둘 다 정규화된 값을 갖는다.
    const merged = mergeSettingsPatch(DEFAULT_SETTINGS, {
      projects: { categories: [{ name: "업무", color: 1 }] },
    });
    expect(parseSettings(merged).projects.defaultCategory).toBe("업무");
  });

  it("projects 없는 패치는 기존 구분 목록을 유지한다", () => {
    const base = parseSettings({
      projects: { categories: [{ name: "커스텀", color: 3 }], defaultCategory: "커스텀" },
    });
    const merged = mergeSettingsPatch(base, { language: "en" });
    expect(merged.projects).toEqual(base.projects);
  });

  it("구분 이름은 32자로 잘린다", () => {
    const longName = "a".repeat(40);
    const parsed = parseSettings({ projects: { categories: [{ name: longName, color: 1 }] } });
    expect(parsed.projects.categories[0]!.name).toBe("a".repeat(32));
  });
});

describe("방해 금지", () => {
  const at = (hh: number, mm = 0) => new Date(2026, 8, 28, hh, mm);
  const withQuiet = (start: string, end: string, enabled = true) => ({
    ...DEFAULT_SETTINGS.notifications,
    quietHours: { enabled, start, end },
  });

  it("자정을 넘는 시간대를 한 구간으로 읽는다", () => {
    const night = withQuiet("22:00", "08:00");
    expect(notificationsMuted(night, at(23, 30))).toBe(true);
    expect(notificationsMuted(night, at(7, 59))).toBe(true);
    expect(notificationsMuted(night, at(8, 0))).toBe(false);
    expect(notificationsMuted(night, at(21, 59))).toBe(false);
  });

  it("같은 날 안의 시간대, 꺼진 시간대, 시작과 끝이 같은 시간대", () => {
    const meeting = withQuiet("13:00", "14:30");
    expect(notificationsMuted(meeting, at(13, 0))).toBe(true);
    expect(notificationsMuted(meeting, at(14, 30))).toBe(false);
    expect(notificationsMuted(withQuiet("13:00", "14:30", false), at(13, 30))).toBe(false);
    expect(notificationsMuted(withQuiet("09:00", "09:00"), at(9, 0))).toBe(false);
  });

  it("일시 중지는 그 시각까지만 알림을 끈다", () => {
    const snoozed = { ...DEFAULT_SETTINGS.notifications, snoozedUntil: at(15).toISOString() };
    expect(notificationsMuted(snoozed, at(14, 59))).toBe(true);
    expect(notificationsMuted(snoozed, at(15, 0))).toBe(false);
  });

  it("잘못된 시각과 일시 중지 값은 기본값으로 되돌린다", () => {
    const parsed = parseSettings({
      notifications: { quietHours: { enabled: true, start: "25:00", end: "7:5" }, snoozedUntil: "언젠가" },
    });
    expect(parsed.notifications.quietHours).toEqual({ enabled: true, start: "22:00", end: "08:00" });
    expect(parsed.notifications.snoozedUntil).toBeNull();
  });

  it("patch는 시간대를 필드 단위로 합치고, 일시 중지는 null로 풀 수 있다", () => {
    const snoozed = mergeSettingsPatch(DEFAULT_SETTINGS, {
      notifications: { quietHours: { enabled: true }, snoozedUntil: "2026-09-28T06:00:00.000Z" },
    });
    expect(snoozed.notifications.quietHours).toEqual({ enabled: true, start: "22:00", end: "08:00" });
    expect(snoozed.notifications.snoozedUntil).toBe("2026-09-28T06:00:00.000Z");
    expect(mergeSettingsPatch(snoozed, { notifications: { snoozedUntil: null } }).notifications.snoozedUntil).toBeNull();
  });
});

describe("팬아웃 템플릿", () => {
  it("기본값은 빈 목록이고, 이름이 비었거나 겹치거나 본문이 빈 항목은 버린다", () => {
    expect(DEFAULT_SETTINGS.fanOut).toEqual({ templates: [] });
    const parsed = parseSettings({
      fanOut: {
        templates: [
          { name: " 테스트 ", text: "npm test를 돌리고 실패를 고쳐" },
          { name: "테스트", text: "중복" },
          { name: "", text: "이름 없음" },
          { name: "빈 본문", text: "   " },
          { name: 3, text: "숫자 이름" },
        ],
      },
    });
    expect(parsed.fanOut.templates).toEqual([{ name: "테스트", text: "npm test를 돌리고 실패를 고쳐" }]);
  });

  it("patch는 목록을 통째로 바꾼다", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { fanOut: { templates: [{ name: "리뷰", text: "변경을 리뷰해" }] } });
    expect(next.fanOut.templates).toEqual([{ name: "리뷰", text: "변경을 리뷰해" }]);
    expect(mergeSettingsPatch(next, { fanOut: { templates: [] } }).fanOut.templates).toEqual([]);
  });
});

describe("테마", () => {
  it("기본은 다크이고, 모르는 값은 다크로 되돌리며, patch로 바꾼다", () => {
    expect(DEFAULT_SETTINGS.appearance).toEqual({ theme: "dark", effects: "rich", density: "comfortable", claudeTheme: true });
    expect(parseSettings({ appearance: { theme: "sepia" } }).appearance.theme).toBe("dark");
    expect(parseSettings({ appearance: { theme: "system" } }).appearance.theme).toBe("system");
    expect(mergeSettingsPatch(DEFAULT_SETTINGS, { appearance: { theme: "light" } }).appearance.theme).toBe("light");
  });

  it("Claude Code 테마 따라가기는 기본으로 켜져 있고, 끈 값을 기억한다", () => {
    expect(parseSettings({}).appearance.claudeTheme).toBe(true);
    expect(parseSettings({ appearance: { claudeTheme: "yes" } }).appearance.claudeTheme).toBe(true);
    expect(parseSettings({ appearance: { claudeTheme: false } }).appearance.claudeTheme).toBe(false);
    expect(mergeSettingsPatch(DEFAULT_SETTINGS, { appearance: { claudeTheme: false } }).appearance).toMatchObject({
      theme: "dark",
      claudeTheme: false,
    });
  });
});

describe("remote settings", () => {
  it("defaults to off on port 47821", () => {
    expect(parseSettings(undefined).remote).toEqual({ enabled: false, port: 47821 });
  });

  it("keeps a valid saved value and drops out-of-range ports", () => {
    expect(parseSettings({ remote: { enabled: true, port: 50000 } }).remote).toEqual({ enabled: true, port: 50000 });
    expect(parseSettings({ remote: { enabled: true, port: 80 } }).remote.port).toBe(47821);
    expect(parseSettings({ remote: { enabled: "yes", port: 50000.5 } }).remote).toEqual({ enabled: false, port: 47821 });
  });

  it("merges a partial patch", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { remote: { enabled: true } });
    expect(next.remote).toEqual({ enabled: true, port: 47821 });
  });
});

describe("구분 코드", () => {
  it("대문자 한 글자만 남기고 소문자는 올리며, 겹치는 코드는 뒤의 것을 버린다", () => {
    const parsed = parseSettings({
      projects: {
        categories: [
          { name: "정부과제", color: 1, code: "G" },
          { name: "외주용역", color: 2, code: "o" },
          { name: "연구개발", color: 3, code: "GG" },
          { name: "개인", color: 4, code: "G" },
          { name: "기타", color: 5 },
        ],
        defaultCategory: "기타",
      },
    });
    // folderTemplates가 없는 구버전 설정이라 G·O 코드는 과제형 템플릿을 기본값으로 받는다.
    expect(parsed.projects.categories).toEqual([
      { name: "정부과제", color: 1, code: "G", templateId: "project" },
      { name: "외주용역", color: 2, code: "O", templateId: "project" },
      { name: "연구개발", color: 3 },
      { name: "개인", color: 4 },
      { name: "기타", color: 5 },
    ]);
  });
});

describe("폴더 템플릿", () => {
  it("템플릿이 없던 설정은 기본 두 벌을 받고, 구분은 코드로 기본 템플릿을 정한다", () => {
    const parsed = parseSettings({
      projects: {
        categories: [
          { name: "정부과제", color: 1, code: "G" },
          { name: "연구개발", color: 3, code: "R" },
          { name: "개인", color: 4, code: "S" },
        ],
        defaultCategory: "정부과제",
      },
    });
    expect(parsed.projects.folderTemplates.map((template) => template.id)).toEqual(["minimal", "project"]);
    expect(parsed.projects.categories.map((category) => category.templateId)).toEqual(["project", "minimal", undefined]);
  });

  it("저장된 템플릿은 그대로 존중한다 — 다 지운 빈 목록도, 없는 템플릿을 가리키는 구분은 템플릿 없음으로", () => {
    const parsed = parseSettings({
      projects: {
        categories: [{ name: "정부과제", color: 1, code: "G", templateId: "project" }],
        defaultCategory: "정부과제",
        folderTemplates: [],
      },
    });
    expect(parsed.projects.folderTemplates).toEqual([]);
    expect(parsed.projects.categories).toEqual([{ name: "정부과제", color: 1, code: "G" }]);
  });

  it("손으로 고친 템플릿은 정리하고, 잘못된 id·겹치는 id·잘못된 경로는 버린다", () => {
    const parsed = parseSettings({
      projects: {
        folderTemplates: [
          { id: "a", name: "  가  ", folders: ["01_문서\\회의록", "01_문서/회의록", "../밖", "", 3] },
          { id: "a", name: "중복", folders: [] },
          { id: "공백 id", name: "x", folders: [] },
          { id: "b", name: "   ", folders: [] },
        ],
      },
    });
    expect(parsed.projects.folderTemplates).toEqual([{ id: "a", name: "가", folders: ["01_문서/회의록"] }]);
  });

  it("병합은 템플릿 목록을 통째로 바꾼다", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, {
      projects: { folderTemplates: [{ id: "x", name: "엑스", folders: ["a"] }] },
    });
    expect(next.projects.folderTemplates).toEqual([{ id: "x", name: "엑스", folders: ["a"] }]);
    expect(next.projects.categories).toEqual(DEFAULT_SETTINGS.projects.categories);
  });
});

describe("PC 루트", () => {
  it("기본값은 모두 null(자동 탐지)이고, 빈 문자열·문자열 아닌 값은 null로 되돌린다", () => {
    expect(DEFAULT_SETTINGS.pcRoots).toEqual({ dev: null, data: null, work: null, drive: null });
    const parsed = parseSettings({ pcRoots: { dev: "  D:\\dev ", data: "", work: 3, drive: "G:\\내 드라이브" } });
    expect(parsed.pcRoots).toEqual({ dev: "D:\\dev", data: null, work: null, drive: "G:\\내 드라이브" });
  });

  it("patch는 루트를 필드 단위로 합치고 null로 자동 탐지에 되돌린다", () => {
    const current = parseSettings({ pcRoots: { dev: "D:\\dev", drive: "G:\\내 드라이브" } });
    const merged = mergeSettingsPatch(current, { pcRoots: { dev: null, data: "D:\\data" } });
    expect(merged.pcRoots).toEqual({ dev: null, data: "D:\\data", work: null, drive: "G:\\내 드라이브" });
  });
});

describe("handoff 설정", () => {
  it("defaults handoff to record, publish and no PC name", () => {
    const defaults = { turnRecord: true, publish: true, pcName: null, excludedWorkProjects: [] };
    expect(DEFAULT_SETTINGS.handoff).toEqual(defaults);
    expect(parseSettings({}).handoff).toEqual(defaults);
    expect(parseSettings({ handoff: "x" }).handoff).toEqual(defaults);
  });

  it("reads an invalid pcName as null", () => {
    for (const bad of ["a".repeat(41), "a\tb", "   ", 3]) {
      expect(parseSettings({ handoff: { pcName: bad } }).handoff.pcName).toBeNull();
    }
    expect(parseSettings({ handoff: { pcName: "  집  " } }).handoff.pcName).toBe("집");
    expect(parseSettings({ handoff: { pcName: "a".repeat(40) } }).handoff.pcName).toBe("a".repeat(40));
  });

  it("keeps a non-boolean toggle at its default", () => {
    const parsed = parseSettings({ handoff: { turnRecord: "no", publish: false } });
    expect(parsed.handoff.turnRecord).toBe(true);
    expect(parsed.handoff.publish).toBe(false);
  });

  it("merges a handoff patch key by key", () => {
    const current = parseSettings({ handoff: { pcName: "집" } });
    const merged = mergeSettingsPatch(current, { handoff: { publish: false } });
    expect(merged.handoff).toEqual({ turnRecord: true, publish: false, pcName: "집", excludedWorkProjects: [] });
    expect(mergeSettingsPatch(merged, { handoff: { pcName: "" } }).handoff.pcName).toBeNull();
    expect(mergeSettingsPatch(merged, { handoff: { pcName: "  회사  " } }).handoff.pcName).toBe("회사");
  });

  it("reads excluded work projects as a deduplicated list of ids", () => {
    const parsed = parseSettings({ handoff: { excludedWorkProjects: ["w1", "", 3, "w2", "w1", "x".repeat(200)] } });
    expect(parsed.handoff.excludedWorkProjects).toEqual(["w1", "w2"]);
    expect(parseSettings({ handoff: { excludedWorkProjects: "w1" } }).handoff.excludedWorkProjects).toEqual([]);
  });

  it("replaces the excluded list as a whole on patch and keeps it otherwise", () => {
    const current = parseSettings({ handoff: { excludedWorkProjects: ["w1"] } });
    expect(mergeSettingsPatch(current, { handoff: { publish: false } }).handoff.excludedWorkProjects).toEqual(["w1"]);
    expect(mergeSettingsPatch(current, { handoff: { excludedWorkProjects: ["w2"] } }).handoff.excludedWorkProjects).toEqual(["w2"]);
    expect(mergeSettingsPatch(current, { handoff: { excludedWorkProjects: [] } }).handoff.excludedWorkProjects).toEqual([]);
  });
});

describe("files.compactFolders & notifications.mutedProjectIds", () => {
  it("defaults compactFolders to true and mutedProjectIds to empty", () => {
    expect(DEFAULT_SETTINGS.files.compactFolders).toBe(true);
    expect(DEFAULT_SETTINGS.notifications.mutedProjectIds).toEqual([]);
    expect(parseSettings({}).files.compactFolders).toBe(true);
    expect(parseSettings({}).notifications.mutedProjectIds).toEqual([]);
  });

  it("parses and merges compactFolders and deduplicated mutedProjectIds", () => {
    const parsed = parseSettings({
      files: { compactFolders: false },
      notifications: { mutedProjectIds: ["p1", "", 42, "p2", "p1"] },
    });
    expect(parsed.files.compactFolders).toBe(false);
    expect(parsed.notifications.mutedProjectIds).toEqual(["p1", "p2"]);

    const merged = mergeSettingsPatch(parsed, {
      files: { compactFolders: true },
      notifications: { mutedProjectIds: ["p3"] },
    });
    expect(merged.files.compactFolders).toBe(true);
    expect(merged.notifications.mutedProjectIds).toEqual(["p3"]);

    const untouched = mergeSettingsPatch(merged, { language: "en" });
    expect(untouched.files.compactFolders).toBe(true);
    expect(untouched.notifications.mutedProjectIds).toEqual(["p3"]);
  });
});
