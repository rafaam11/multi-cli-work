import { EMPTY_SYSTEM_MONITOR_STATE, type SystemMonitorState } from "@shared/system-monitor-types";
import { useEffect, useState } from "react";

/** 타이틀바의 CPU·RAM 수치. main이 2초마다, 창이 보일 때만 보낸다. */
export function useSystemMonitor(enabled: boolean): SystemMonitorState {
  const [state, setState] = useState<SystemMonitorState>(EMPTY_SYSTEM_MONITOR_STATE);

  useEffect(() => {
    if (!enabled) {
      setState(EMPTY_SYSTEM_MONITOR_STATE);
      return;
    }
    let disposed = false;
    void window.multiCliWork.systemMonitor
      .state()
      .then((next) => {
        if (!disposed) setState(next);
      })
      .catch(() => undefined);
    const unsubscribe = window.multiCliWork.systemMonitor.onChange(setState);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [enabled]);

  return state;
}
