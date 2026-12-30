import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

/**
 * 验证 Admin Wave 2 上传链路：
 * - filesApi.upload 的假 XMLHttpRequest 探针（进度 0→45→100 + Saving、预取消/在途取消与监听清理、
 *   video 300s / 非视频 60s 超时策略、withCredentials/x-uuid/基址前缀保留、401/422/503/断网/坏响应、DEV 日志）
 * - usePlateUploads 四类上传透传 { onProgress, signal }、任务+文档信号合并与串行队列 pending 不归零
 * - PlateEditor onNotify -> vue-sonner 桥接与 HTTP 错误不双弹
 */
export async function verifyAdminPlateUploadXhr({
  admin,
  require,
  schema,
  ts,
  vue,
}) {
  const toasts = []
  const fakeToast = {
    success: (msg) => toasts.push({ type: 'success', message: msg }),
    info: (msg) => toasts.push({ type: 'info', message: msg }),
    error: (msg) => toasts.push({ type: 'error', message: msg }),
  }
  const routerPushes = []
  const fakeRouter = {
    currentRoute: { value: { fullPath: '/posts/edit?id=185' } },
    push: (target) => routerPushes.push(target),
  }
  const fixedUuid = 'test-uuid-wave2-185'
  const baseApiUrl = 'https://blog.example.test/api/v2'

  // 编译并加载真实 utils/request.ts（只 mock 外部依赖 ofetch / vue-sonner / env / router / uuid）
  const requestCode = ts.transpileModule(
    readFileSync(new URL('src/utils/request.ts', admin), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  const requestMod = { exports: {} }
  const simpleCamelcaseKeys = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
        v,
      ]),
    )
  }
  vm.runInNewContext(requestCode, {
    module: requestMod,
    exports: requestMod.exports,
    require: (id) => {
      if (id === 'ofetch') return { ofetch: { create: () => async () => ({}) } }
      if (id === 'vue-sonner') return { toast: fakeToast }
      if (id === '@mx-space/api-client') return { simpleCamelcaseKeys }
      if (id === '~/constants/env') return { API_URL: baseApiUrl }
      if (id === '../router/router') return { router: fakeRouter }
      if (id === './index') return { uuid: () => fixedUuid }
      return require(id)
    },
    Headers,
    URLSearchParams,
    Date,
  })
  const requestExports = requestMod.exports

  assert.equal(
    requestExports.buildApiUrl('/files/upload', { type: 'video' }),
    'https://blog.example.test/api/v2/files/upload?type=video',
    'buildApiUrl 必须保留基址路径前缀并拼接 ?type=',
  )
  assert.equal(
    requestExports.buildApiUrl('/files/upload', undefined, 'https://blog.example.test/api/v2/'),
    'https://blog.example.test/api/v2/files/upload',
    'buildApiUrl 自动去重基址末尾斜杠',
  )

  // 可控假 XMLHttpRequest 与定时器探针
  const xhrInstances = []
  const timers = []
  let nextTimerId = 1
  const fakeSetTimeout = (fn, ms) => {
    const entry = { id: nextTimerId++, fn, ms, cleared: false }
    timers.push(entry)
    return entry.id
  }
  const fakeClearTimeout = (id) => {
    const entry = timers.find((t) => t.id === id)
    if (entry) entry.cleared = true
  }

  class FakeXMLHttpRequest {
    constructor() {
      this.method = null
      this.url = null
      this.async = true
      this.withCredentials = false
      this.headers = {}
      this.status = 0
      this.responseText = ''
      this.sentBody = null
      this.aborted = false
      this.progressRegisteredBeforeSend = false
      this.onload = null
      this.onerror = null
      this.onabort = null
      this.ontimeout = null
      this.upload = { onprogress: null }
      xhrInstances.push(this)
    }

    open(method, url, isAsync = true) {
      this.method = method
      this.url = url
      this.async = isAsync
    }

    setRequestHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    }

    send(body) {
      this.progressRegisteredBeforeSend =
        typeof this.upload.onprogress === 'function'
      this.sentBody = body
    }

    abort() {
      this.aborted = true
      this.onabort?.()
    }

    emitProgress(loaded, total, lengthComputable = true) {
      this.upload.onprogress?.({ loaded, total, lengthComputable })
    }

    respond(status, body) {
      this.status = status
      this.responseText = typeof body === 'string' ? body : JSON.stringify(body)
      this.onload?.()
    }

    failNetwork() {
      this.status = 0
      this.onerror?.()
    }
  }

  const loadFilesApi = (isDev = false) => {
    const debugLogs = []
    const filesSource = readFileSync(new URL('src/api/files.ts', admin), 'utf8').replaceAll(
      'import.meta.env.DEV',
      isDev ? 'true' : 'false',
    )
    const filesCode = ts.transpileModule(filesSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText
    const filesMod = { exports: {} }
    vm.runInNewContext(filesCode, {
      module: filesMod,
      exports: filesMod.exports,
      require: (id) => (id === '~/utils/request' ? requestExports : require(id)),
      XMLHttpRequest: FakeXMLHttpRequest,
      FormData,
      Headers,
      AbortController,
      AbortSignal,
      DOMException,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      console: { ...console, debug: (...args) => debugLogs.push(args) },
    })
    return { ...filesMod.exports, debugLogs }
  }

  const { filesApi, VIDEO_UPLOAD_TIMEOUT_MS, debugLogs: prodDebugLogs } = loadFilesApi(false)
  assert.equal(VIDEO_UPLOAD_TIMEOUT_MS, 300_000, '视频上传超时常量为 300_000ms')

  const makeFile = (name, type = 'video/mp4', bytes = 'demo') =>
    new File([bytes], name, { type })

  // 1) 真实 upload.onprogress 递增（0 → 45 → 100）+ Saving 等响应落盘 + 鉴权/前缀/FormData
  {
    xhrInstances.length = 0
    timers.length = 0
    const percents = []
    let resolved = false
    const file = makeFile('clip.mp4', 'video/mp4', 'video-bytes')
    const promise = filesApi
      .upload(file, 'video', undefined, (p) => percents.push(p))
      .then((res) => {
        resolved = true
        return res
      })

    assert.equal(xhrInstances.length, 1)
    const xhr = xhrInstances[0]
    assert.equal(xhr.method, 'POST')
    assert.equal(xhr.url, 'https://blog.example.test/api/v2/files/upload?type=video')
    assert.equal(xhr.withCredentials, true, '必须开启 withCredentials 携带会话 Cookie')
    assert.equal(xhr.headers['x-uuid'], fixedUuid, '必须附带同源 x-uuid 请求头')
    assert.equal(xhr.headers.authorization, undefined, '不得附加 Authorization 头')
    assert.equal(xhr.headers['content-type'], undefined, '不得手动覆盖 multipart Content-Type')
    assert.equal(xhr.progressRegisteredBeforeSend, true, 'upload.onprogress 必须在 send 之前注册')
    assert.ok(xhr.sentBody instanceof FormData)
    assert.equal(xhr.sentBody.get('file')?.name, 'clip.mp4', 'FormData 字段名必须为 file')
    assert.equal(timers[0]?.ms, 300_000, 'video 上传必须挂 300s 超时定时器')

    // 不可计算或 total <= 0 不上报
    xhr.emitProgress(100, 0, true)
    xhr.emitProgress(100, 1000, false)
    assert.deepEqual(percents, [], 'lengthComputable=false 或 total<=0 不得误报百分比')

    // 0 -> 45 -> 100 推进，但 100% 时仍需等服务端 2xx 响应（Saving… 阶段）
    xhr.emitProgress(0, 1000, true)
    xhr.emitProgress(450, 1000, true)
    xhr.emitProgress(1000, 1000, true)
    assert.deepEqual(percents, [0, 45, 100])
    await Promise.resolve()
    assert.equal(resolved, false, '100% 传完请求体后必须等 2xx 响应落地才 resolve')

    xhr.respond(200, { url: 'https://cdn.example/media/clip.mp4', name: 'clip.mp4' })
    const result = await promise
    assert.deepEqual(
      { ...result },
      {
        url: 'https://cdn.example/media/clip.mp4',
        name: 'clip.mp4',
      },
    )
    assert.equal(timers[0].cleared, true, '完成后必须清理超时定时器')
    assert.equal(xhr.upload.onprogress, null, '完成后必须清理 upload.onprogress')
    assert.equal(xhr.onload, null, '完成后必须清理 onload')
    assert.equal(xhr.onerror, null, '完成后必须清理 onerror')
    assert.equal(xhr.onabort, null, '完成后必须清理 onabort')
    assert.equal(prodDebugLogs.length, 0, '生产环境严禁打印上传调试日志')
  }

  // 2) 预取消（不发请求）与在途取消（xhr.abort + 清理监听 + 单次结算）
  {
    xhrInstances.length = 0
    const preAbort = new AbortController()
    preAbort.abort(new DOMException('pre-cancelled', 'AbortError'))
    await assert.rejects(
      filesApi.upload(makeFile('a.png', 'image/png'), 'image', preAbort.signal),
      /pre-cancelled/,
      '预取消 signal 直接 reject',
    )
    assert.equal(xhrInstances.length, 0, '预取消时不得创建或发送 XHR')

    const midAbort = new AbortController()
    const percents = []
    const inFlight = filesApi.upload(
      makeFile('b.mp4', 'video/mp4'),
      'video',
      midAbort.signal,
      (p) => percents.push(p),
    )
    assert.equal(xhrInstances.length, 1)
    const xhr = xhrInstances[0]
    xhr.emitProgress(30, 100, true)
    assert.deepEqual(percents, [30])

    midAbort.abort(new DOMException('user-cancelled', 'AbortError'))
    await assert.rejects(inFlight, /user-cancelled/)
    assert.equal(xhr.aborted, true, '在途取消必须调用 xhr.abort()')
    assert.equal(xhr.upload.onprogress, null, '取消后必须清理全部事件监听')
    assert.equal(xhr.onload, null)
    // 迟到的进度和响应不得再触发回调
    xhr.emitProgress(90, 100, true)
    xhr.respond(200, { url: 'https://cdn.example/late.mp4', name: 'late.mp4' })
    assert.deepEqual(percents, [30])
  }

  // 3) 超时策略：video 固定 300s（即使带 signal），非视频无 signal 60s、有 signal 不强加定时器
  {
    xhrInstances.length = 0
    timers.length = 0
    const ext = new AbortController()
    const videoJob = filesApi.upload(makeFile('slow.mp4'), 'video', ext.signal)
    assert.equal(timers.length, 1)
    assert.equal(timers[0].ms, 300_000, 'video 带 signal 仍启用 300s 超时')
    timers[0].fn()
    await assert.rejects(
      videoJob,
      (err) => err && err.name === 'TimeoutError',
      'video 超时必须独立 reject TimeoutError',
    )
    assert.equal(xhrInstances[0].aborted, true, '超时触发后必须中止 XHR')

    xhrInstances.length = 0
    timers.length = 0
    const imgNoSignal = filesApi.upload(makeFile('img.png', 'image/png'), 'image')
    assert.equal(timers.length, 1)
    assert.equal(timers[0].ms, 60_000, '非视频无外部 signal 保持 60s 默认超时')
    timers[0].fn()
    await assert.rejects(
      imgNoSignal,
      (err) => err && err.name === 'TimeoutError',
    )

    xhrInstances.length = 0
    timers.length = 0
    const imgSignal = new AbortController()
    const imgWithSignal = filesApi.upload(
      makeFile('img2.png', 'image/png'),
      'image',
      imgSignal.signal,
    )
    assert.equal(timers.length, 0, '非视频带外部 signal 不强加 60s 定时器（对齐 ofetch 行为）')
    xhrInstances[0].respond(200, { url: 'https://cdn.example/img2.png', name: 'img2.png' })
    assert.equal((await imgWithSignal).name, 'img2.png')
  }

  // 4) 401 / 422（字符串、数组、缺省）/ 503 / 断网 onerror / 空体、非 JSON、缺字段
  {
    // 401
    toasts.length = 0
    routerPushes.length = 0
    xhrInstances.length = 0
    const p401 = filesApi.upload(makeFile('u.png', 'image/png'), 'image')
    xhrInstances[0].respond(401, { message: 'Unauthorized' })
    await assert.rejects(
      p401,
      (err) => err instanceof requestExports.SystemError && err.statusCode === 401,
    )
    assert.deepEqual(routerPushes, ['/login?from=%2Fposts%2Fedit%3Fid%3D185'])
    assert.equal(toasts.length, 0, '401 跳转登录页且不弹多余 toast')

    // 422 字符串
    toasts.length = 0
    xhrInstances.length = 0
    const p422Str = filesApi.upload(makeFile('bad.png', 'image/png'), 'image')
    xhrInstances[0].respond(422, { message: '图片格式不支持' })
    await assert.rejects(
      p422Str,
      (err) =>
        err instanceof requestExports.BusinessError &&
        err.statusCode === 422 &&
        err.message === '图片格式不支持',
    )
    assert.deepEqual(toasts, [{ type: 'error', message: '图片格式不支持' }])

    // 422 数组
    toasts.length = 0
    xhrInstances.length = 0
    const p422Arr = filesApi.upload(makeFile('bad2.png', 'image/png'), 'image')
    xhrInstances[0].respond(422, { message: ['格式不支持', '超过大小限制'] })
    await assert.rejects(
      p422Arr,
      (err) =>
        err instanceof requestExports.BusinessError &&
        err.message === '格式不支持, 超过大小限制',
    )
    assert.deepEqual(toasts, [{ type: 'error', message: '格式不支持, 超过大小限制' }])

    // 422 无 message 回退 "请求失败"
    toasts.length = 0
    xhrInstances.length = 0
    const p422Empty = filesApi.upload(makeFile('bad3.png', 'image/png'), 'image')
    xhrInstances[0].respond(422, {})
    await assert.rejects(
      p422Empty,
      (err) =>
        err instanceof requestExports.BusinessError && err.message === '请求失败',
    )
    assert.deepEqual(toasts, [{ type: 'error', message: '请求失败' }])

    // 503 (>= 500)
    toasts.length = 0
    xhrInstances.length = 0
    const p503 = filesApi.upload(makeFile('s.mp4', 'video/mp4'), 'video')
    xhrInstances[0].respond(503, { message: 'Storage unavailable' })
    await assert.rejects(
      p503,
      (err) => err instanceof requestExports.SystemError && err.statusCode === 503,
    )
    assert.deepEqual(toasts, [{ type: 'error', message: '服务器错误，请稍后重试' }])

    // 断网 onerror：不误走 handleHttpError（不弹 toast）
    toasts.length = 0
    xhrInstances.length = 0
    const pNet = filesApi.upload(makeFile('net.mp4', 'video/mp4'), 'video')
    xhrInstances[0].failNetwork()
    await assert.rejects(pNet, /网络错误/)
    assert.equal(toasts.length, 0, 'XHR 断网不得误走 handleHttpError 弹重复 toast')

    // 2xx 坏响应：空体、非 JSON、缺 url、缺 name、空串
    for (const [label, body] of [
      ['空体', ''],
      ['非 JSON', '<html>ok</html>'],
      ['缺 name', JSON.stringify({ url: 'https://cdn.example/a.png' })],
      ['缺 url', JSON.stringify({ name: 'a.png' })],
      ['空 url', JSON.stringify({ url: '  ', name: 'a.png' })],
      ['数组', JSON.stringify([{ url: 'https://cdn.example/a.png', name: 'a.png' }])],
    ]) {
      xhrInstances.length = 0
      const bad = filesApi.upload(makeFile('x.png', 'image/png'), 'image')
      xhrInstances[0].respond(200, body)
      await assert.rejects(bad, /响应/, `2xx ${label} 必须 reject`)
    }
  }

  // 5) DEV 脱敏日志验证
  {
    xhrInstances.length = 0
    const devMod = loadFilesApi(true)
    const pDev = devMod.filesApi.upload(makeFile('dev.png', 'image/png', '1234'), 'image')
    xhrInstances[0].respond(200, { url: 'https://cdn.example/dev.png', name: 'dev.png' })
    await pDev
    assert.equal(devMod.debugLogs.length, 1, 'DEV 环境应打印一次脱敏上传日志')
    const [tag, payload] = devMod.debugLogs[0]
    assert.equal(tag, '[files/upload]')
    assert.equal(payload.statusCode, 200)
    assert.equal(payload.method, 'POST')
    assert.equal(payload.url, 'https://blog.example.test/api/v2/files/upload?type=image')
    assert.equal(payload.params.type, 'image')
    assert.equal(payload.params.name, 'dev.png')
    assert.equal(payload.response.uploaded, true)
    assert.equal(payload.response.name, 'dev.png')
  }

  // 6) usePlateUploads：四类上传透传 { onProgress, signal } + 串行队列 pending 不提前归零 + 任务级取消
  {
    const uploadCalls = []
    const fakeMedia = {
      prepareCover: async (file, sig) => {
        sig?.throwIfAborted()
        return { file, width: 640, height: 480 }
      },
      prepareClip: async (file, sig) => {
        sig?.throwIfAborted()
        return file
      },
    }
    const uploadsCode = ts.transpileModule(
      readFileSync(new URL('src/components/editor/plate/uploads.ts', admin), 'utf8'),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText
    const uploadsMod = { exports: {} }
    vm.runInNewContext(uploadsCode, {
      module: uploadsMod,
      exports: uploadsMod.exports,
      require: (id) => {
        if (id === 'vue') return vue
        if (id === '@suzuri/editor/schema') return schema
        if (id === '~/api/files') {
          return {
            filesApi: {
              upload: (file, type, signal, onProgress) =>
                new Promise((resolve, reject) => {
                  const entry = {
                    file,
                    type,
                    signal,
                    onProgress,
                    resolve: (url) => resolve({ url, name: file.name }),
                    reject,
                  }
                  uploadCalls.push(entry)
                  if (signal?.aborted) {
                    reject(signal.reason)
                    return
                  }
                  signal?.addEventListener('abort', () => reject(signal.reason), {
                    once: true,
                  })
                }),
            },
          }
        }
        if (id === '~/api/helper') return { helperApi: { linkMeta: async () => null } }
        if (id === '../live-photo-media') return fakeMedia
        return require(id)
      },
      AbortController,
      AbortSignal,
      DOMException,
      setTimeout,
      clearTimeout,
    })

    const { usePlateUploads, pendingUploadsError } = uploadsMod.exports
    const u = usePlateUploads()
    const seenVideoProgress = []
    const seenAudioProgress = []
    const task1Abort = new AbortController()
    const task2Abort = new AbortController()

    const p1 = u.uploadVideo(makeFile('first.mp4', 'video/mp4'), {
      onProgress: (p) => seenVideoProgress.push(p),
      signal: task1Abort.signal,
    })
    const p2 = u.uploadAudio(makeFile('second.mp3', 'audio/mpeg'), {
      onProgress: (p) => seenAudioProgress.push(p),
      signal: task2Abort.signal,
    })

    // 两项同步入队，pending 立即为 2，但串行队列先只发出第 1 项 XHR
    assert.equal(u.pending.value, 2, '连续两项入队时 pending 立即为 2')
    assert.match(pendingUploadsError(), /2 个/)
    assert.equal(uploadCalls.length, 1, '串行队列应先启动第 1 项')
    assert.equal(uploadCalls[0].type, 'video')
    uploadCalls[0].onProgress(42)
    assert.deepEqual(seenVideoProgress, [42], 'uploadVideo 必须透传 onProgress')

    // 完成第 1 项：pending 降到 1（绝不归零），紧接着第 2 项立即启动
    uploadCalls[0].resolve('https://cdn.example/first.mp4')
    const r1 = await p1
    assert.equal(r1.url, 'https://cdn.example/first.mp4')
    assert.equal(u.pending.value, 1, '第 1 项完成后第 2 项在途，pending 绝不归零放行发布')
    assert.match(pendingUploadsError(), /1 个/)
    assert.equal(uploadCalls.length, 2, '第 1 项完成后立刻衔接启动第 2 项')
    assert.equal(uploadCalls[1].type, 'file')
    uploadCalls[1].onProgress(88)
    assert.deepEqual(seenAudioProgress, [88], 'uploadAudio 必须透传 onProgress')

    // 在途取消第 2 项（任务级 signal）
    task2Abort.abort(new DOMException('cancel-audio', 'AbortError'))
    await assert.rejects(p2, /cancel-audio/)
    assert.equal(u.pending.value, 0)
    assert.equal(pendingUploadsError(), null)

    // Live Photo cover + video 同样透传 onProgress 和 signal
    const lpCoverProg = []
    const lpVideoProg = []
    const lpAbort = new AbortController()
    const lpCover = u.uploadLivePhoto({
      file: makeFile('cover.jpg', 'image/jpeg'),
      kind: 'cover',
      onProgress: (p) => lpCoverProg.push(p),
      signal: lpAbort.signal,
    })
    const lpVideo = u.uploadLivePhoto({
      file: makeFile('motion.mov', 'video/quicktime'),
      kind: 'video',
      onProgress: (p) => lpVideoProg.push(p),
      signal: lpAbort.signal,
    })
    // 等待 cover 的 prepareCover 完成
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(uploadCalls.length, 3)
    assert.equal(uploadCalls[2].type, 'image')
    uploadCalls[2].onProgress(60)
    assert.deepEqual(lpCoverProg, [60])
    uploadCalls[2].resolve('https://cdn.example/cover.jpg')
    await lpCover
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(uploadCalls.length, 4)
    assert.equal(uploadCalls[3].type, 'file')
    uploadCalls[3].onProgress(75)
    assert.deepEqual(lpVideoProg, [75])
    uploadCalls[3].resolve('https://cdn.example/motion.mp4')
    await lpVideo
    assert.equal(u.pending.value, 0)
  }

  // 7) PlateEditor onNotify 桥接至 vue-sonner 与 HTTP 错误不双弹
  {
    toasts.length = 0
    const rendered = []
    let mountHook = null
    const plateSrc = readFileSync(
      new URL('src/components/editor/plate/PlateEditor.tsx', admin),
      'utf8',
    )
    const plateCode = ts.transpileModule(plateSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        jsxFactory: '__h',
        jsxFragmentFactory: '__Frag',
      },
    }).outputText
    const plateMod = { exports: {} }
    vm.runInNewContext(plateCode, {
      module: plateMod,
      exports: plateMod.exports,
      require: (id) => {
        if (id === '@suzuri/editor/react') return { SuzuriEditor: () => null }
        if (id === '@suzuri/editor/schema') return schema
        if (id === 'react') return require('react')
        if (id === 'react-dom/client') {
          return {
            createRoot: () => ({
              render: (el) => rendered.push(el),
              unmount: () => {},
            }),
          }
        }
        if (id === 'vue') {
          return { ...vue, onMounted: (fn) => { mountHook = fn }, onBeforeUnmount: () => {} }
        }
        if (id === 'vue-sonner') return { toast: fakeToast }
        if (id === './initial-value') return { prepareInitialValue: (v) => ({ status: 'ok', value: v }) }
        if (id === '../../../../../../shared/ai-dialogue-participants') {
          return { DEFAULT_AI_DIALOGUE_PARTICIPANTS: { user: { label: '站长' } } }
        }
        if (id === '~/utils/request') return requestExports
        if (id === '~/utils/rich-content') return { hasMarkdownContent: () => true }
        if (id === '@fontsource-variable/noto-serif-sc' || id === './plate-editor.css') return {}
        return require(id)
      },
      __h: vue.h,
      __Frag: vue.Fragment,
      Date,
    })

    plateMod.exports.PlateEditor.setup(
      { documentKey: 'notify-test', variant: 'article', surface: 'transparent', toolbarVariant: 'card' },
      { slots: {}, attrs: {}, emit: () => {}, expose: () => {} },
    )
    mountHook()
    const suzuriEl = rendered.at(-1)
    assert.equal(typeof suzuriEl?.props?.onNotify, 'function', 'PlateEditor 必须向 SuzuriEditor 传入 onNotify')

    // 常规编辑器通知转发到 vue-sonner
    suzuriEl.props.onNotify({ type: 'success', message: '已剪切块' })
    suzuriEl.props.onNotify({ type: 'info', message: '无法抓取链接预览' })
    suzuriEl.props.onNotify({ type: 'error', message: 'Invalid URL' })
    assert.deepEqual(toasts, [
      { type: 'success', message: '已剪切块' },
      { type: 'info', message: '无法抓取链接预览' },
      { type: 'error', message: 'Invalid URL' },
    ])

    // HTTP 422 / 503 已由 handleHttpError 弹过 toast，经 onNotify 再抛同错时不得双弹
    toasts.length = 0
    xhrInstances.length = 0
    const p503 = filesApi.upload(makeFile('dup.mp4', 'video/mp4'), 'video')
    xhrInstances[0].respond(503, {})
    const err503 = await p503.catch((e) => e)
    suzuriEl.props.onNotify({ type: 'error', message: err503.message })
    assert.deepEqual(
      toasts,
      [{ type: 'error', message: '服务器错误，请稍后重试' }],
      '503 错误经 onNotify 不得双弹 toast',
    )

    toasts.length = 0
    xhrInstances.length = 0
    const p422 = filesApi.upload(makeFile('dup.png', 'image/png'), 'image')
    xhrInstances[0].respond(422, { message: ['尺寸超限', '请压缩'] })
    const err422 = await p422.catch((e) => e)
    suzuriEl.props.onNotify({ type: 'error', message: err422.message })
    assert.deepEqual(
      toasts,
      [{ type: 'error', message: '尺寸超限, 请压缩' }],
      '422 错误经 onNotify 不得双弹 toast',
    )

    // 断网未走 handleHttpError，经 onNotify 仍正常弹 1 次
    toasts.length = 0
    xhrInstances.length = 0
    const pOff = filesApi.upload(makeFile('off.png', 'image/png'), 'image')
    xhrInstances[0].failNetwork()
    const errOff = await pOff.catch((e) => e)
    suzuriEl.props.onNotify({ type: 'error', message: errOff.message })
    assert.equal(toasts.length, 1, '断网未走 handleHttpError 时，onNotify 正常提示 1 次')
  }
}
