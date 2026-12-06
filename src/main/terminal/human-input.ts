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
    ].join("|") +
    ")+$",
);

export function isHumanTerminalInput(data: string): boolean {
  return data !== "" && !AUTOMATIC_REPLY.test(data);
}
