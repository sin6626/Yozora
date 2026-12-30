import type {
  SuzuriAudioUploadHandler,
  SuzuriExcalidrawSaveHandler,
  SuzuriLinkCardResolver,
  SuzuriLivePhotoDownloadHandler,
  SuzuriLivePhotoUploadHandler,
  SuzuriUploadHandler,
  SuzuriVideoUploadHandler,
} from '@suzuri/editor/react'

import {
  isSafeMediaAudioUrl,
  isSafeMediaImageUrl,
  isSafeMediaVideoUrl,
} from '@suzuri/editor/schema'
import { getCurrentInstance, onBeforeUnmount, readonly, ref } from 'vue'

import { filesApi } from '~/api/files'
import { helperApi } from '~/api/helper'

import { prepareClip, prepareCover } from '../live-photo-media'

async function naturalSize(file: Blob) {
  try {
    const bitmap = await createImageBitmap(file)
    const size = { naturalWidth: bitmap.width, naturalHeight: bitmap.height }
    bitmap.close()
    return size
  } catch {
    return {}
  }
}

function titleFromFilename(name: string) {
  const cleaned = name.replace(/\.[^.]+$/, '').trim()
  return cleaned || undefined
}

// 只把 Core 返回的持久地址写进正文；本地 blob:/data: 预览地址一律拒绝（关掉页面就失效）。
export function persistentUrl(
  url: string,
  kind: 'image' | 'video' | 'audio',
) {
  const safe =
    kind === 'image'
      ? isSafeMediaImageUrl(url)
      : kind === 'video'
        ? isSafeMediaVideoUrl(url)
        : isSafeMediaAudioUrl(url)
  if (!/^https?:\/\//i.test(url) || !safe) {
    throw new Error('上传返回的地址无效')
  }
  return url
}

// 全后台还没传完的个数，写作页发布前看它（上传完成前正文里还没有那张图，这时发布会丢图）。
// ponytail: 全局一个计数，同时开两个编辑器时互相挡发布；真要并排编辑再按编辑器分开。
const allPending = ref(0)

export function pendingUploadsError() {
  return allPending.value > 0
    ? `还有 ${allPending.value} 个媒体文件在上传，传完再发布（现在发布会缺这些内容）。`
    : null
}

export const VIDEO_UPLOAD_MAX_BYTES = 80 * 1024 * 1024

/**
 * Plate（Suzuri）编辑器的上传与媒体处理：图片、实况图封面与视频优先传对象存储（视频无对象存储时降级 Core 本地存储），实况短片/音频传 Core 附件，正文里只存持久地址。
 * 写作页和译文编辑都要传给 PlateEditor：不传的话 Suzuri 默认把图片读成 data:、音视频存成 blob:，关掉页面就没了。
 * pending 是这个编辑器还没传完的个数；cancel() 取消进行中的上传（换文档时调用，组件卸载时自动调用），取消的不会插进正文。
 */
function combineAbortSignals(
  own: AbortSignal,
  external?: AbortSignal,
): AbortSignal {
  if (!external) return own
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([external, own])
  }
  const merged = new AbortController()
  const abortFrom = (source: AbortSignal) => {
    if (!merged.signal.aborted) {
      merged.abort(source.reason)
    }
  }
  if (external.aborted) {
    abortFrom(external)
    return merged.signal
  }
  if (own.aborted) {
    abortFrom(own)
    return merged.signal
  }
  const onExternal = () => {
    own.removeEventListener('abort', onOwn)
    abortFrom(external)
  }
  const onOwn = () => {
    external.removeEventListener('abort', onExternal)
    abortFrom(own)
  }
  external.addEventListener('abort', onExternal, { once: true })
  own.addEventListener('abort', onOwn, { once: true })
  return merged.signal
}

function waitTurn(prev: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    prev.then(finish, finish)
  })
}

export function usePlateUploads() {
  const pending = ref(0)
  let controller = new AbortController()
  let activeTail: Promise<void> | null = null

  const track = async <T>(
    job: (signal: AbortSignal) => Promise<T>,
    externalSignal?: AbortSignal,
  ) => {
    const signal = combineAbortSignals(controller.signal, externalSignal)
    signal.throwIfAborted()
    pending.value++
    allPending.value++
    const prev = activeTail
    let releaseTurn!: () => void
    const currentTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve
    })
    activeTail = currentTurn
    try {
      if (prev) {
        await waitTurn(prev, signal)
        signal.throwIfAborted()
      }
      const result = await job(signal)
      signal.throwIfAborted()
      return result
    } finally {
      if (activeTail === currentTurn) {
        activeTail = null
      }
      releaseTurn()
      pending.value--
      allPending.value--
    }
  }
  const cancel = () => {
    controller.abort()
    controller = new AbortController()
  }
  if (getCurrentInstance()) onBeforeUnmount(cancel)

  const uploadImage: SuzuriUploadHandler = (file, options) =>
    track(async (signal) => {
      const [{ url }, size] = await Promise.all([
        filesApi.upload(file, 'image', signal, options?.onProgress),
        naturalSize(file),
      ])
      signal.throwIfAborted()
      return { url: persistentUrl(url, 'image'), ...size }
    }, options?.signal)

  const uploadLivePhoto: SuzuriLivePhotoUploadHandler = ({
    file,
    kind,
    onProgress,
    signal,
  }) =>
    track(async (abort) => {
      // 编辑器自己的取消（关掉对话框、换了文件、点 Cancel）和换文档/卸载都会停下转换与上传
      if (kind === 'cover') {
        const cover = await prepareCover(file, abort)
        abort.throwIfAborted()
        const { url } = await filesApi.upload(
          cover.file,
          'image',
          abort,
          onProgress,
        )
        abort.throwIfAborted()
        return {
          url: persistentUrl(url, 'image'),
          naturalWidth: cover.width,
          naturalHeight: cover.height,
        }
      }
      const clip = await prepareClip(file, abort)
      abort.throwIfAborted()
      const { url } = await filesApi.upload(clip, 'file', abort, onProgress)
      abort.throwIfAborted()
      return { url: persistentUrl(url, 'video') }
    }, signal)

  const uploadVideo: SuzuriVideoUploadHandler = async (file, options) => {
    const signal = combineAbortSignals(controller.signal, options?.signal)
    signal.throwIfAborted()
    if (file.size > VIDEO_UPLOAD_MAX_BYTES) {
      throw new Error('视频文件超过 80MB 上限，请压缩后再上传')
    }
    return track(async (activeSignal) => {
      const { url } = await filesApi.upload(
        file,
        'video',
        activeSignal,
        options?.onProgress,
      )
      activeSignal.throwIfAborted()
      return {
        url: persistentUrl(url, 'video'),
        title: titleFromFilename(file.name),
      }
    }, options?.signal)
  }

  const uploadAudio: SuzuriAudioUploadHandler = (file, options) =>
    track(async (signal) => {
      const { url } = await filesApi.upload(
        file,
        'file',
        signal,
        options?.onProgress,
      )
      signal.throwIfAborted()
      return {
        url: persistentUrl(url, 'audio'),
        title: titleFromFilename(file.name),
      }
    }, options?.signal)

  const downloadLivePhoto: SuzuriLivePhotoDownloadHandler = async ({
    url,
    videoUrl,
    alt,
  }) => {
    const safeCover = persistentUrl(url, 'image')
    const safeVideo = persistentUrl(videoUrl, 'video')
    const signal = controller.signal
    const [coverRes, clipRes] = await Promise.all([
      fetch(safeCover, { signal }),
      fetch(safeVideo, { signal }),
    ])
    if (!coverRes.ok || !clipRes.ok) {
      throw new Error('下载实况图资源失败')
    }
    const [coverBlob, clipBlob] = await Promise.all([
      coverRes.blob(),
      clipRes.blob(),
    ])
    signal.throwIfAborted()
    const [{ createMotionPhoto }, { readImage }] = await Promise.all([
      import('@yozora/live-photo'),
      import('@yozora/live-photo/browser'),
    ])
    const coverFile = new File([coverBlob], 'cover.jpg', {
      type: coverBlob.type || 'image/jpeg',
    })
    const cleanCover = await readImage(coverFile, signal)
    signal.throwIfAborted()
    const motionPhoto = await createMotionPhoto(cleanCover.blob, clipBlob)
    signal.throwIfAborted()
    const objectUrl = URL.createObjectURL(motionPhoto)
    try {
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      const baseName = (alt || 'live-photo')
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim()
      anchor.download = `${baseName || 'live-photo'}.jpg`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    }
  }

  const resolveLinkCard: SuzuriLinkCardResolver = (url, signal) => {
    const combined = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal
    return helperApi.linkMeta(url, combined)
  }

  // Plate 54 Excalidraw 场景 JSON 直接保存在节点 data 中，静态阅读态由 Suzuri 直接从 scene data 渲染 SVG 预览。
  const saveExcalidraw: SuzuriExcalidrawSaveHandler = async () => {}

  return {
    pending: readonly(pending),
    uploadImage,
    uploadLivePhoto,
    downloadLivePhoto,
    uploadVideo,
    uploadAudio,
    resolveLinkCard,
    saveExcalidraw,
    cancel,
  }
}
