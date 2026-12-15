import type { GitGraphAppearance } from "@shared/git-graph-types";
import { useEffect, useState } from "react";
import { applyTheme, resolveTheme } from "../theme";
import { graphApi } from "./graph-api";

/** 앱 설정의 테마·시각 효과·움직임을 이 창에도 그대로 입힌다. CSS가 읽는 속성은 메인 창과 같다. */
export function useAppearance(): GitGraphAppearance {
  const [appearance, setAppearance] = useState<GitGraphAppearance>({ theme: "system", effects: "balanced", reduceMotion: false });
  const [known, setKnown] = useState(false);

  useEffect(() => {
    let stale = false;
    const apply = (next: GitGraphAppearance) => {
      if (stale) return;
      setAppearance(next);
      setKnown(true);
    };
    void graphApi().appearance().then(apply, () => undefined);
    const stop = graphApi().onAppearanceChange(apply);
    return () => {
      stale = true;
      stop();
    };
  }, []);

  const { theme, effects, reduceMotion } = appearance;
  useEffect(() => {
    // 답이 오기 전에는 지난번 테마(applyStoredTheme)를 그대로 둔다.
    if (!known) return;
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const apply = () => applyTheme(resolveTheme(theme, media?.matches ?? true));
    apply();
    if (theme !== "system" || !media) return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [known, theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.effects = effects;
    root.toggleAttribute("data-reduce-motion", reduceMotion);
  }, [effects, reduceMotion]);

  return appearance;
}
