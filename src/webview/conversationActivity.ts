import type { ConversationActivity } from "../conversation";
import { t } from "../i18n";

export function conversationActivityControls(
  stop: (workId: string) => void,
  duration: (ms: number) => string,
  syncLayout: () => void,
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

  function paintTimes(): void {
    const now = Date.now();
    for (const node of panel.querySelectorAll<HTMLElement>("[data-started-at]")) {
      node.textContent = t("已运行 {0}", { 0: duration(now - Number(node.dataset.startedAt)) });
    }
  }

  function render(restoreFocus = true): void {
    const focused = document.activeElement as HTMLElement | null;
    const returnFocus = restoreFocus && panel.contains(focused);
    const focusedWork = returnFocus ? focused?.dataset.workId : undefined;
    const previousOpen = open;
    const scrollTop = panel.scrollTop;
    const completed = activity.tasks.filter(task => task.status === "completed").length;
    const visible = { tasks: completed < activity.tasks.length, running: activity.running.length > 0 };
    if (open && !visible[open]) open = undefined;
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
    panel.replaceChildren();
    if (!open) {
      if (restoreFocus && (returnFocus || (focused === buttons.tasks && !visible.tasks) ||
          (focused === buttons.running && !visible.running))) {
        const target = previousOpen && visible[previousOpen] ? buttons[previousOpen]
          : visible.running ? buttons.running
          : visible.tasks ? buttons.tasks : document.getElementById("input");
        target?.focus({ preventScroll: true });
      }
      return;
    }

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
        if (work.cancellable) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = t("停止");
          button.dataset.workId = work.workId;
          button.disabled = pendingStops.has(work.workId);
          button.onclick = () => {
            pendingStops.add(work.workId);
            button.disabled = true;
            stop(work.workId);
          };
          row.append(button);
        }
        list.append(row);
      }
    }
    panel.append(list);
    panel.scrollTop = scrollTop;
    if (returnFocus) {
      const replacement = [...panel.querySelectorAll<HTMLButtonElement>("button")]
        .find(button => button.dataset.workId === focusedWork && !button.disabled);
      (replacement ?? buttons[open]).focus({ preventScroll: true });
    }
    if (open === "running" && activity.running.some(work => work.startedAt)) {
      paintTimes();
      timer = window.setInterval(paintTimes, 1000);
    }
  }

  for (const kind of ["tasks", "running"] as const) {
    buttons[kind].onclick = () => {
      open = open === kind ? undefined : kind;
      render();
    };
  }
  document.addEventListener("pointerdown", event => {
    if (open && !bar.contains(event.target as Node)) {
      open = undefined;
      render(false);
    }
  });
  bar.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    buttons[open].focus();
    open = undefined;
    render();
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
      render();
      syncLayout();
    },
    reset(): void {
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
      open = undefined;
      render(false);
      if (restoreFocus) trigger.focus({ preventScroll: true });
      return true;
    },
    render,
  };
}
