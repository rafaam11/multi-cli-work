import { LOADING_SYSTEM_MAP, type SystemMapSnapshot } from "@shared/system-map-types";
import { useCallback, useEffect, useState } from "react";

/** 홈을 닫았다 다시 열 때 빈 화면에서 시작하지 않도록 마지막 값을 들고 있는다. */
let last: SystemMapSnapshot = LOADING_SYSTEM_MAP;

/** 테스트용. */
export function resetSystemMap(): void {
  last = LOADING_SYSTEM_MAP;
}

/** 시스템 지도. 홈을 열 때마다 노트를 다시 읽는다. */
export function useSystemMap(): { map: SystemMapSnapshot; reload(): void } {
  const [map, setMap] = useState(last);
  const reload = useCallback(() => {
    void window.multiCliWork?.systemMap
      ?.read()
      .then((next) => {
        last = next;
        setMap(next);
      })
      .catch(() => undefined);
  }, []);
  useEffect(reload, [reload]);
  return { map, reload };
}
