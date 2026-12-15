import type { MultiCliWorkApi } from "@shared/api-types";
import type { DriveAlignChoices, DriveAlignPlan, DriveAlignProject } from "@shared/drive-types";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriveAlignDialog } from "./DriveAlignDialog";

afterEach(cleanup);

const ROOT = "G:\\내 드라이브";
const CATEGORIES = [
  { name: "연구개발", color: 1, code: "R" },
  { name: "개인", color: 2, code: "S" },
  { name: "우리", color: 3, code: "U" },
  { name: "기타", color: 4, code: "Z" },
];
const FOLDERS = [
  { name: "D_기타", code: "D" },
  { name: "D_도구", code: "D", parent: "D_수행프로젝트" },
  { name: "P_커리어", code: "P" },
  { name: "U_집", code: "U" },
];

function project(
  workProjectId: string,
  name: string,
  category: string,
  folder: string | null,
  rest: Partial<DriveAlignProject> = {},
): DriveAlignProject {
  return {
    workProjectId,
    name,
    category,
    folder: FOLDERS.find((entry) => entry.name === folder) ?? null,
    aligned: false,
    relinks: [],
    displayNames: [],
    missing: [],
    ...rest,
  };
}

const PROJECTS = [
  project("tool", "R_도구", "연구개발", "D_도구"),
  project("career", "S_커리어", "개인", "P_커리어", {
    relinks: [{ projectId: "cv", from: `${ROOT}\\S_커리어`, to: `${ROOT}\\P_커리어` }],
  }),
  project("etc", "Z_기타_회사", "기타", null, { missing: [`${ROOT}\\Z_기타_회사`] }),
  project("home", "U_집", "우리", "U_집", { aligned: true }),
];

function setup(projects: DriveAlignProject[] = PROJECTS, overrides: Partial<DriveAlignPlan> = {}) {
  const alignPlan = vi.fn(async (choices: DriveAlignChoices): Promise<DriveAlignPlan> => ({
    root: ROOT,
    available: true,
    folders: FOLDERS,
    categories: [
      { code: "P", name: "개인" },
      { code: "U", name: "우리" },
      { code: "D", name: "회사" },
    ],
    projects: projects.map((entry) => {
      const choice = choices[entry.workProjectId];
      return choice === undefined ? entry : { ...entry, folder: FOLDERS.find((folder) => folder.name === choice) ?? null };
    }),
    ...overrides,
  }));
  window.multiCliWork = { drive: { alignPlan } } as unknown as MultiCliWorkApi;
  const onApply = vi.fn().mockResolvedValue(undefined);
  render(<DriveAlignDialog categories={CATEGORIES} defaultCategory="기타" onApply={onApply} onClose={vi.fn()} />);
  return { alignPlan, onApply };
}

const row = (name: string) => screen.findByRole("row", { name: new RegExp(name) });
const applyButton = () => screen.getByRole("button", { name: /맞추기$/ });

describe("DriveAlignDialog", () => {
  it("맞출 것만 표로 보여 주고, 폴더를 찾은 것은 미리 골라 둔 채로 한 번에 적용한다", async () => {
    const { onApply } = setup();

    const tool = await row("R_도구");
    expect(within(tool).getByRole("checkbox")).toBeChecked();
    expect(within(tool).getByRole("combobox")).toHaveValue("D_도구");
    expect(within(tool).getByText("회사")).toBeInTheDocument();
    expect(within(await row("S_커리어")).getByText("다시 연결: P_커리어")).toBeInTheDocument();
    const etc = await row("Z_기타_회사");
    expect(within(etc).getByRole("checkbox")).toBeDisabled();
    expect(within(etc).getByText("못 찾음: Z_기타_회사")).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /U_집/ })).toBeNull();
    expect(screen.getByText(/이미 맞은 업무 프로젝트 1개/)).toBeInTheDocument();
    // 이미 맞은 업무 프로젝트의 폴더는 고를 수 없다.
    expect(within(tool).queryByRole("option", { name: /U_집/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "쓰지 않게 되는 구분 정리: 연구개발" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "2개 맞추기" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
    expect(onApply).toHaveBeenCalledWith({
      projects: [
        { workProjectId: "tool", folder: "D_도구" },
        { workProjectId: "career", folder: "P_커리어" },
      ],
      categories: [
        { code: "P", name: "개인" },
        { code: "U", name: "우리" },
        { code: "D", name: "회사" },
      ],
      removeUnusedCategories: true,
    });
  });

  it("못 찾은 업무 프로젝트는 폴더를 직접 고르면 다시 계산하고 함께 맞춘다", async () => {
    const { alignPlan, onApply } = setup();
    fireEvent.change(within(await row("Z_기타_회사")).getByRole("combobox"), { target: { value: "D_기타" } });

    await waitFor(() => expect(alignPlan).toHaveBeenLastCalledWith({ etc: "D_기타" }));
    fireEvent.click(await screen.findByRole("button", { name: "3개 맞추기" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
    expect(onApply.mock.calls[0]![0].projects).toContainEqual({ workProjectId: "etc", folder: "D_기타" });
  });

  it("체크를 풀면 그 업무 프로젝트는 빼고, 그 구분도 정리 대상에서 빠진다", async () => {
    setup();
    fireEvent.click(within(await row("R_도구")).getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "1개 맞추기" })).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: /쓰지 않게 되는 구분 정리/ })).toBeNull();
  });

  it("같은 폴더를 두 번 고르면 이유를 말하고 막는다", async () => {
    setup();
    fireEvent.change(within(await row("Z_기타_회사")).getByRole("combobox"), { target: { value: "D_도구" } });
    expect(await screen.findByText("업무 프로젝트 이름이 겹칩니다: D_도구")).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it("구분 이름을 고치면 표에도 반영하고, 비었거나 겹치면 막는다", async () => {
    setup();
    const tool = await row("R_도구");
    const name = screen.getByLabelText("D_ 구분 이름");

    fireEvent.change(name, { target: { value: "디지털" } });
    expect(within(tool).getByText("디지털")).toBeInTheDocument();
    expect(applyButton()).toBeEnabled();

    fireEvent.change(name, { target: { value: " " } });
    expect(screen.getByText("D_ 폴더의 구분 이름을 정해 주세요")).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();

    fireEvent.change(name, { target: { value: "개인" } });
    expect(screen.getByText("구분 이름이 겹칩니다: 개인")).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it("적용하다 실패하면 이유를 보여 주고 지금 상태로 다시 계산한다", async () => {
    const { alignPlan, onApply } = setup();
    onApply.mockRejectedValueOnce(new Error("폴더가 사라졌습니다"));
    fireEvent.click(await screen.findByRole("button", { name: "2개 맞추기" }));

    expect(await screen.findByText("폴더가 사라졌습니다")).toBeInTheDocument();
    await waitFor(() => expect(alignPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(applyButton()).toBeEnabled());
  });

  it("다 맞아 있으면 그렇게 말한다", async () => {
    setup([PROJECTS[3]!]);
    expect(await screen.findByText("모든 업무 프로젝트가 드라이브 이름과 맞습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "맞출 업무 프로젝트" })).toBeNull();
  });

  it("드라이브를 열 수 없으면 어디서 지정하는지 알려 준다", async () => {
    setup([], { available: false, folders: [], categories: [] });
    expect(await screen.findByText(/설정 › PC · 프로필에서 지정하세요/)).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });
});
