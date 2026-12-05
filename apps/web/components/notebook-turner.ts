// 翻页动画。一张正在翻的纸竖着切成细条，每条转的角度不一样，合起来就是一张弯着的纸；
// 纸上的内容从真实页面克隆（不接鼠标、读屏不念），翻完就拿掉，露出下面真实的那两页。

const softness = 0.55; // 纸有多软：越大弯得越厉害
export const turnTime = 900;

type Ease = (t: number) => number;
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth: Ease = (t) => t * t * (3 - 2 * t);
const settle: Ease = (t) => 1 - (1 - t) ** 3;
// 手一带就起来，落下时慢慢放平
const byHand: Ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2) * 0.55 + settle(t) * 0.45;

type Tween = { from: number; to: number; start: number; ms: number; ease: Ease; draw: (value: number) => void; done: () => void };
const running = new Set<Tween>();
let frame = 0;
function tick(now: number) {
  for (const tween of running) {
    const t = clamp((now - tween.start) / tween.ms);
    if (now >= tween.start) tween.draw(tween.from + (tween.to - tween.from) * tween.ease(t));
    if (t >= 1) {
      running.delete(tween);
      tween.done();
    }
  }
  frame = running.size ? requestAnimationFrame(tick) : 0;
}
function play(tween: Omit<Tween, "start">, delay = 0): Tween {
  const started = { ...tween, start: performance.now() + delay };
  running.add(started);
  frame ||= requestAnimationFrame(tick);
  return started;
}

const div = (className: string, ...children: Node[]) => {
  const element = document.createElement("div");
  element.className = className;
  element.append(...children);
  return element;
};

// 位置 p：0 在右边躺平，1 在左边躺平。fromLeft：从左边拿起来的，外侧先动的方向反过来
export class Leaf {
  readonly el = div("notebook-turning");
  left = 0; // 纸现在伸到中缝左边、右边多远，抬起多高：影子按这个画
  right = 0;
  lifted = 0;
  private strips: { el: HTMLElement; shades: HTMLElement[]; width: number }[] = [];

  constructor(readonly width: number, count: number, front: HTMLElement | null, back: HTMLElement | null, private fromLeft: boolean, tabs: HTMLElement[] = []) {
    this.el.inert = true;
    // 每条切在整像素上：躺平时和下面真的那页一个像素不差，纸一拿起来字不会糊一下
    const cut = (i: number) => (i === count ? width : Math.round((width * i) / count));
    for (let i = 0; i < count; i++) {
      const shades: HTMLElement[] = [];
      const outer = i === count - 1;
      const overlap = outer ? 0 : 1.5; // 往外侧多伸出一点压住下一条，纸上才没有竖缝
      const face = (side: "right" | "left", page: HTMLElement | null, at: number) => {
        const clip = div("notebook-clip");
        clip.style.inset = side === "right" ? `0 ${-overlap}px 0 0` : `0 0 0 ${-overlap}px`;
        if (page) {
          const copy = page.cloneNode(true) as HTMLElement;
          copy.removeAttribute("data-motion");
          copy.style.left = `${side === "right" ? at : at + overlap}px`;
          copy.style.width = `${width}px`;
          // 鼠标正停在图上时按键翻页：克隆的图没有悬停的样子，照眼下的抄过去，图才不会先掉回去一下
          const prints = page.querySelectorAll<HTMLElement>(".notebook-print");
          copy.querySelectorAll<HTMLElement>(".notebook-print").forEach((print, n) => {
            if (!prints[n].matches(":hover")) return;
            const { translate, rotate, boxShadow } = getComputedStyle(prints[n]);
            Object.assign(print.style, { translate, rotate, boxShadow });
          });
          clip.append(copy);
        }
        const shade = div("notebook-shade");
        shades.push(shade);
        clip.append(shade);
        const el = div("notebook-face", clip);
        el.dataset.side = side;
        // 索引贴粘在纸的外侧边上，压在纸下面，跟着纸一起走
        if (outer) {
          for (const tab of tabs) {
            const copy = tab.cloneNode(true) as HTMLElement;
            copy.dataset.side = side;
            copy.style.visibility = "visible";
            el.prepend(copy);
          }
        }
        return el;
      };
      const el = div("notebook-strip", face("right", front, -cut(i)), face("left", back, cut(i + 1) - width));
      el.style.width = `${cut(i + 1) - cut(i)}px`;
      this.strips.push({ el, shades, width: cut(i + 1) - cut(i) });
      this.el.append(el);
    }
  }

  private angle(p: number, across: number) {
    return Math.PI * smooth(clamp(p * (1 + softness) - softness * (this.fromLeft ? across : 1 - across)));
  }

  edge(p: number) {
    return this.strips.reduce((x, { width }, i) => x + width * Math.cos(this.angle(p, (i + 0.5) / this.strips.length)), 0);
  }

  // 纸的外边缘要落在 x 时翻到几成：手拖到哪，纸边就跟到哪
  reach(x: number) {
    let [low, high] = [0, 1];
    for (let i = 0; i < 16; i++) {
      const middle = (low + high) / 2;
      if (this.edge(middle) > x) low = middle;
      else high = middle;
    }
    return (low + high) / 2;
  }

  // right、left：这张纸躺在右边、左边时离下面的页多高（同时翻几张时谁压着谁）。
  // 每条按自己转了多少来算：靠中缝的几条转得晚，整张一起降的话会被下面那张盖住（2026-12-04 连翻时闪出下一页的一条）
  pose(p: number, right: number, left = right) {
    const count = this.strips.length;
    let [x, z] = [0, 0];
    this.left = this.right = 0;
    this.lifted = Math.sin(Math.PI * p);
    this.strips.forEach(({ el, shades, width }, i) => {
      const angle = this.angle(p, (i + 0.5) / count);
      const height = right + ((left - right) * angle) / Math.PI;
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, ${(z + height).toFixed(2)}px) rotateY(${-angle.toFixed(4)}rad)`;
      const [near, far] = [i, i + 1].map((edge) => Math.sin(this.angle(p, edge / count)));
      const shade = (amount: number) => `color-mix(in srgb, var(--book-shade) ${(amount * 100).toFixed(1)}%, transparent)`;
      shades[0].style.background = `linear-gradient(90deg, ${shade(near * 0.46)}, ${shade(far * 0.46)})`;
      shades[1].style.background = `linear-gradient(270deg, ${shade(near * 0.24)}, ${shade(far * 0.24)})`;
      x += width * Math.cos(angle);
      z += width * Math.sin(angle);
      this.left = Math.max(this.left, -x);
      this.right = Math.max(this.right, x);
    });
  }

  // 从 from 翻到 to，离得越近越快
  fly(from: number, to: number, draw: (p: number) => void, done: () => void, { quick = false, delay = 0 } = {}) {
    return play({ from, to, ms: turnTime * (0.45 + 0.55 * Math.abs(to - from)), ease: quick ? settle : byHand, draw, done }, delay);
  }
}

// 空中的一张纸：正面是第 a 面的右页，背面是第 b 面的左页（跳得很远时一张顶几张）
type Flight = { a: number; b: number; p: number; to: number; held: boolean; landed: boolean; leaf?: Leaf; tween?: Tween };
// 有纸在空中时，下面露出的是哪两页，以及要用到的那几面
export type InAir = { left: number; right: number; spreads: number[] } | null;

type Book = {
  page: (spread: number, side: "left" | "right") => HTMLElement | null;
  tabs: (a: number, b: number) => HTMLElement[];
  sync: (air: InAir) => void; // 立刻（同一帧内）换好下面的两页
  land: (spread: number) => void; // 手拖着翻完，停在哪一面
};

const pieces = (a: number, b: number) => {
  const count = clamp(b - a, 0, 4);
  const at = (i: number) => a + Math.round(((b - a) * i) / count);
  return Array.from({ length: count }, (_, i) => ({ a: at(i), b: at(i + 1) }));
};

export class PageTurner {
  private flights: Flight[] = [];
  private drag: { flight: Flight; spread: number; offset: number; start: number; x: number; time: number; speed: number; moved: number } | null = null;
  private shadows = { left: div("notebook-cast"), right: div("notebook-cast") };

  constructor(private air: HTMLElement, private book: Book) {
    this.shadows.left.dataset.side = "left";
    this.shadows.right.dataset.side = "right";
    air.append(this.shadows.left, this.shadows.right);
  }

  turn(from: number, to: number) {
    this.drag = null;
    // 要去的那一面正夹在一张顶几张的纸里：不等它了，从现在这一面重新翻
    if (this.flights.some(({ a, b }) => a < to && to < b)) this.clear();
    const low = this.flights[0]?.a ?? from;
    const high = this.flights.at(-1)?.b ?? from;
    this.raise(pieces(to, low), pieces(high, to));
    const moving = this.flights.filter((flight) => flight.held || flight.to !== Number(flight.b <= to));
    if (to < from) moving.reverse();
    moving.forEach((flight, i) => this.fly(flight, Number(flight.b <= to), { delay: i * turnTime * 0.12 }));
  }

  // 鼠标靠近页边：纸角先翘起来，离开就放回去
  peek(spread: number, forward: boolean) {
    const flight = this.loose(spread, forward);
    if (!flight || flight.held || flight.to !== Number(!forward)) return;
    this.fly(flight, forward ? 0.14 : 0.86, { quick: true });
    flight.held = true;
  }

  rest() {
    if (this.drag) return;
    for (const flight of this.flights) if (flight.held) this.fly(flight, Math.round(flight.p), { quick: true });
  }

  // 捏住页边拖：x 是离中缝多远。offset：纸的外边缘和手指差多远，默认是捏住的地方就是纸边
  // （手机上往前翻时手指在纸中间，上一页要从书脊那边跟着手出来，传 -x）
  grab(spread: number, forward: boolean, x: number, time: number, offset?: number) {
    const flight = this.loose(spread, forward);
    if (!flight) return false;
    flight.held = true;
    if (flight.tween) running.delete(flight.tween);
    this.drag = { flight, spread, offset: offset ?? flight.leaf!.edge(flight.p) - x, start: x, x, time, speed: 0, moved: 0 };
    return true;
  }

  move(x: number, time: number) {
    const { drag } = this;
    if (!drag) return;
    drag.speed = 0.6 * drag.speed + (0.4 * (x - drag.x)) / Math.max(1, time - drag.time);
    drag.moved = Math.max(drag.moved, Math.abs(x - drag.start));
    drag.x = x;
    drag.time = time;
    const leaf = drag.flight.leaf!;
    this.draw(drag.flight, leaf.reach(clamp(x + drag.offset, 1 - leaf.width, leaf.width - 1)));
  }

  // 松手：只是点了一下就翻过去；拖过就看甩的方向，没甩看纸边过没过中线。
  // time 是松手的时刻（不给就是现在）：拖到一半停住再松手不算甩，只认最后 0.1 秒里的速度（原来停多久都按停之前的速度算，拖一点停住也翻过去了）。
  // middle 是那条中线离书脊多远：摊开的本子是中缝（不传），手机上一页只有一面，是半页宽
  drop(time = performance.now(), middle?: number) {
    const { drag } = this;
    if (!drag) return;
    this.drag = null;
    const { flight, moved, spread } = drag;
    const clicked = moved < 5;
    const speed = time - drag.time < 100 ? drag.speed : 0;
    const past = middle === undefined ? Math.round(flight.p) : Number(flight.leaf!.edge(flight.p) < middle);
    const to = clicked ? Number(flight.a === spread) : Math.abs(speed) > 0.35 ? Number(speed < 0) : past;
    this.book.land(to ? flight.b : flight.a);
    this.fly(flight, to, { quick: !clicked });
  }

  clear() {
    if (!this.flights.length) return;
    for (const { tween, leaf } of this.flights) {
      if (tween) running.delete(tween);
      leaf?.el.remove();
    }
    this.flights = [];
    this.drag = null;
    this.cast();
    this.book.sync(null);
  }

  destroy() {
    this.book.sync = () => {};
    this.clear();
    this.shadows.left.remove();
    this.shadows.right.remove();
  }

  private pick(spread: number, forward: boolean) {
    this.raise(forward ? [] : pieces(spread - 1, spread), forward ? pieces(spread, spread + 1) : []);
    return this.flights[0];
  }

  // 这一边能捏的那张纸：还躺着就拿起来；它正独自在空中（刚放下还没落稳、正翻着）也接得住，不会点了没反应
  private loose(spread: number, forward: boolean) {
    if (!this.flights.length) return this.pick(spread, forward);
    const [flight] = this.flights;
    return this.flights.length === 1 && flight.b === flight.a + 1 && flight.a === (forward ? spread : spread - 1) ? flight : null;
  }

  // 把纸拿到空中：before 现在躺在左边，after 躺在右边
  private raise(before: { a: number; b: number }[], after: { a: number; b: number }[]) {
    const lying = (p: number) => ({ p, to: p, held: false, landed: false });
    this.flights = [...before.map((piece) => ({ ...piece, ...lying(1) })), ...this.flights, ...after.map((piece) => ({ ...piece, ...lying(0) }))];
    this.sync();
    const count = before.length + after.length > 1 ? 8 : 20; // 一次翻好几张时每张少切几条，省得卡
    for (const flight of this.flights) {
      if (flight.leaf) continue;
      const front = this.book.page(flight.a, "right");
      // 宽度不取整：克隆的页和真的页排版差零点几像素，纸一拿起来字会挪一下
      flight.leaf = new Leaf(this.air.getBoundingClientRect().width / 2, count, front, this.book.page(flight.b, "left"), flight.p === 1, this.book.tabs(flight.a, flight.b));
      this.air.append(flight.leaf.el);
      this.draw(flight, flight.p);
    }
  }

  private fly(flight: Flight, to: number, options: { quick?: boolean; delay?: number }) {
    if (flight.tween) running.delete(flight.tween);
    Object.assign(flight, { to, held: false, landed: false });
    flight.tween = flight.leaf!.fly(flight.p, to, (p) => this.draw(flight, p), () => {
      flight.landed = !flight.held;
      this.land();
    }, options);
  }

  private land() {
    const gone: Flight[] = [];
    while (this.flights[0]?.landed && this.flights[0].to === 1) gone.push(this.flights.shift()!);
    while (this.flights.at(-1)?.landed && this.flights.at(-1)!.to === 0) gone.push(this.flights.pop()!);
    if (!gone.length) return;
    this.sync();
    for (const { leaf } of gone) leaf!.el.remove();
    this.cast();
  }

  private sync() {
    const { flights } = this;
    this.book.sync(flights.length ? { left: flights[0].a, right: flights.at(-1)!.b, spreads: flights.flatMap(({ a, b }) => [a, b]) } : null);
  }

  private draw(flight: Flight, p: number) {
    flight.p = p;
    const order = this.flights.indexOf(flight);
    // 右边上面的纸压着下面的，翻到左边反过来
    flight.leaf!.pose(p, 0.3 * (1 + this.flights.length - order), 0.3 * (1 + order));
    this.cast();
  }

  // 翻动的纸落在下面两页上的影子
  private cast() {
    const leaves = this.flights.flatMap(({ leaf }) => leaf ?? []);
    const most = (pick: (leaf: Leaf) => number) => Math.max(0, ...leaves.map(pick));
    const lifted = most((leaf) => leaf.lifted);
    for (const side of ["left", "right"] as const) {
      const reach = most((leaf) => leaf[side]);
      const { style } = this.shadows[side];
      style.opacity = String(reach > 4 ? lifted * 0.45 : 0);
      style.background = `linear-gradient(${side === "left" ? 270 : 90}deg, var(--book-shade) ${reach - 30}px, transparent ${reach + 35 + 90 * lifted}px)`;
    }
  }
}
