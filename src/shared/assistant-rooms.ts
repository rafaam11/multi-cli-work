import { answersTo, isFollowedUp } from "./assistant-attention";
import { COMPOSE_ORDER, groupOf, groupOfTask, roomIdOf, SHARED_NOTE, type FollowUp } from "./assistant-compose";
import { isAssistantId, ME, type AssistantId, type AssistantMail } from "./assistant-types";

const DAY_MS = 24 * 60 * 60_000;

/** 무대와 "오간 일감"이 보는 보관 우편의 기간. 선 굵기(7일)와 24시간 다시 보기에 넉넉한 길이다. */
export const RECENT_DAYS = 8;
/** 내가 낀 보관 우편의 기간. 방에서 앞 대화를 보며 이어 말할 수 있게 더 오래 둔다. */
export const ROOM_DAYS = 30;

/** 보관한 우편의 이름에 적힌 날짜가 아직 그 기간 안인지. */
export function keepsArchived(file: string, days: number, now: number): boolean {
  return new Date(`${file.slice(0, 10)}T23:59:59`).getTime() >= now - days * DAY_MS;
}

/** 무대와 "오간 일감"에 보일 우편. 받은 편지함에 남은 것은 날짜와 상관없이 남긴다. */
export function recentMails(mails: readonly AssistantMail[], now: number): AssistantMail[] {
  return mails.filter((mail) => !mail.archived || keepsArchived(mail.file, RECENT_DAYS, now));
}

/** 한 번에 보낸 말 가운데 비서 한 명에게 간 우편. */
export interface RoomDelivery {
  assistant: AssistantId;
  mail: AssistantMail;
  /** 이 우편의 번호를 적은 답. 최근에 움직인 것부터. */
  replies: AssistantMail[];
  /** 같은 비서에게 그 뒤로 또 말했다. */
  followedUp: boolean;
}

/** 내 말 한 번. 여러 비서에게 갔어도 말풍선은 하나다. */
export interface RoomSaying {
  kind: "mine";
  group: string;
  message: string;
  urgent: boolean;
  /** 공유 회의록으로 넣은 말. 받은 비서가 이 방의 다른 비서 답까지 함께 받았다. */
  shared: boolean;
  sentAt: string;
  deliveries: RoomDelivery[];
}

export interface RoomAnswer {
  kind: "answer";
  assistant: AssistantId;
  mail: AssistantMail;
  /** 어느 말의 답인지. 그 비서가 받은 우편의 번호가 아니거나 그 우편이 이제 안 보이면 null. */
  saying: RoomSaying | null;
}

/** 첫 우편과 거기에 이어 말한 우편, 그 답. 저장하지 않고 우편 목록에서 매번 다시 만든다. */
export interface Room {
  /** 첫 우편의 묶음 번호. */
  id: string;
  title: string;
  assistants: AssistantId[];
  /** 마지막 말을 받은 비서. */
  lastTo: AssistantId[];
  entries: (RoomSaying | RoomAnswer)[];
  asked: number;
  /** 마지막으로 받은 우편에 답한 비서의 수. */
  answered: number;
  lastAt: string;
  lastAtExact: boolean;
  /** 첫 우편이 보관 기간을 지나 보이지 않는다. */
  cut: boolean;
}

const REQUEST_HEADING = "요청 사항";
const KNOWN_HEADING = "현재까지 확인한 내용";

/** 공유 회의록으로 넣은 우편인지. 저장하지 않고 우편에 적힌 문장으로 알아본다. */
export function isSharedMail(mail: Pick<AssistantMail, "sections">): boolean {
  return mail.sections.some((section) => section.heading === KNOWN_HEADING && section.body.trimStart().startsWith(SHARED_NOTE));
}

const inOrder = (ids: ReadonlySet<AssistantId>): AssistantId[] => COMPOSE_ORDER.filter((id) => ids.has(id));

const isLater = (left: string, right: string): boolean => new Date(left).getTime() > new Date(right).getTime();

/** 보관 폴더로 옮기는 동안에는 같은 우편이 두 곳에서 읽힌다. 옮겨 간 쪽만 남긴다. */
function onePerFile(mails: readonly AssistantMail[]): AssistantMail[] {
  const byFile = new Map<string, AssistantMail>();
  for (const mail of mails) if (mail.archived || !byFile.has(mail.file)) byFile.set(mail.file, mail);
  return [...byFile.values()];
}

function groupBy(mails: readonly AssistantMail[], keyOf: (mail: AssistantMail) => string | null): Map<string, AssistantMail[]> {
  const groups = new Map<string, AssistantMail[]>();
  for (const mail of mails) {
    const key = keyOf(mail);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(mail);
    else groups.set(key, [mail]);
  }
  return groups;
}

/** 방의 내 우편을 보낸 순서대로 말로 묶는다. 묶음 번호는 시각이라 글자 순서가 곧 시간 순서다. */
function sayingsOf(sent: readonly AssistantMail[], mails: readonly AssistantMail[]): RoomSaying[] {
  return [...groupBy(sent, groupOf)]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, together]) => {
      const deliveries = COMPOSE_ORDER.flatMap((assistant): RoomDelivery[] => {
        const mail = together.find((one) => one.to === assistant);
        return mail ? [{ assistant, mail, replies: answersTo(mail, mails), followedUp: isFollowedUp(mail, sent) }] : [];
      });
      const [{ mail: first }] = deliveries;
      return {
        kind: "mine",
        group,
        // 폰에는 본문 대신 안내 한 문단만 오기도 한다. 그때는 그 안내를 보인다.
        message: (first.sections.find((section) => section.heading === REQUEST_HEADING) ?? first.sections[0])?.body ?? "",
        urgent: deliveries.some(({ mail }) => mail.priority === "high"),
        shared: deliveries.some(({ mail }) => isSharedMail(mail)),
        sentAt: first.sentAt,
        deliveries,
      };
    });
}

interface Placed {
  entry: RoomSaying | RoomAnswer;
  at: string;
  exact: boolean;
}

/** 답에 날짜만 있으면 시각이 실제보다 이르다. 그 비서에게 한 말보다 앞에 놓이지 않게 한다. */
function placeAnswer(mail: AssistantMail, sayings: readonly RoomSaying[], room: string, cut: boolean): Placed | null {
  const assistant = mail.from;
  if (mail.to !== ME || mail.parentTask === null || !isAssistantId(assistant)) return null;
  const received = sayings.flatMap((saying) =>
    saying.deliveries.filter((delivery) => delivery.assistant === assistant).map((delivery) => ({ saying, taskId: delivery.mail.taskId })),
  );
  if (received.length === 0) return null;
  const saying = received.find(({ taskId }) => taskId === mail.parentTask)?.saying ?? null;
  const inRoom =
    saying !== null ||
    groupOfTask(mail.parentTask) === room ||
    sayings.some(({ deliveries }) => deliveries.some((delivery) => delivery.mail.taskId === mail.parentTask));
  if (!inRoom) return null;
  // 첫 우편이 안 보이는 방에서는 그 비서가 처음 받은 우편도 모르므로 온 시각 그대로 둔다.
  const floor = saying?.sentAt ?? (cut ? null : received[0].saying.sentAt);
  return {
    entry: { kind: "answer", assistant, mail, saying },
    at: floor !== null && isLater(floor, mail.sentAt) ? floor : mail.sentAt,
    exact: mail.sentAtExact,
  };
}

function comparePlaced(left: Placed, right: Placed): number {
  const apart = new Date(left.at).getTime() - new Date(right.at).getTime();
  if (apart !== 0) return apart;
  if (left.entry.kind === "mine") return right.entry.kind === "mine" ? left.entry.group.localeCompare(right.entry.group) : -1;
  return right.entry.kind === "mine" ? 1 : left.entry.mail.file.localeCompare(right.entry.mail.file);
}

function buildRoom(id: string, sent: readonly AssistantMail[], mails: readonly AssistantMail[]): Room {
  const sayings = sayingsOf(sent, mails);
  const cut = sayings[0].group !== id;
  const placed = [
    ...sayings.map((saying): Placed => ({ entry: saying, at: saying.sentAt, exact: saying.deliveries[0].mail.sentAtExact })),
    ...mails.flatMap((mail) => placeAnswer(mail, sayings, id, cut) ?? []),
  ].sort(comparePlaced);
  const last = placed[placed.length - 1];
  const deliveries = sayings.flatMap((saying) => saying.deliveries);
  const assistants = inOrder(new Set(deliveries.map(({ assistant }) => assistant)));
  return {
    id,
    title: sayings[0].deliveries[0].mail.title,
    assistants,
    lastTo: sayings[sayings.length - 1].deliveries.map(({ assistant }) => assistant),
    entries: placed.map(({ entry }) => entry),
    asked: assistants.length,
    answered: deliveries.filter((delivery) => !delivery.followedUp && delivery.replies.length > 0).length,
    lastAt: last.at,
    lastAtExact: last.exact,
    cut,
  };
}

/** 앱으로 보낸 우편을 방으로 묶는다. 마지막 말이나 답이 늦은 방부터. */
export function roomsOf(mails: readonly AssistantMail[]): Room[] {
  const each = onePerFile(mails);
  const sent = each.filter((mail) => isAssistantId(mail.to));
  return [...groupBy(sent, roomIdOf)]
    .map(([id, mine]) => buildRoom(id, mine, each))
    .sort((left, right) => new Date(right.lastAt).getTime() - new Date(left.lastAt).getTime() || right.id.localeCompare(left.id));
}

const mailsIn = (room: Room): AssistantMail[] =>
  room.entries.flatMap((entry) => (entry.kind === "mine" ? entry.deliveries.map(({ mail }) => mail) : [entry.mail]));

/** 이 우편이 보이는 방. 내 우편이든 답이든 찾는다. */
export function roomOfMail(mail: AssistantMail, rooms: readonly Room[]): Room | null {
  return rooms.find((room) => mailsIn(room).some(({ file }) => file === mail.file)) ?? null;
}

/**
 * 방에서 이어 말하는 우편이 가리킬 것. 우편이 하나도 안 보이는 방이면 null.
 * 다시 넣는 중이면 `group`의 우편과 그 답을 빼, 처음 넣을 때와 같은 내용이 나오게 한다.
 * `shared`(공유 회의록)면 그 비서 것만이 아니라 방에 보이는 모든 우편의 이름을 적는다. 처음 받는 비서도 같다.
 */
export function followUpFor(
  mails: readonly AssistantMail[],
  room: string,
  to: AssistantId,
  group: string | null,
  shared = false,
): FollowUp | null {
  const before = group === null ? mails : mails.filter((mail) => groupOf(mail) !== group);
  const found = roomsOf(before).find(({ id }) => id === room);
  if (!found) return null;
  const shown = mailsIn(found);
  const firsts = new Set(
    shown
      .flatMap((mail) => (mail.from === ME ? [mail.taskId, mail.parentTask] : []))
      .filter((taskId): taskId is string => groupOfTask(taskId) === room),
  );
  const parent = [to, ...COMPOSE_ORDER].map((assistant) => `${room}-${assistant}`).find((taskId) => firsts.has(taskId));
  if (parent === undefined) return null;
  if (shared) return { parent, files: shown.map(({ file }) => file), shared: true };
  return {
    parent,
    files: found.assistants.includes(to) ? shown.filter((mail) => mail.to === to || mail.from === to).map(({ file }) => file) : null,
  };
}
