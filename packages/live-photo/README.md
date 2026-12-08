# Yozora 实况图

从 LivePhotoDemo 的本地提交 `aa579ae` 引入文件封装、校验、Motion Photo 合成与浏览器端媒体辅助函数，存放在当前 workspace（`@yozora/live-photo` 导出 `.` 与 `./browser`），不依赖相邻的 Demo 目录或 npm 发布。Phase 5 已移除旧版 Haklex 适配器与独立播放器样式，前后台现均由 `@suzuri/editor`（Plate）承载 `livePhoto` 节点与交互。

**写作**：文章、手记或页面切换富文本，在工具栏点 **Live photo** 或输入 `/live`。封面支持 JPEG、PNG、HEIC/HEIF，以及浏览器可解码的 WebP、GIF（静态封面）、AVIF、BMP；输入最多 20 MB / 2400 万像素。视频支持 MP4/M4V、MOV、WebM、MKV、AVI，输入最多 100 MB、30 秒、4K。插入、替换封面和替换视频都先准备兼容副本，再上传。已合规的 MP4 保留；其他输入按轨道换容器或转成 H.264、yuv420p、AAC（有音轨时）。存储的 MP4 最多 6 MB，超限仍无法压入时需缩短原片。源文件不被修改，HEIC/MOV 原件不会额外上传到图床。HDR、Dolby Vision 和未知高位深色彩暂不支持。

**转换接口**：鉴权 `POST /files/live-photo/normalize/:kind`（kind 为 image/video，multipart 字段 file），不写入图床或正文；204 表示沿用原 MP4，200 返回 JPEG 或 MP4 二进制。Core 单任务处理，工作文件随请求清理。视频和 HEIC 都只靠 Core 主机上的 ffprobe 与 ffmpeg（要 7.1 以上才能拼 iPhone 的分块 HEIC，并带 HEVC 解码、libx264、AAC；线上镜像由 scripts/deploy/core-image.Dockerfile 装好）：HEIC 先按整张算像素，超过 2400 万直接拒，再转 JPG；视频转 H.264 MP4；都是单线程，省内存。普通图片走原有流程。

**保存**：两个文件通过现有鉴权上传接口分别上传为 `image` 和 `file`；正文存 Suzuri（Plate）信封的 `livePhoto` 块，保留 `url`、`videoUrl` 等持久字段。Core 校验并投影 Markdown（封面、图注、视频链接），富文本和文件引用不丢失。附件按原有 Core 策略存放，不把原视频转存到浏览器草稿。

**阅读**：共用 ArticleBody 的 Plate 详情由 `PlateLivePhoto`（`@suzuri/editor/live-photo`）渲染，默认显示封面；长按或按住 LIVE 徽标播放，支持静音切换与 Motion Photo 下载（输出 JPEG Motion Photo，不代表 Apple 原生格式；跨域下载需资源服务器允许 CORS）。

**本地回归**：Core 的 `test/editor/plate-content.spec.ts` 测保存、URL 校验与媒体引用，`scripts/verify-live-photo-download.mjs` 与 `scripts/verify-admin-plate.mjs` 测下载合成与上传取消；浏览器回归由 `pnpm e2e:plate`（`scripts/e2e/plate-content.mjs`）和 `node scripts/e2e/live-photo.mjs` 覆盖。
