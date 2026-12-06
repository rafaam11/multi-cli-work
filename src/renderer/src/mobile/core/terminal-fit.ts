export interface FitScheduler {
  schedule(): void;
  dispose(): void;
}

export interface FitSchedulerOptions {
  /** 크기를 관찰할 터미널 컨테이너. */
  target: Element;
  /** 측정 뒤 실제로 할 일. 한 묶음당 한 번만 불린다. */
  run(): void;
  /** 다음 프레임 뒤 마지막 신호로부터 기다리는 시간(ms). 기본 40. */
  delayMs?: number;
}

/**
 * 측정 신호(컨테이너 크기 변화, 명시 호출, 화면 배율 변화)를 한 줄로 모은다.
 * 한 묶음은 다음 애니메이션 프레임까지 모은 뒤 delayMs 만큼 더 기다렸다가 run을 한 번 부른다.
 */
export function createFitScheduler(options: FitSchedulerOptions): FitScheduler {
  const { target, run, delayMs = 40 } = options;
  let disposed = false;
  let frame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function schedule(): void {
    if (disposed) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      timer = setTimeout(() => {
        timer = null;
        if (!disposed) run();
      }, delayMs);
    });
  }

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(() => schedule());
    observer.observe(target);
  }

  // 화면 배율(DPR)이 바뀌면 해당 배율 쿼리가 change를 낸다. 새 배율로 다시 건다.
  let mql: MediaQueryList | null = null;
  const onRatioChange = (): void => {
    schedule();
    watchRatio();
  };
  function unwatchRatio(): void {
    mql?.removeEventListener("change", onRatioChange);
    mql = null;
  }
  function watchRatio(): void {
    unwatchRatio();
    if (disposed || typeof matchMedia !== "function") return;
    mql = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mql.addEventListener("change", onRatioChange);
  }
  watchRatio();

  return {
    schedule,
    dispose(): void {
      disposed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      if (timer !== null) clearTimeout(timer);
      frame = null;
      timer = null;
      observer?.disconnect();
      observer = null;
      unwatchRatio();
    },
  };
}
