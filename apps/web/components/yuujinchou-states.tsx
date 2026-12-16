import { unstable_rethrow } from "next/navigation";
import Comments from "./comments";
import Link from "./locale-provider";
import YuujinchouObservatory from "./yuujinchou-observatory";
import { ObservatoryRing } from "./yuujinchou-seal";
import { getComments } from "../lib/blog-data";
import { getT, localize } from "../lib/i18n/server";
import type { YuujinchouCharacterView, YuujinchouRosterEntry } from "../lib/yuujinchou";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "./yuujinchou.css";

// 友人帐的三种“没有星可看”：没接仓库（unconfigured）、仓库里没有公开的同行者（empty）、这次没读到（error）。
// 一圈空着的观测环 + 一句话。类名必须是 yuujinchou-state：.empty-state 是站内 404（e2e navigation-panels 按它判断链接坏没坏），日常没接友人帐仓库时不能被当成 404。
export async function YuujinchouState({ kind, retryHref }: { kind: "unconfigured" | "empty" | "error"; retryHref?: string }) {
  const { yuujinchou: t } = await getT();
  const copy = {
    unconfigured: [t.unconfiguredHeading, t.unconfiguredBody],
    empty: [t.emptyHeading, t.emptyBody],
    error: [t.errorHeading, t.errorBody],
  }[kind];
  // 重试用普通 <a> 整页重新打开，确保重新读一次数据源
  const retry = kind === "error" ? await localize(retryHref ?? "/yuujinchou") : null;
  return (
    <section className="yuujinchou yuujinchou-state" data-kind={kind}>
      <div className="yuujinchou-state-sky" aria-hidden="true">
        <ObservatoryRing />
        <span className="yuujinchou-state-star" />
      </div>
      <h1>{copy[0]}</h1>
      <p>{copy[1]}</p>
      <div className="yuujinchou-state-actions">
        {retry ? <a className="btn btn-primary" href={retry}>{t.retry}</a> : null}
        <Link className="btn" href="/">{t.backHome}</Link>
      </div>
    </section>
  );
}

// 观星台的服务端外壳：首屏直出这位的 <Comments>（回应标签），评论条数给标签角标；其余交互都在客户端 yuujinchou-observatory.tsx。
// now：“相识第 N 夜”按这次请求的时间算。服务端组件每次请求只渲染一次，数据层已经 await connection()，不进任何缓存
export async function YuujinchouObservatoryPage({ view, roster }: { view: YuujinchouCharacterView; roster: YuujinchouRosterEntry[] }) {
  let commentsCount = 0;
  try {
    commentsCount = (await getComments(view.commentRefId)).total;
  } catch (error) {
    unstable_rethrow(error);
  }
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return (
    <YuujinchouObservatory
      initial={{ view, commentsCount, comments: <Comments refId={view.commentRefId} refType="Yuujinchou" allowComment={view.allowComment} /> }}
      roster={roster}
      now={now}
    />
  );
}
