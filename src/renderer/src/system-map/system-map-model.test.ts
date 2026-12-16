import { describe, expect, it } from "vitest";
import { node } from "./map-fixture";
import { buildSystemMap, edgePath, layoutSystemMap, linksOf } from "./system-map-model";

const services = [
  node("home-pc", { kind: "device", runs: ["desk"] }),
  node("helper", { kind: "agent", reads: ["shelf", "mail"], writes: ["shelf"] }),
  node("desk", { reads: ["shelf"] }),
  node("mail", { kind: "channel" }),
  node("shelf", { kind: "storage" }),
  node("old-bot", { kind: "agent", phase: "stopped", status: "중지", reads: ["shelf"] }),
  node("draft", { phase: "planned", status: "계획", writes: ["shelf"] }),
];

describe("buildSystemMap", () => {
  it("puts each kind in its lane and what stopped aside, without its lines", () => {
    const map = buildSystemMap(services);
    expect(map.lanes.map((lane) => lane.nodes.map((item) => item.id).sort())).toEqual([["home-pc"], ["helper"], ["desk", "draft"], ["mail"], ["shelf"]]);
    expect(map.stopped.map((item) => item.id)).toEqual(["old-bot"]);
    expect(map.edges).toEqual([
      { from: "home-pc", to: "desk", access: "run", reads: false },
      { from: "helper", to: "shelf", access: "write", reads: true },
      { from: "helper", to: "mail", access: "read", reads: true },
      { from: "desk", to: "shelf", access: "read", reads: true },
      { from: "draft", to: "shelf", access: "write", reads: false },
    ]);
  });

  it("adds the assistants and the mailbox this app knows of, marked as having no note", () => {
    const map = buildSystemMap([...services, node("mcw"), node("pickle", { kind: "agent", title: "피클" })], { assistantMailbox: true });
    const agents = map.lanes[1].nodes;
    expect(agents.map((item) => [item.title, item.assistant, item.note !== null]).sort()).toEqual([
      ["Claude Duet", "duet", false],
      ["GPT DOTS", "dots", false],
      ["Meta Muse", "muse", false],
      ["helper", null, true],
      ["피클", "pickle", true],
    ]);
    const mailbox = map.lanes[3].nodes.find((item) => item.title === "비서 우편함")!;
    expect(mailbox.note).toBeNull();
    const touching = map.edges.filter((edge) => edge.to === mailbox.id);
    // 비서 넷과 이 앱 모두 우편을 읽고 쓴다.
    expect(touching.filter((edge) => edge.access === "write")).toHaveLength(5);
    expect(touching.filter((edge) => edge.access === "read")).toEqual([]);
    expect(touching.find((edge) => edge.from === "mcw")).toMatchObject({ access: "write", reads: true });
  });

  it("uses the note once the assistant has one", () => {
    const map = buildSystemMap([node("claude-duet", { kind: "agent", title: "Duet", phase: "active" })], { assistantMailbox: true });
    expect(map.lanes[1].nodes.filter((item) => item.assistant === "duet").map((item) => item.id)).toEqual(["claude-duet"]);
  });

  it("says what runs now", () => {
    const map = buildSystemMap([node("mcw"), node("codex", { kind: "agent" })], { sessions: { total: 3, claude: 2, codex: 0 } });
    expect(map.lanes[2].nodes[0].live).toBe("세션 3개");
    expect(map.lanes[1].nodes[0].live).toBeNull();
  });
});

describe("linksOf", () => {
  it("names both ends of every line, with what it may do", () => {
    const map = buildSystemMap(services);
    const brief = (links: ReturnType<typeof linksOf>["reaches"]) => links.map((link) => [link.node.id, link.label]);
    expect(brief(linksOf(map, "helper").reaches)).toEqual([["shelf", "읽기와 쓰기"], ["mail", "읽기"]]);
    expect(brief(linksOf(map, "shelf").reachedBy)).toEqual([["helper", "읽기와 쓰기"], ["desk", "읽기"], ["draft", "쓰기"]]);
    expect(brief(linksOf(map, "desk").reachedBy)).toEqual([["home-pc", "실행"]]);
  });
});

describe("layoutSystemMap", () => {
  const many = [...services, ...Array.from({ length: 9 }, (_, index) => node(`agent${index}`, { kind: "agent", reads: ["shelf"] })), node("nas", { kind: "storage", reads: ["shelf"] })];

  it.each([760, 900, 1400])("keeps every node apart and inside %ipx", (width) => {
    const map = buildSystemMap(many);
    const { boxes, height } = layoutSystemMap(map, width);
    const placed = [...boxes.values()];
    expect(placed).toHaveLength(map.lanes.flatMap((lane) => lane.nodes).length);
    for (const box of placed) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      for (const other of placed) {
        if (other === box) continue;
        const apart = box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y || other.y + other.height <= box.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("draws a line between neighbours in one lane around them, inside the map", () => {
    const map = buildSystemMap(many);
    const { boxes } = layoutSystemMap(map, 900);
    const [shelf, nas] = [boxes.get("shelf")!, boxes.get("nas")!];
    expect(shelf.x).toBe(nas.x);
    const xs = [...edgePath(nas, shelf).matchAll(/(-?[\d.]+),/g)].map((match) => Number(match[1]));
    expect(Math.min(...xs)).toBeGreaterThan(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(nas.x);
  });
});
