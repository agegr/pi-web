import { stage } from "./scene.js";
import { reactions } from "./reactions.js";
import css from "./style.css";

const icons = {
  survey:
    "M1 1h3v3H1zM7 1h2v2H7zM12 1h3v3h-3zM1 7h2v2H1zM6 6h4v4H6zM13 7h2v2h-2zM1 12h3v3H1zM7 13h2v2H7zM12 12h3v3h-3z",
  sun: "M7 0h2v3H7zM7 13h2v3H7zM0 7h3v2H0zM13 7h3v2h-3zM2 2h2v2H2zM12 2h2v2h-2zM2 12h2v2H2zM12 12h2v2h-2zM6 4h4v1h1v1h1v4h-1v1h-1v1H6v-1H5v-1H4V6h1V5h1z",
  moon: "M6 1h2v2H6v4h1v2h2v1h4V8h2v3h-1v1h-1v1h-2v1H5v-1H3v-2H2V9H1V5h1V4h1V3h1V2h2zM11 1h1v2h2v1h-2v2h-1V4H9V3h2z",
  idle: "M7 0h2v3h5v2h2v7h-2v2H2v-2H0V5h2V3h5zM3 5v7h10V5zM5 7h2v3H5zM9 7h2v3H9z",
  typing:
    "M4 3h2v2H4v2H2v2h2v2h2v2H4v-2H2V9H0V7h2V5h2zM12 3h-2v2h2v2h2v2h-2v2h-2v2h2v-2h2V9h2V7h-2V5h-2zM8 3h1v5H8v5H7V8h1z",
  tool: "M10 0h3v2h-2v1h-1v2h1v1h2V5h1V3h2v4h-1v1h-1v1h-4v1H9v1H8v1H7v1H6v1H5v1H4v1H1v-1H0v-3h1v-1h1v-1h1V9h1V8h1V7h1V6h1V2h1V1h2zM2 12v2h2v-2z",
  compacting: "M0 1h16v5h-1v9H1V6H0zM2 3v1h12V3zM3 6v7h10V6zM6 7h4v2H6z",
  waiting: "M1 1h14v1h1v10h-1v1H7v1H6v1H5v1H3v-3H1v-1H0V2h1zM5 4v2h2V5h2v1H8v1H7v1h2V7h2V4h-1V3H6v1zM7 9v2h2V9z",
  failed: "M4 0h8v1h2v1h1v2h1v8h-1v2h-1v1h-2v1H4v-1H2v-1H1v-2H0V4h1V2h1V1h2zM7 3v6h2V3zM7 11v2h2v-2z",
  sitting: "M3 0h4v1h1v3H7v1H3V4H2V1h1zM3 6h4v4h4V9h3v2h-1v2H4v-1H3V9H2v3H0V9h1V7h2zM0 14h16v2H0z",
  bowing: "M12 1h2v2h2v3h-2v2h-2v2h-2v2H8v2H6v-2H4v-2H2V8H0V5h3v2h2v2h2V7h2V5h2V3h1z",
  focus:
    "M3 1h7v1h1v1h1v7h-1v1h2v1h1v1h1v2h-2v-1h-1v-1h-1v-2h-1v1H3v-1H2v-1H1V3h1V2h1zM4 3v1H3v5h1v1h5V9h1V4H9V3zM6 4h1v2h2v1H7v2H6V7H4V6h2z",
  reset: "M3 1h2v2h6v1h2v2h1v2h1v3h-1v2h-2v1h-2v1H5v-1H3v-2H2v-2h2v1h1v1h2v1h3v-1h2v-2h1V8h-1V6h-2V5H5v2h2v1H1V2h2z",
};

const poses = {
  idle: "待机",
  typing: "敲代码",
  tool: "执行工具",
  compacting: "压缩上下文",
  waiting: "等你答复",
  bowing: "致意",
  failed: "出错",
  sitting: "坐下",
};

// Only the compact idle caption changes. The controls still show the Pi
// state, and playing with the robot never selects a manual pose.
const activities = {
  invite: "等你摸头",
  wave: "挥手",
  five: "击掌",
  tip: "扶帽点头",
  hop: "欢呼",
  peek: "捂眼偷看",
  stroke: "摸摸头",
  content: "摸摸头",
  stretch: "伸缩身体",
  rebound: "弹回原样",
  tidy: "整理围巾",
  bench: "坐长椅",
  clock: "看时间",
  walk: "走动",
  explore: "四处看看",
  pick: "摘花",
  offer: "点花收下",
  thanks: "送给你",
  place: "插花",
  replace: "把花放回去",
};

function icon(name) {
  return `<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <path fill-rule="evenodd" d="${icons[name]}"/>
  </svg>`;
}

function button(name, label, show = false) {
  return `<button type="button" data-id="${name}" title="${label}" aria-label="${label}">
    ${icon(name)}${show ? label : ""}</button>`;
}

function wordmark() {
  const letters = {
    P: [30, 17, 17, 30, 16, 16, 16],
    I: [31, 4, 4, 4, 4, 4, 31],
    B: [30, 17, 17, 30, 17, 17, 30],
    U: [17, 17, 17, 17, 17, 17, 14],
    D: [30, 17, 17, 17, 17, 17, 30],
    Y: [17, 17, 10, 4, 4, 4, 4],
  };
  let path = "";
  [..."PIBUDDY"].forEach((letter, i) =>
    letters[letter].forEach((row, y) => {
      for (let j = 0; j < 5; j++) if (row & (16 >> j)) path += `M${i * 6 + j + (i > 1 ? 2 : 0)} ${y}h1v1h-1z`;
    }),
  );
  return `<svg viewBox="0 0 43 7" class="word" role="img" aria-label="Pi Buddy"><path fill="currentColor" d="${path}"/></svg>`;
}

function autoHide(root) {
  let timer;
  function show(event) {
    // Touch browsers hit-test again for the synthesized click. Wait for it
    // before revealing the buttons underneath a tap on the compact status.
    if (event?.pointerType === "touch" && event.type !== "click" && root.classList.contains("quiet")) return;
    root.classList.remove("quiet");
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!root.querySelector("button:focus-visible")) root.classList.add("quiet");
    }, 3000);
  }
  const events = ["pointermove", "pointerdown", "pointerup", "wheel", "focusin", "focusout", "keydown", "click"];
  for (const type of events) root.addEventListener(type, show, { passive: true });
  show();
  return () => {
    clearTimeout(timer);
    for (const type of events) root.removeEventListener(type, show);
  };
}

export default function buddy({ el, props }) {
  el.innerHTML = `<style>${css}</style>
  <section class="buddy" aria-label="Pi Buddy">
    <canvas aria-label="拖动旋转，滚轮或双指缩放。轻点机器人，它会在原地随机挥手、击掌、整理围巾、扶帽点头、欢呼或捂眼偷看。按住头盔左右揉出爱心，向上拉长，向下压短，松手弹回。点地面散步，点长椅休息，点野花摘花，点机器人收花。电脑、蝴蝶、站钟和信号灯也可互动"></canvas>
    <header>
      <strong>
        <svg viewBox="0 0 20 19" class="logo" aria-hidden="true">
          <path fill="#c7a361" d="M5 1h2v4H5zM1 9h18v6H1zM4 15h12v2H4z"/>
          <path fill="#fff0bc" d="M7 4h6v1h3v2h2v2H2V7h2V5h3zM3 9h14v5H3zM4 17h12v1H4z"/>
          <path fill="#81947a" d="M2 7h16v1h2v2H0V8h2zM3 15h14v2H3z"/>
          <path fill="#152523" d="M3 10h5v1h1v3H8v1H3v-1H2v-3h1zM12 10h5v1h1v3h-1v1h-5v-1h-1v-3h1z"/>
          <path fill="#f1dda0" d="M4 11h2v1H4zM13 11h2v1h-2z"/>
          <path fill="#ffa553" d="M4 0h4v2H4z"/>
        </svg>${wordmark()}
      </strong>
      <div class="toolbar">
        ${button("survey", "切换点云、法线、光照和场景")}
        <div class="lighting">${button("sun", "白天")}${button("moon", "夜晚")}</div>
        ${button("focus", "切换特写")}${button("reset", "重置视角")}
      </div>
    </header>
    <output class="inspection"></output>
    <nav aria-label="机器人状态">
      <button type="button" data-id="auto" title="自动跟随 Pi">自动</button>
      <div class="poses">${Object.entries(poses)
        .map(([id, label]) => button(id, label, true))
        .join("")}</div>
    </nav>
    <output class="current" aria-live="polite" aria-atomic="true"></output>
  </section>`;
  const root = el.querySelector(".buddy");
  const auto = root.querySelector('[data-id="auto"]');
  const current = root.querySelector(".current");
  const caption = document.createTextNode("");
  let activityLabel = poses.idle;
  const preview = stage(
    root.querySelector("canvas"),
    (target) => actions.tap(target),
    (activity) => {
      activityLabel = activities[activity] ?? poses.idle;
      if (current.dataset.pose === "idle") caption.data = activityLabel;
    },
  );
  let debug = 0;
  function survey(mode) {
    debug = mode;
    root.querySelector('[data-id="survey"]').setAttribute("aria-pressed", String(mode !== 0));
    root.querySelector(".inspection").textContent = ["", "高斯点云", "表面法线", "光照"][mode];
    preview.survey(mode);
  }
  function select(group, id) {
    root
      .querySelectorAll(group + " button")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  }
  const stopHiding = autoHide(root);
  function pose(name, manual) {
    auto.setAttribute("aria-pressed", String(!manual));
    select(".poses", name);
    current.dataset.pose = name;
    current.innerHTML = `<span>${manual ? "手动" : "自动"}</span>${icon(name)}`;
    caption.data = name === "idle" ? activityLabel : poses[name];
    current.append(caption);
    preview.pose(name, manual);
  }
  const actions = reactions(props, pose, preview.reducedMotion);
  survey(0);
  select(".lighting", "sun");
  root.querySelectorAll("button").forEach((b) => {
    const id = b.dataset.id;
    b.onclick = () => {
      if (id === "survey") survey((debug + 1) % 4);
      else if (id === "reset") {
        preview.reset();
        survey(0);
      } else if (id === "focus") preview.focus();
      else if (id === "moon" || id === "sun") {
        select(".lighting", id);
        preview.setNight(id === "moon");
      } else {
        actions.select(id);
      }
    };
  });
  return {
    update(next) {
      actions.update(next.props);
    },
    dispose: () => {
      stopHiding();
      actions.dispose();
      preview.dispose();
      el.replaceChildren();
    },
  };
}
