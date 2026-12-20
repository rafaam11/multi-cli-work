import type { MultiCliWorkApi } from "@shared/api-types";
import type { DeliveryRecord } from "@shared/delivery-types";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeliveryPanel } from "./DeliveryPanel";

afterEach(cleanup);

function makeRecord(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: "d1",
    from: null,
    to: "s1",
    text: "hello",
    state: "held",
    reason: "working",
    createdAt: Date.now(),
    settledAt: null,
    ...overrides,
  };
}

describe("DeliveryPanel", () => {
  it("shows a batch '모두 지금 전달' button when held messages exist and calls deliveries.sendAll", async () => {
    const list = vi
      .fn<() => Promise<DeliveryRecord[]>>()
      .mockResolvedValueOnce([makeRecord({ id: "d1" }), makeRecord({ id: "d2", text: "world" })])
      .mockResolvedValueOnce([makeRecord({ id: "d1", state: "delivered", reason: null }), makeRecord({ id: "d2", text: "world", state: "delivered", reason: null })]);
    const sendAll = vi.fn(async () => []);
    window.multiCliWork = {
      deliveries: { list, send: vi.fn(), edit: vi.fn(), drop: vi.fn(), sendNow: vi.fn(), sendAll, move: vi.fn() },
    } as unknown as MultiCliWorkApi;

    render(<DeliveryPanel hidden={false} sessions={[]} onFocusSession={vi.fn()} />);

    const sendAllButton = await screen.findByRole("button", { name: "모두 지금 전달" });
    fireEvent.click(sendAllButton);

    await waitFor(() => expect(sendAll).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("button", { name: "모두 지금 전달" })).toBeNull());
  });
});
