// The host xterm answers terminal queries on its own and sends the answers through onData, the same
// path as typing. They reach the PTY but are not a person: counting them as input would take a
// device's size back or update presence every time a program asks the terminal something.
const AUTOMATIC_REPLY = new RegExp(
  "^(?:" +
    [
      "\\u001b\\[[IO]", // focus in/out
      "\\u001b\\[[?>][\\d;]*c", // device attributes (DA1/DA2)
      "\\u001b\\[\\??\\d+;\\d+R", // cursor position report, plain or DEC-private (also matches modified F3, accepted)
      "\\u001b\\[\\??\\d+n", // device status report, plain or DEC-private
      "\\u001b\\]1[012];[^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)", // OSC 10/11/12 colour replies
      "\\u001b\\[\\??\\d+;\\d+\\$y", // mode report (DECRPM)
      "\\u001b\\[8;\\d+;\\d+t", // window size report
      "\\u001bP[^\\u001b]*\\u001b\\\\", // DCS replies, e.g. a setting report (DECRQSS)
    ].join("|") +
    ")+$",
);

export function isHumanTerminalInput(data: string): boolean {
  return data !== "" && !AUTOMATIC_REPLY.test(data);
}
