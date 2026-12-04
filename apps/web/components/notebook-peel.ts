import { Leaf } from "./notebook-turner";

// 手机上翻一页：眼前看得见的这一块纸克隆下来盖在上面，下面的内容先换好、回到页首。
// 往后翻：盖着的这张揭走，绕过书脊收到背面（书脊左边裁掉，不会压在书脊上再突然消失）；
// 往前翻：旧的一张垫着，上一张从书脊那边盖回来
export type Peel = {
  follow: (x: number, from: number, time: number) => void; // 纸边跟着手指
  release: () => void; // 松手：看甩的方向和翻了多少
  finish: (turned: boolean, quick?: boolean) => void;
  skip: () => boolean; // 还在翻就又点了下一页：这一张马上翻完；正退回原页时不算
  remove: () => void;
};

// 页面里看得见的那一块纸（不含硬皮边框）
function snapshot(paper: HTMLElement) {
  const sheet = paper.querySelector<HTMLElement>(".notebook-leaf")!;
  const box = sheet.getBoundingClientRect();
  const top = box.top + sheet.clientTop;
  const from = Math.max(0, top);
  const copy = sheet.cloneNode(true) as HTMLElement;
  copy.style.cssText = `border: 0; margin-top: ${top - from}px;`;
  const page = document.createElement("div");
  page.className = "notebook-copy-sheet";
  page.append(copy);
  return { page, left: box.left + sheet.clientLeft, top: from, width: sheet.clientWidth, height: Math.max(0, Math.min(innerHeight, top + sheet.clientHeight) - from) };
}

export function peelPaper(paper: HTMLElement, forward: boolean, show: (back: boolean) => void, done: () => void): Peel {
  const scrolled = scrollY;
  const old = snapshot(paper);
  show(false);
  paper.scrollIntoView({ block: "start", behavior: "instant" });
  const now = forward ? old : snapshot(paper);
  const origin = paper.getBoundingClientRect();
  const place = ({ left, top, width, height }: ReturnType<typeof snapshot>) => {
    const el = document.createElement("div");
    el.className = "notebook-peel";
    el.inert = true;
    Object.assign(el.style, { left: `${left - origin.left}px`, top: `${top - origin.top}px`, width: `${width}px`, height: `${height}px` });
    paper.append(el);
    return el;
  };
  const under = forward ? null : place(old);
  under?.append(old.page);
  const over = place(now);
  const leaf = new Leaf(now.width, 14, now.page, null, !forward);
  over.append(leaf.el);

  let p = forward ? 0 : 1;
  let last = { x: 0, time: 0, speed: 0 };
  const draw = (next: number) => {
    p = next;
    leaf.pose(p, 1);
    // 旧的一张可能比新的高出一截（原来滚在中间），快盖好时淡掉
    if (under) under.style.opacity = String(Math.min(1, p * 4));
  };
  draw(p);

  let state: "held" | "turning" | "returning" | "gone" = "held";
  const remove = () => {
    if (state === "gone") return;
    state = "gone";
    under?.remove();
    over.remove();
    done();
  };
  const finish = (turned: boolean, quick = false) => {
    state = turned ? "turning" : "returning";
    leaf.fly(p, Number(turned === forward), draw, () => {
      if (state === "gone") return;
      if (!turned) {
        show(true);
        scrollTo({ top: scrolled, behavior: "instant" });
      }
      remove();
    }, { quick });
  };
  return {
    follow(x, from, time) {
      const [at, start] = [x, Math.max(80, from)].map((value) => value - now.left);
      if (last.time) last.speed = 0.6 * last.speed + (0.4 * (x - last.x)) / Math.max(1, time - last.time);
      last = { x, time, speed: last.speed };
      // 往后：纸边从右边跟着手指往左；往前：上一张从书脊那边追到手指
      const edge = forward ? (now.width * at) / start : at * Math.min(1, (x - from) / 70);
      draw(leaf.reach(Math.min(now.width - 1, Math.max(1 - now.width, edge))));
    },
    release() {
      const speed = forward ? -last.speed : last.speed;
      const covered = Math.max(0, leaf.edge(p)) / now.width;
      finish(speed > 0.3 || (speed > -0.3 && (forward ? 1 - covered : covered) > 0.35), true);
    },
    finish,
    skip() {
      if (state !== "turning") return false;
      remove();
      return true;
    },
    remove,
  };
}
