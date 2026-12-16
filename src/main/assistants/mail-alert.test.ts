import { describe, expect, it } from "vitest";
import { EMPTY_ASSISTANT_SNAPSHOT, type AssistantMail, type AssistantSnapshot } from "../../shared/assistant-types";
import { mailAlertText, newMailAlerts } from "./mail-alert";

const NOW = new Date("2026-12-15T12:00:00.000Z").getTime();
const mail = (file: string, patch: Partial<AssistantMail> = {}): AssistantMail => ({
  file,
  archived: false,
  taskId: null,
  parentTask: null,
  from: "muse",
  to: "pickle",
  status: "pending",
  priority: null,
  title: "글감 확인",
  sentAt: "2026-12-15T11:00:00.000Z",
  sentAtExact: true,
  updatedAt: "2026-12-15T11:00:00.000Z",
  sections: [{ heading: "요청 사항", body: "본문은 알림에 싣지 않는다" }],
  ...patch,
});
const ready = (mails: AssistantMail[], folder = "D:\\mail"): AssistantSnapshot => ({ ...EMPTY_ASSISTANT_SNAPSHOT, state: "ready", folder, writable: true, checkedAt: "x", mails });
const files = (previous: AssistantSnapshot, next: AssistantSnapshot) => newMailAlerts(previous, next, NOW).map((item) => `${item.kind}:${item.mail.file}`);

describe("newMailAlerts", () => {
  it("tells me once when work stops, asks for approval or needs waking", () => {
    const before = ready([mail("a"), mail("b", { status: "review" })]);
    const after = ready([mail("a", { status: "blocked" }), mail("b", { status: "review" }), mail("c", { to: "duet" }), mail("d")]);
    expect(files(before, after)).toEqual(["blocked:a", "wake:c"]);
    expect(files(after, after)).toEqual([]);
  });

  it("tells me again when the same mail stops a second time", () => {
    const first = mail("a", { status: "blocked" });
    const again = mail("a", { status: "blocked", updatedAt: "2026-12-15T11:50:00.000Z" });
    expect(files(ready([first]), ready([again]))).toEqual(["blocked:a"]);
  });

  it("stays quiet about the list it starts with, another folder, and slow mail", () => {
    const stuck = ready([mail("a", { status: "blocked" })]);
    expect(files(EMPTY_ASSISTANT_SNAPSHOT, stuck)).toEqual([]);
    expect(files(ready([], "E:\\other"), stuck)).toEqual([]);
    const old = mail("a", { sentAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z" });
    expect(files(ready([]), ready([old]))).toEqual([]);
  });
});

describe("mailAlertText", () => {
  it("says who waits and for what, with the title only", () => {
    const [item] = newMailAlerts(ready([]), ready([mail("a", { status: "review" })]), NOW);
    expect(mailAlertText(item)).toEqual({ title: "피클, 승인을 기다립니다", body: "글감 확인" });
    const [wake] = newMailAlerts(ready([]), ready([mail("a", { to: "duet" })]), NOW);
    expect(mailAlertText(wake).title).toBe("Claude Duet, 깨워야 시작합니다");
  });
});
