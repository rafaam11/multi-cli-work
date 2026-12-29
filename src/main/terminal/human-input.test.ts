import { describe, expect, it } from "vitest";
import { isHumanTerminalInput } from "./human-input";

describe("isHumanTerminalInput", () => {
  it("treats focus reports, device attributes, cursor reports and colour replies as automatic", () => {
    for (const data of [
      "\x1b[I",
      "\x1b[O\x1b[I",
      "\x1b[?1;2c",
      "\x1b[>0;276;0c",
      "\x1b[12;40R",
      "\x1b[0n",
      "\x1b]11;rgb:1010/1212/1414\x07",
      "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
      "\x1b[?1;2c\x1b[12;40R",
      "\x1b]12;rgb:ffff/ffff/ffff\x07",
      "\x1b[?12;40R",
      "\x1b[?0n",
      "\x1b[?2004;1$y",
      "\x1b[4;2$y",
      "\x1b[8;24;80t",
      "\x1bP1$r0m\x1b\\",
      "\x1bP1$r2 q\x1b\\\x1b[?1;2c",
    ]) {
      expect(isHumanTerminalInput(data), JSON.stringify(data)).toBe(false);
    }
  });

  it("treats typing, pastes, mouse and anything mixed with a reply as a person", () => {
    for (const data of ["a", "\r", "\x03", "\x1b[A", "\x1b[200~hi\x1b[201~", "\x1b[<0;10;5M", "x\x1b[I"]) {
      expect(isHumanTerminalInput(data), JSON.stringify(data)).toBe(true);
    }
  });

  it("treats an empty write as automatic", () => {
    expect(isHumanTerminalInput("")).toBe(false);
  });
});
