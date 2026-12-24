import { describe, expect, test } from "bun:test";

import { memberIntervalReport } from "../helpers/swarm-member-intervals.js";

const started = (agentId: string, time: number, parentToolCallId = "call_wave") =>
  ({ type: "task.started", time, info: { kind: "agent", agentId, parentToolCallId } });
const terminated = (agentId: string, time: number, parentToolCallId = "call_wave") =>
  ({ type: "task.terminated", time, info: { kind: "agent", agentId, parentToolCallId } });
const prompt = (turnId: number, time: number, trigger = "normal") => ({ type: "turn.prompt", turnId, time, trigger });
const ended = (turnId: number, time: number) => ({ type: "turn.ended", turnId, time });

describe("swarm member intervals", () => {
  test("turns inside their member run, including a notification turn, are contained", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [started("agent-0", 100), started("agent-1", 110), terminated("agent-1", 300), terminated("agent-0", 900)] },
      { agent: "agent-0", events: [prompt(0, 120), ended(0, 200), prompt(1, 700, "notify"), ended(1, 850)] },
      { agent: "agent-1", events: [prompt(0, 130), ended(0, 290)] },
    ]);
    expect(report.outside).toEqual([]);
    expect(report.peakOpenMembers).toBe(2);
    expect(report.turns).toHaveLength(3);
  });

  test("a turn that starts after the member run resolved is reported", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [started("agent-0", 100), terminated("agent-0", 300)] },
      { agent: "agent-0", events: [prompt(0, 120), ended(0, 200), prompt(1, 700, "notify"), ended(1, 850)] },
    ]);
    expect(report.outside).toEqual([{ agent: "agent-0", turnId: 1, trigger: "notify", start: 700, end: 850 }]);
  });

  test("a turn still running when the member run resolved is reported", () => {
    const overlapping = memberIntervalReport([
      { agent: "main", events: [started("agent-0", 100), terminated("agent-0", 300)] },
      { agent: "agent-0", events: [prompt(0, 120), ended(0, 301)] },
    ]);
    expect(overlapping.outside.map((turn) => turn.turnId)).toEqual([0]);
    const unfinished = memberIntervalReport([
      { agent: "main", events: [started("agent-0", 100), terminated("agent-0", 300)] },
      { agent: "agent-0", events: [prompt(0, 120)] },
    ]);
    expect(unfinished.outside).toEqual([{ agent: "agent-0", turnId: 0, trigger: "normal", start: 120, end: undefined }]);
  });

  test("a child with no member run at all is reported", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [] },
      { agent: "agent-7", events: [prompt(0, 10), ended(0, 20)] },
    ]);
    expect(report.outside).toHaveLength(1);
  });

  test("a resumed child is judged against each of its member runs", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [
        started("agent-0", 100, "call_first"), terminated("agent-0", 200, "call_first"),
        started("agent-0", 400, "call_second"), terminated("agent-0", 500, "call_second"),
      ] },
      { agent: "agent-0", events: [prompt(0, 110), ended(0, 190), prompt(1, 410), ended(1, 490), prompt(2, 300, "notify"), ended(2, 350)] },
    ]);
    expect(report.members.map((member) => member.parentToolCallId)).toEqual(["call_first", "call_second"]);
    expect(report.outside.map((turn) => turn.turnId)).toEqual([2]);
    expect(report.peakOpenMembers).toBe(1);
  });

  test("a member that ends in the millisecond the next begins does not raise the peak", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [started("agent-0", 100), terminated("agent-0", 200), started("agent-1", 200), terminated("agent-1", 300)] },
    ]);
    expect(report.peakOpenMembers).toBe(1);
  });

  test("non-agent tasks and an unterminated member are handled", () => {
    const report = memberIntervalReport([
      { agent: "main", events: [
        { type: "task.started", time: 50, info: { kind: "process", agentId: "main" } },
        started("agent-0", 100),
      ] },
      { agent: "agent-0", events: [prompt(0, 120), ended(0, 9_000)] },
    ]);
    expect(report.members).toEqual([{ agent: "agent-0", parentToolCallId: "call_wave", start: 100, end: undefined }]);
    expect(report.outside).toEqual([]);
  });
});
