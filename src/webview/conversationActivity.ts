import type { ConversationActivity } from "../conversation";
import type { BackgroundBashOutputResult, BackgroundBashOutputStatus } from "../zcodeClient";
import { t } from "../i18n";
import { lucideIcon } from "../lucideIcons";

type BashOutputSnapshot = Extract<BackgroundBashOutputResult, { kind: "output" }>;
type BashOutputErrorKind = Exclude<BackgroundBashOutputResult["kind"], "output">;

interface InspectedBashState {
  workId: string;
  title: string;
  following: boolean;
  latest: BashOutputSnapshot | null;
  frozen: BashOutputSnapshot | null;
  error: BashOutputErrorKind | null;
  loading: boolean;
  inFlight: boolean;
  requestId: string;
  terminalConfirmed: boolean;
  needsFinalRead: boolean;
  previousScrollTop: number;
}

interface BashViewElements {
  workId: string;
  titleEl: HTMLSpanElement;
  backBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  errorBar: HTMLDivElement;
  errorText: HTMLSpanElement;
  retryBtn: HTMLButtonElement;
  statusBar: HTMLDivElement;
  statusWrap: HTMLSpanElement;
  statusDot: HTMLSpanElement;
  statusLabel: HTMLSpanElement;
  fileBtn: HTMLButtonElement;
  fileBtnLabel: HTMLSpanElement;
  scroll: HTMLDivElement;
  pre: HTMLPreElement;
  resumeBtn: HTMLButtonElement;
}

const BASH_STATUS_LABELS: Record<BackgroundBashOutputStatus, string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  timed_out: "已超时",
  cancelled: "已取消",
  spawn_error: "启动失败",
};

const BASH_ERROR_LABELS: Record<BashOutputErrorKind, string> = {
  unsupported: "当前桌面端版本不支持查看后台输出",
  unavailable: "该后台任务已不可用",
  read_failed: "读取后台输出失败",
};

export function conversationActivityControls(
  stop: (workId: string) => void,
  duration: (ms: number) => string,
  syncLayout: () => void,
  readBashOutput?: (workId: string, requestId: string) => void,
  openBashOutputFile?: (workId: string) => void,
) {
  const bar = document.getElementById("composer-activity")!;
  const panel = document.getElementById("composer-activity-panel")!;
  const buttons = {
    tasks: document.querySelector<HTMLButtonElement>("#activity-tasks")!,
    running: document.querySelector<HTMLButtonElement>("#activity-running")!,
  };
  const labels = { tasks: "任务清单", running: "后台活动" } as const;
  const pendingStops = new Set<string>();
  let activity: ConversationActivity = { tasks: [], running: [] };
  let activityKey = "";
  let open: keyof typeof buttons | undefined;
  let timer: number | undefined;
  let bashPollTimer: number | undefined;
  let bashReqSeq = 0;
  let inspectedBash: InspectedBashState | null = null;
  let bashView: BashViewElements | null = null;

  function stopBashPolling(): void {
    if (bashPollTimer !== undefined) {
      window.clearInterval(bashPollTimer);
      bashPollTimer = undefined;
    }
  }

  function closeInspectedBash(): void {
    stopBashPolling();
    inspectedBash = null;
    bashView = null;
    panel.classList.remove("bash-output-mode");
  }

  function requestBashOutput(force = false): void {
    const state = inspectedBash;
    if (!state || !readBashOutput) return;
    if (state.inFlight && !force) return;
    state.inFlight = true;
    state.needsFinalRead = false;
    state.requestId = `bash-out-${++bashReqSeq}`;
    readBashOutput(state.workId, state.requestId);
  }

  function startBashPolling(): void {
    stopBashPolling();
    if (!inspectedBash || inspectedBash.terminalConfirmed || inspectedBash.error) return;
    bashPollTimer = window.setInterval(() => {
      if (!inspectedBash || inspectedBash.terminalConfirmed || inspectedBash.error) {
        stopBashPolling();
        return;
      }
      requestBashOutput();
    }, 1000);
  }

  function openBashOutput(workId: string, title: string): void {
    stopBashPolling();
    open = "running";
    bashView = null;
    inspectedBash = {
      workId,
      title,
      following: true,
      latest: null,
      frozen: null,
      error: null,
      loading: true,
      inFlight: false,
      requestId: "",
      terminalConfirmed: false,
      needsFinalRead: false,
      previousScrollTop: 0,
    };
    render();
    panel.querySelector<HTMLElement>(".bash-output-scroll")?.focus({ preventScroll: true });
    requestBashOutput(true);
    startBashPolling();
    syncLayout();
  }

  function paintTimes(): void {
    const now = Date.now();
    for (const node of panel.querySelectorAll<HTMLElement>("[data-started-at]")) {
      node.textContent = t("已运行 {0}", { 0: duration(now - Number(node.dataset.startedAt)) });
    }
  }

  function resumeFollow(): void {
    if (!inspectedBash) return;
    inspectedBash.following = true;
    inspectedBash.frozen = null;
    patchBashView();
    if (!inspectedBash.terminalConfirmed && !inspectedBash.error) {
      requestBashOutput();
    }
  }

  function mountBashView(state: InspectedBashState): BashViewElements {
    panel.replaceChildren();
    panel.classList.add("bash-output-mode");
    panel.setAttribute("aria-labelledby", buttons.running.id);

    const head = document.createElement("div");
    head.className = "bash-output-head";
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "bash-output-icon-btn";
    backBtn.dataset.act = "bash-back";
    backBtn.innerHTML = lucideIcon("arrowLeft", { size: 13, strokeWidth: 1.8 });
    backBtn.onclick = () => {
      closeInspectedBash();
      if (activity.running.length === 0) open = undefined;
      render();
      syncLayout();
    };
    const titleEl = document.createElement("span");
    titleEl.className = "bash-output-title";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bash-output-icon-btn";
    closeBtn.dataset.act = "bash-close";
    closeBtn.innerHTML = lucideIcon("x", { size: 13, strokeWidth: 1.8 });
    closeBtn.onclick = () => {
      closeInspectedBash();
      open = undefined;
      render();
      syncLayout();
    };
    head.append(backBtn, titleEl, closeBtn);

    const errorBar = document.createElement("div");
    errorBar.className = "bash-output-error";
    errorBar.setAttribute("role", "alert");
    errorBar.hidden = true;
    const errorText = document.createElement("span");
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.dataset.act = "bash-retry";
    retryBtn.onclick = () => {
      if (!inspectedBash) return;
      inspectedBash.error = null;
      inspectedBash.loading = !inspectedBash.latest;
      patchBashView();
      requestBashOutput(true);
      if (!inspectedBash.terminalConfirmed) startBashPolling();
    };
    errorBar.append(errorText, retryBtn);

    const statusBar = document.createElement("div");
    statusBar.className = "bash-output-statusbar";
    statusBar.hidden = true;
    const statusWrap = document.createElement("span");
    statusWrap.className = "bash-output-status";
    statusWrap.setAttribute("role", "status");
    const statusDot = document.createElement("span");
    statusDot.className = "bash-output-dot";
    statusDot.setAttribute("aria-hidden", "true");
    const statusLabel = document.createElement("span");
    statusWrap.append(statusDot, statusLabel);

    const fileBtn = document.createElement("button");
    fileBtn.type = "button";
    fileBtn.className = "bash-output-file-link";
    fileBtn.dataset.act = "open-file";
    const fileBtnLabel = document.createElement("span");
    fileBtn.append(fileBtnLabel);
    fileBtn.insertAdjacentHTML("beforeend", lucideIcon("externalLink", { size: 11, strokeWidth: 1.8 }));
    fileBtn.onclick = () => {
      if (inspectedBash && openBashOutputFile) openBashOutputFile(inspectedBash.workId);
    };
    statusBar.append(statusWrap, fileBtn);

    const viewport = document.createElement("div");
    viewport.className = "bash-output-viewport";
    const scroll = document.createElement("div");
    scroll.className = "bash-output-scroll";
    scroll.tabIndex = 0;
    const pre = document.createElement("pre");
    pre.className = "bash-output-pre";
    scroll.append(pre);

    const resumeBtn = document.createElement("button");
    resumeBtn.type = "button";
    resumeBtn.className = "bash-output-resume";
    resumeBtn.dataset.act = "bash-resume";
    resumeBtn.hidden = true;
    resumeBtn.innerHTML = lucideIcon("arrowDown", { size: 13, strokeWidth: 1.8 });
    resumeBtn.onclick = resumeFollow;
    viewport.append(scroll, resumeBtn);

    scroll.addEventListener("scroll", () => {
      if (!inspectedBash) return;
      const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 8;
      if (inspectedBash.following && scroll.scrollTop < inspectedBash.previousScrollTop && !atBottom) {
        inspectedBash.following = false;
        inspectedBash.frozen = inspectedBash.latest;
        inspectedBash.previousScrollTop = scroll.scrollTop;
        patchBashView();
        return;
      }
      if (!inspectedBash.following && atBottom) {
        inspectedBash.previousScrollTop = scroll.scrollTop;
        resumeFollow();
        return;
      }
      inspectedBash.previousScrollTop = scroll.scrollTop;
    });

    panel.append(head, errorBar, statusBar, viewport);
    return {
      workId: state.workId,
      titleEl,
      backBtn,
      closeBtn,
      errorBar,
      errorText,
      retryBtn,
      statusBar,
      statusWrap,
      statusDot,
      statusLabel,
      fileBtn,
      fileBtnLabel,
      scroll,
      pre,
      resumeBtn,
    };
  }

  /** Update the live bash output view in place so 1s polls never destroy
   *  buttons mid-click or discard text selection. */
  function patchBashView(): void {
    const state = inspectedBash;
    if (!state || open !== "running") return;
    if (!bashView || bashView.workId !== state.workId || !bashView.pre.isConnected) {
      bashView = mountBashView(state);
    }
    const view = bashView;
    view.titleEl.textContent = state.title;
    view.titleEl.title = state.title;
    view.backBtn.hidden = activity.running.length === 0;
    view.backBtn.title = t("返回列表");
    view.backBtn.setAttribute("aria-label", t("返回列表"));
    view.closeBtn.title = t("关闭");
    view.closeBtn.setAttribute("aria-label", t("关闭"));

    if (state.error) {
      view.errorBar.hidden = false;
      view.errorText.textContent = t(BASH_ERROR_LABELS[state.error]);
      view.retryBtn.textContent = t("重试");
    } else {
      view.errorBar.hidden = true;
    }

    if (state.latest) {
      view.statusBar.hidden = false;
      view.statusWrap.dataset.status = state.latest.status;
      view.statusDot.hidden = state.latest.status !== "running";
      view.statusLabel.textContent = t(BASH_STATUS_LABELS[state.latest.status]);
      const showFile = !!state.latest.outputPath && !!openBashOutputFile;
      view.fileBtn.hidden = !showFile;
      if (showFile) {
        view.fileBtn.title = t("在编辑器中打开完整输出文件");
        view.fileBtn.setAttribute("aria-label", t("在编辑器中打开完整输出文件"));
        view.fileBtnLabel.textContent = t("完整文件");
      }
    } else {
      view.statusBar.hidden = true;
    }

    const display = state.following ? state.latest : (state.frozen ?? state.latest);
    let nextText = "";
    let isEmptyText = false;
    if (display) {
      if (display.output) {
        nextText = display.output;
      } else {
        nextText = t("暂无输出");
        isEmptyText = true;
      }
    } else if (state.loading) {
      nextText = t("正在加载输出…");
      isEmptyText = true;
    }
    const wasEmpty = view.pre.classList.contains("bash-output-empty");
    const prevText = view.pre.textContent ?? "";
    if (prevText !== nextText) {
      if (!isEmptyText && !wasEmpty && prevText && nextText.startsWith(prevText)) {
        view.pre.append(document.createTextNode(nextText.slice(prevText.length)));
      } else {
        view.pre.textContent = nextText;
      }
    }
    view.pre.classList.toggle("bash-output-empty", isEmptyText);

    view.resumeBtn.hidden = state.following;
    view.resumeBtn.title = t("回到底部");
    view.resumeBtn.setAttribute("aria-label", t("回到底部"));

    if (state.following) {
      view.scroll.scrollTop = view.scroll.scrollHeight;
      state.previousScrollTop = view.scroll.scrollTop;
    }
  }

  function render(restoreFocus = true): void {
    const focused = document.activeElement as HTMLElement | null;
    const returnFocus = restoreFocus && panel.contains(focused);
    const focusedWork = returnFocus ? focused?.dataset.workId : undefined;
    const focusedAct = returnFocus ? focused?.dataset.act : undefined;
    const previousOpen = open;
    const scrollTop = panel.scrollTop;
    const completed = activity.tasks.filter(task => task.status === "completed").length;
    const keepingBashView = open === "running" && inspectedBash !== null;
    const visible = {
      tasks: completed < activity.tasks.length,
      running: activity.running.length > 0 || keepingBashView,
    };
    if (open && !visible[open]) open = undefined;
    if (open !== "running" && inspectedBash) closeInspectedBash();
    for (const kind of ["tasks", "running"] as const) {
      const button = buttons[kind];
      const count = kind === "tasks" ? `${completed}/${activity.tasks.length}` : String(activity.running.length);
      button.hidden = !visible[kind];
      button.setAttribute("aria-expanded", String(open === kind));
      button.querySelector("span")!.textContent = t(labels[kind]);
      button.querySelector(".activity-count")!.textContent = count;
    }
    bar.hidden = buttons.tasks.hidden && buttons.running.hidden;
    panel.hidden = !open;
    window.clearInterval(timer);
    timer = undefined;
    if (!open) {
      bashView = null;
      panel.replaceChildren();
      panel.classList.remove("bash-output-mode");
      if (restoreFocus && (returnFocus || (focused === buttons.tasks && !visible.tasks) ||
          (focused === buttons.running && !visible.running))) {
        const target = previousOpen && visible[previousOpen] ? buttons[previousOpen]
          : visible.running ? buttons.running
          : visible.tasks ? buttons.tasks : document.getElementById("input");
        target?.focus({ preventScroll: true });
      }
      return;
    }

    if (open === "running" && inspectedBash) {
      patchBashView();
      return;
    }

    bashView = null;
    panel.replaceChildren();
    panel.classList.remove("bash-output-mode");
    panel.setAttribute("aria-labelledby", buttons[open].id);
    const list = document.createElement("ul");
    list.className = "activity-list";
    if (open === "tasks") {
      const statuses = { completed: "已完成", inProgress: "运行中", pending: "待处理" } as const;
      const glyphs = { completed: "✓", inProgress: "→", pending: "○" };
      for (const task of activity.tasks) {
        const row = document.createElement("li");
        row.className = "activity-entry";
        row.dataset.status = task.status;
        const icon = document.createElement("span");
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = glyphs[task.status];
        const text = document.createElement("span");
        text.className = "activity-text";
        text.textContent = task.content;
        row.setAttribute("aria-label", `${t(statuses[task.status])} · ${task.content}`);
        row.append(icon, text);
        list.append(row);
      }
    } else {
      for (const work of activity.running) {
        const row = document.createElement("li");
        row.className = "activity-entry";
        const text = document.createElement("div");
        text.className = "activity-work";
        text.textContent = work.title;
        if (work.startedAt) {
          const elapsed = document.createElement("div");
          elapsed.className = "activity-meta";
          elapsed.dataset.startedAt = String(work.startedAt);
          text.append(elapsed);
        }
        row.append(text);
        const actions = document.createElement("div");
        actions.className = "activity-entry-actions";
        if (work.kind === "bash" && readBashOutput) {
          const outputBtn = document.createElement("button");
          outputBtn.type = "button";
          outputBtn.textContent = t("查看输出");
          outputBtn.dataset.workId = work.workId;
          outputBtn.dataset.act = "output";
          outputBtn.onclick = () => openBashOutput(work.workId, work.title);
          actions.append(outputBtn);
        }
        if (work.cancellable) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = t("停止");
          button.dataset.workId = work.workId;
          button.dataset.act = "stop";
          button.disabled = pendingStops.has(work.workId);
          button.onclick = () => {
            pendingStops.add(work.workId);
            button.disabled = true;
            stop(work.workId);
          };
          actions.append(button);
        }
        if (actions.childElementCount > 0) row.append(actions);
        list.append(row);
      }
    }
    panel.append(list);
    panel.scrollTop = scrollTop;
    if (returnFocus) {
      const replacement = [...panel.querySelectorAll<HTMLButtonElement>("button")]
        .find(button => button.dataset.workId === focusedWork && (!focusedAct || button.dataset.act === focusedAct) && !button.disabled);
      (replacement ?? buttons[open]).focus({ preventScroll: true });
    }
    if (open === "running" && activity.running.some(work => work.startedAt)) {
      paintTimes();
      timer = window.setInterval(paintTimes, 1000);
    }
  }

  for (const kind of ["tasks", "running"] as const) {
    buttons[kind].onclick = () => {
      if (open === kind) {
        if (kind === "running" && inspectedBash) closeInspectedBash();
        open = undefined;
      } else {
        if (kind !== "running" && inspectedBash) closeInspectedBash();
        open = kind;
      }
      render();
      syncLayout();
    };
  }
  document.addEventListener("pointerdown", event => {
    if (open && !bar.contains(event.target as Node)) {
      closeInspectedBash();
      open = undefined;
      render(false);
      syncLayout();
    }
  });
  bar.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    if (inspectedBash && activity.running.length > 0) {
      closeInspectedBash();
      render();
      syncLayout();
      return;
    }
    closeInspectedBash();
    buttons[open].focus();
    open = undefined;
    render();
    syncLayout();
  });

  return {
    update(next: ConversationActivity): void {
      const key = JSON.stringify(next);
      if (key === activityKey) return;
      for (const workId of pendingStops) {
        if (!next.running.some(work => work.workId === workId)) pendingStops.delete(workId);
      }
      activity = next;
      activityKey = key;
      if (inspectedBash) {
        const stillRunning = next.running.find(work => work.workId === inspectedBash!.workId);
        if (stillRunning) {
          inspectedBash.title = stillRunning.title;
        } else if (!inspectedBash.terminalConfirmed && !inspectedBash.error) {
          if (inspectedBash.inFlight) inspectedBash.needsFinalRead = true;
          else requestBashOutput(true);
        }
      }
      render();
      syncLayout();
    },
    receiveBashOutput(workId: string, result: BackgroundBashOutputResult, requestId?: string): void {
      const state = inspectedBash;
      if (!state || state.workId !== workId) return;
      if (requestId && state.requestId && requestId !== state.requestId) return;
      state.inFlight = false;
      state.loading = false;
      if (result.kind === "output") {
        state.error = null;
        state.latest = result;
        if (result.status !== "running") {
          state.terminalConfirmed = true;
          state.needsFinalRead = false;
          stopBashPolling();
        } else if (state.needsFinalRead) {
          requestBashOutput(true);
        }
      } else {
        state.error = result.kind;
        state.needsFinalRead = false;
        stopBashPolling();
      }
      patchBashView();
    },
    reset(): void {
      closeInspectedBash();
      open = undefined;
      pendingStops.clear();
      activity = { tasks: [], running: [] };
      activityKey = "";
      render();
      syncLayout();
    },
    stopSettled(workId: string): void {
      if (pendingStops.delete(workId)) render();
    },
    close(restoreFocus = true): boolean {
      if (!open) return false;
      const trigger = buttons[open];
      closeInspectedBash();
      open = undefined;
      render(false);
      syncLayout();
      if (restoreFocus) trigger.focus({ preventScroll: true });
      return true;
    },
    render,
  };
}
