// /notebook 桌面左栏裁切检查（从 notebook.mjs 拆出，主测试文件保持 1000 行以内）
import assert from "node:assert/strict";
import { sleep } from "../headless-browser.mjs";

// 桌面左栏会纵向滚动（overflow 同时裁切左右）：任何按钮、焦点环、悬停背板、星环都必须完整落在侧栏可视区内
export async function assertAsideUnclipped(browser, label) {
  const asideBox = `(() => {
    const aside = document.querySelector(".notebook-aside");
    const r = aside.getBoundingClientRect();
    return { left: r.left + aside.clientLeft, right: r.left + aside.clientLeft + aside.clientWidth };
  })()`;
  const overflow = await browser.evaluate(`(() => {
    const aside = document.querySelector(".notebook-aside");
    aside.scrollLeft = 999;
    const result = { scrollWidth: aside.scrollWidth, clientWidth: aside.clientWidth, scrollLeft: aside.scrollLeft };
    aside.scrollLeft = 0;
    return result;
  })()`);
  assert.ok(overflow.scrollWidth <= overflow.clientWidth && overflow.scrollLeft === 0, `${label}：左栏不得横向溢出：${JSON.stringify(overflow)}`);

  const targets = [
    [".notebook-rss-link", 0, null],
    [".notebook-view-switch .notebook-view-btn", 0, ".notebook-view-hover"],
    [".notebook-view-switch .notebook-view-btn", -1, ".notebook-view-hover"],
    [".notebook-tags .notebook-tag-chip", 0, ".notebook-tag-hover"],
    [".notebook-tags .notebook-tag-chip", -1, ".notebook-tag-hover"],
    [".notebook-sky-cell[data-lit]", 0, ".notebook-sky-hover"],
    [".notebook-sky-cell[data-lit]", -1, ".notebook-sky-hover"],
  ];
  const pick = (sel, index) => `[...document.querySelectorAll(${JSON.stringify(sel)})].at(${index})`;
  const inside = (rect, box) => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5;

  // 悬停：背板（或按钮自身）完整在侧栏内
  for (const [sel, index, glideSel] of targets) {
    const point = await browser.evaluate(`(() => {
      const el = ${pick(sel, index)};
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await sleep(300);
    const hovered = await browser.evaluate(`(() => {
      const el = ${glideSel ? `document.querySelector(${JSON.stringify(glideSel)})` : pick(sel, index)};
      const r = el.getBoundingClientRect();
      return { box: ${asideBox}, rect: { left: r.left, right: r.right }, opacity: Number(getComputedStyle(el).opacity) };
    })()`);
    assert.ok(hovered.opacity === 1 && inside(hovered.rect, hovered.box), `${label}：悬停 ${sel}[${index}] 被侧栏裁切：${JSON.stringify(hovered)}`);
  }

  // 首尾两天的星环按 CSS 实际直径摆在第 1 / 第 14 格上，也必须完整（不管那天亮不亮灯）
  const skyEdge = await browser.evaluate(`(() => {
    const cells = [...document.querySelectorAll(".notebook-sky-cell")];
    const ring = parseFloat(getComputedStyle(document.querySelector(".notebook-sky-hover")).width);
    const ringAt = (cell) => { const r = cell.getBoundingClientRect(); const cx = r.left + r.width / 2; return { left: cx - ring / 2, right: cx + ring / 2 }; };
    return { box: ${asideBox}, first: ringAt(cells[0]), last: ringAt(cells.at(-1)), ring };
  })()`);
  assert.ok(inside(skyEdge.first, skyEdge.box) && inside(skyEdge.last, skyEdge.box), `${label}：第 1 / 第 14 天星环被侧栏裁切：${JSON.stringify(skyEdge)}`);

  // 键盘焦点：先按一次 Tab 进入键盘模式，再逐个聚焦，外扩的 outline 也要完整在侧栏内
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  for (const [sel, index] of targets) {
    const focused = await browser.evaluate(`(() => {
      const el = ${pick(sel, index)};
      el.focus();
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const grow = cs.outlineStyle === "none" ? 0 : Math.max(0, parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth));
      return { box: ${asideBox}, visible: el.matches(":focus-visible"), rect: { left: r.left - grow, right: r.right + grow } };
    })()`);
    assert.ok(focused.visible && inside(focused.rect, focused.box), `${label}：${sel}[${index}] 的焦点环被侧栏裁切：${JSON.stringify(focused)}`);
  }
  await browser.evaluate("document.activeElement?.blur()");
}
