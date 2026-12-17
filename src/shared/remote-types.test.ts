import { describe, expect, it } from "vitest";
import { parseRemoteClientMessage, REMOTE_PROTOCOL_VERSION } from "./remote-types";

describe("parseRemoteClientMessage", () => {
  it("accepts every well-formed client message", () => {
    const hello = { type: "hello", token: "t", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" };
    expect(parseRemoteClientMessage(JSON.stringify(hello))).toEqual(hello);
    expect(parseRemoteClientMessage('{"type":"list"}')).toEqual({ type: "list" });
    expect(parseRemoteClientMessage('{"type":"attach","sessionId":"s"}')).toEqual({ type: "attach", sessionId: "s" });
    expect(parseRemoteClientMessage('{"type":"detach","sessionId":"s"}')).toEqual({ type: "detach", sessionId: "s" });
    expect(parseRemoteClientMessage('{"type":"write","sessionId":"s","data":"x"}')).toEqual({
      type: "write",
      sessionId: "s",
      data: "x",
    });
    expect(parseRemoteClientMessage('{"type":"resize","sessionId":"s","cols":40,"rows":20}')).toEqual({
      type: "resize",
      sessionId: "s",
      cols: 40,
      rows: 20,
    });
    expect(parseRemoteClientMessage('{"type":"releaseSize","sessionId":"s"}')).toEqual({
      type: "releaseSize",
      sessionId: "s",
    });
  });

  it("rejects malformed input instead of throwing", () => {
    for (const raw of [
      "not json",
      "null",
      "[]",
      '{"type":"nope"}',
      '{"type":"attach"}',
      '{"type":"attach","sessionId":""}',
      '{"type":"write","sessionId":"s","data":5}',
      '{"type":"resize","sessionId":"s","cols":1.5,"rows":20}',
      '{"type":"hello","token":"t","protocolVersion":1,"mode":"status"}',
      '{"type":"hello","token":"","protocolVersion":1,"mode":"ui"}',
    ]) {
      expect(parseRemoteClientMessage(raw), raw).toBeNull();
    }
  });

  it("accepts the flow subscription messages", () => {
    expect(parseRemoteClientMessage('{"type":"flow-subscribe"}')).toEqual({ type: "flow-subscribe" });
    expect(parseRemoteClientMessage('{"type":"flow-unsubscribe","extra":1}')).toEqual({ type: "flow-unsubscribe" });
  });

  it("accepts the assistant messages and leaves the mail unchecked", () => {
    expect(parseRemoteClientMessage('{"type":"assistants-subscribe"}')).toEqual({ type: "assistants-subscribe" });
    expect(parseRemoteClientMessage('{"type":"assistants-unsubscribe"}')).toEqual({ type: "assistants-unsubscribe" });
    const send = { type: "assistants-send", requestId: "a1b2-c3_d4", run: "r1", mail: { to: "anyone" } };
    expect(parseRemoteClientMessage(JSON.stringify({ ...send, from: "pickle" }))).toEqual(send);
  });

  it("rejects an assistant mail without a usable request", () => {
    const send = { type: "assistants-send", requestId: "a1b2c3d4", run: "r1", mail: {} };
    for (const broken of [{ requestId: "a b" }, { requestId: "a b c d e" }, { requestId: "a".repeat(65) }, { run: "" }, { mail: "x" }]) {
      expect(parseRemoteClientMessage(JSON.stringify({ ...send, ...broken })), JSON.stringify(broken)).toBeNull();
    }
  });

  it("drops unknown extra fields", () => {
    expect(parseRemoteClientMessage('{"type":"list","extra":1}')).toEqual({ type: "list" });
  });

  it("accepts the session management messages", () => {
    expect(parseRemoteClientMessage('{"type":"catalog"}')).toEqual({ type: "catalog" });
    expect(parseRemoteClientMessage('{"type":"create","projectId":"p1","kind":"claude"}')).toEqual({
      type: "create",
      projectId: "p1",
      kind: "claude",
    });
    expect(parseRemoteClientMessage('{"type":"create","projectId":"p1","kind":"claude","cols":120,"rows":40}')).toEqual({
      type: "create",
      projectId: "p1",
      kind: "claude",
      cols: 120,
      rows: 40,
    });
    // 크기는 둘 다 맞을 때만 싣는다. 한쪽만 오거나 정수가 아니면 크기 없이 받는다 — 호스트 기본 크기로.
    for (const raw of [
      '{"type":"create","projectId":"p1","kind":"claude","cols":200}',
      '{"type":"create","projectId":"p1","kind":"claude","cols":0,"rows":40}',
      '{"type":"create","projectId":"p1","kind":"claude","cols":80.5,"rows":40}',
    ]) {
      expect(parseRemoteClientMessage(raw), raw).toEqual({ type: "create", projectId: "p1", kind: "claude" });
    }
    expect(parseRemoteClientMessage('{"type":"stop","sessionId":"s"}')).toEqual({ type: "stop", sessionId: "s" });
    expect(parseRemoteClientMessage('{"type":"resume","sessionId":"s","rows":9}')).toEqual({ type: "resume", sessionId: "s" });
    expect(parseRemoteClientMessage('{"type":"remove","sessionId":"s"}')).toEqual({ type: "remove", sessionId: "s" });
    expect(parseRemoteClientMessage('{"type":"shelf","sessionId":"s","shelf":"hidden"}')).toEqual({
      type: "shelf",
      sessionId: "s",
      shelf: "hidden",
    });
    expect(parseRemoteClientMessage('{"type":"shelf","sessionId":"s","shelf":"active"}')).toEqual({
      type: "shelf",
      sessionId: "s",
      shelf: "active",
    });
  });

  it("rejects session management messages it cannot act on", () => {
    for (const raw of [
      '{"type":"create","kind":"claude"}',
      '{"type":"create","projectId":"","kind":"claude"}',
      '{"type":"create","projectId":"p1"}',
      '{"type":"create","projectId":"p1","kind":"Claude"}',
      '{"type":"create","projectId":"p1","kind":"../x"}',
      `{"type":"create","projectId":"p1","kind":"${"a".repeat(33)}"}`,
      '{"type":"stop"}',
      '{"type":"resume","sessionId":""}',
      '{"type":"remove","sessionId":7}',
      '{"type":"shelf","sessionId":"s"}',
      '{"type":"shelf","sessionId":"s","shelf":"workspace"}',
      '{"type":"shelf","sessionId":"","shelf":"hidden"}',
    ]) {
      expect(parseRemoteClientMessage(raw), raw).toBeNull();
    }
  });

  it("accepts the rename message", () => {
    expect(parseRemoteClientMessage('{"type":"rename","sessionId":"s","name":""}')).toEqual({
      type: "rename",
      sessionId: "s",
      name: "",
    });
  });

  it("rejects the retired host-grid view messages and renames it cannot act on", () => {
    for (const raw of [
      // Remote screens no longer drive the host grid (2026-12-06 rebuild), so a view message is unknown.
      '{"type":"view","action":"layout","layoutId":"auto"}',
      '{"type":"view","action":"open","sessionId":"s1"}',
      '{"type":"rename","sessionId":"s"}',
      `{"type":"rename","sessionId":"s","name":"${"a".repeat(121)}"}`,
    ]) {
      expect(parseRemoteClientMessage(raw), raw).toBeNull();
    }
  });
});

describe("parseRemoteClientMessage detach keepSize", () => {
  it("parses keepSize only when it is true", () => {
    expect(parseRemoteClientMessage('{"type":"detach","sessionId":"s","keepSize":true}')).toEqual({ type: "detach", sessionId: "s", keepSize: true });
    expect(parseRemoteClientMessage('{"type":"detach","sessionId":"s","keepSize":1}')).toEqual({ type: "detach", sessionId: "s" });
  });
});
