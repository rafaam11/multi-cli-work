import fs from "node:fs/promises";
import path from "node:path";
import {
  groupOf,
  mailFileName,
  mailText,
  nextGroup,
  sameMail,
  type MailDraft,
  type SendMailInput,
  type SendMailOutcome,
  type SendMailResult,
} from "../../shared/assistant-compose";
import { followUpFor } from "../../shared/assistant-rooms";
import type { AssistantId, AssistantMail, AssistantSnapshot } from "../../shared/assistant-types";
import { ARCHIVE_FOLDER, hasRelayRules } from "./mailbox-reader";

/** 같은 이름이 이만큼 있으면 더 찾지 않는다. */
const MAX_COPIES = 99;

export interface MailboxWriterOptions {
  snapshot(): AssistantSnapshot;
  refresh(): Promise<AssistantSnapshot>;
  now?(): Date;
  /** 이미 있는 파일이면 `EEXIST`로 실패해야 한다. */
  writeFile?(target: string, text: string): Promise<void>;
  log?(message: string): void;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? "unknown";
/** 한글 이름은 조합형과 완성형이 섞일 수 있고, Windows는 대소문자를 가리지 않는다. */
const keyOf = (file: string) => file.normalize("NFC").toLowerCase();

/**
 * 방에서 이어 말하면 그 비서가 앞에서 주고받은 우편을 덧붙인다. 공유 회의록이면 방의 모든 우편을 덧붙인다.
 * 다시 넣을 때는 같은 묶음의 우편을 앞의 것으로 세지 않는다.
 */
function draftFor(input: SendMailInput, to: AssistantId, group: string, mails: readonly AssistantMail[]): MailDraft {
  const draft: MailDraft = { group, to, title: input.title, message: input.message, urgent: input.urgent };
  if (input.room === undefined) return draft;
  const followUp = followUpFor(mails, input.room, to, group, input.shared === true);
  if (!followUp) throw new Error("이 방의 우편을 찾지 못했습니다. 새 방에서 쓰세요.");
  return { ...draft, followUp };
}

/**
 * 우편함에 새 우편을 만든다. 하는 일은 그것뿐이다 — 있는 파일을 고치거나 옮기거나 지우지 않고, 폴더도 만들지 않는다.
 * 파일 이름에는 일감 주제가 들어 있어 로그와 오류 문구에 싣지 않는다.
 */
export class MailboxWriter {
  private readonly now: () => Date;
  private readonly writeFile: (target: string, text: string) => Promise<void>;
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: MailboxWriterOptions) {
    this.now = options.now ?? (() => new Date());
    this.writeFile = options.writeFile ?? ((target, text) => fs.writeFile(target, text, { encoding: "utf8", flag: "wx" }));
  }

  /** 앞 전송이 끝난 뒤 시작한다. 앞 우편이 스냅샷에 들어와야 묶음 번호가 겹치지 않는다. */
  send(input: SendMailInput): Promise<SendMailOutcome> {
    const sending = this.last.then(() => this.sendNow(input));
    this.last = sending.catch(() => undefined);
    return sending;
  }

  private async sendNow(input: SendMailInput): Promise<SendMailOutcome> {
    const { state, folder, mails } = this.options.snapshot();
    if (state !== "ready" || !folder) throw new Error("우편함이 연결되지 않았습니다.");
    const taken = await this.takenNames(folder);
    const group = input.group ?? nextGroup(this.now(), new Set(mails.flatMap((mail) => groupOf(mail) ?? [])));
    // 거절은 여기까지다. 첫 파일을 쓴 뒤의 실패는 던지지 않고 비서별 결과로 알린다.
    const drafts = input.to.map((to) => draftFor(input, to, group, mails));

    const results: SendMailResult[] = [];
    const codes: string[] = [];
    for (const draft of drafts) {
      const { to } = draft;
      try {
        results.push({ to, ...(await this.put(folder, draft, taken, input.group !== undefined)) });
      } catch (error) {
        codes.push(codeOf(error));
        results.push({ to, file: null, error: "failed" });
      }
    }
    if (codes.length > 0) this.options.log?.(`writing mail failed: ${codes.length} (${[...new Set(codes)].join(", ")})`);
    await this.options.refresh();
    return { group, results };
  }

  /** 받은 편지함과 보관 폴더에 있는 이름과 그 경로. 보관된 우편과 이름이 같으면 리더가 새 우편을 옮겨진 것으로 본다. */
  private async takenNames(folder: string): Promise<Map<string, string>> {
    const archive = path.join(folder, ARCHIVE_FOLDER);
    let inbox: string[];
    let archived: string[];
    try {
      inbox = await fs.readdir(folder);
      archived = await fs.readdir(archive).catch((error) => {
        if (codeOf(error) === "ENOENT") return [];
        throw error;
      });
    } catch {
      throw new Error("우편함 폴더를 열 수 없습니다.");
    }
    if (!hasRelayRules(inbox)) throw new Error("비서들의 우편함이 아닌 것 같습니다.");
    return new Map([
      ...archived.map((file) => [keyOf(file), path.join(archive, file)] as const),
      ...inbox.map((file) => [keyOf(file), path.join(folder, file)] as const),
    ]);
  }

  /** 빈 이름을 찾아 만든다. 다시 넣을 때는 앞서 만든 파일이 있는지 먼저 본다. */
  private async put(
    folder: string,
    draft: MailDraft,
    taken: ReadonlyMap<string, string>,
    retry: boolean,
  ): Promise<Pick<SendMailResult, "file" | "error">> {
    const text = mailText(draft);
    const ours = `task_id: ${draft.group}-${draft.to}`;
    for (let copy = 1; copy <= MAX_COPIES; copy += 1) {
      const file = mailFileName(draft, copy);
      let found = taken.get(keyOf(file));
      if (!found) {
        found = path.join(folder, file);
        try {
          await this.writeFile(found, text);
          return { file, error: null };
        } catch (error) {
          if (codeOf(error) !== "EEXIST") throw error;
        }
      }
      if (!retry) continue;
      const there = await fs.readFile(found, "utf8");
      if (sameMail(there, text)) return { file: path.basename(found), error: null };
      if (text.startsWith(there) || there.split(/\r?\n/).includes(ours)) return { file: path.basename(found), error: "conflict" };
    }
    throw Object.assign(new Error("no free name"), { code: "EEXIST" });
  }
}
