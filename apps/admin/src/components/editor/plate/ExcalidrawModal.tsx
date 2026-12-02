import type {
  SuzuriExcalidrawData,
  SuzuriExcalidrawEditorContext,
} from '@suzuri/editor/react'

import { Excalidraw } from '@excalidraw/excalidraw'
import { createElement, useEffect, useMemo, useRef, useState } from 'react'

import '@excalidraw/excalidraw/index.css'

type ExcalidrawApi = {
  getSceneElements: () => readonly { isDeleted?: boolean }[]
  getAppState: () => { viewBackgroundColor?: string; gridSize?: number | null }
  getFiles: () => Record<string, unknown>
}

function readDocumentDark(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark')
  )
}

function toSerializableScene(api: ExcalidrawApi): SuzuriExcalidrawData {
  const elements = api.getSceneElements().filter((item) => !item?.isDeleted)
  const rawState = api.getAppState()
  const state: Record<string, unknown> = {}
  if (typeof rawState.viewBackgroundColor === 'string') {
    state.viewBackgroundColor = rawState.viewBackgroundColor
  }
  if (
    typeof rawState.gridSize === 'number' ||
    rawState.gridSize === null
  ) {
    state.gridSize = rawState.gridSize
  }
  const files = api.getFiles()
  return JSON.parse(
    JSON.stringify({
      elements,
      state,
      ...(files && Object.keys(files).length > 0 ? { files } : {}),
    }),
  ) as SuzuriExcalidrawData
}

export default function ExcalidrawModal({
  data,
  onSave,
  onCancel,
}: SuzuriExcalidrawEditorContext) {
  const apiRef = useRef<ExcalidrawApi | null>(null)
  const [isDark, setIsDark] = useState(readDocumentDark)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const observer = new MutationObserver(() => {
      setIsDark(readDocumentDark())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    return () => observer.disconnect()
  }, [])

  const initialData = useMemo(() => {
    if (!data) return undefined
    return {
      elements: Array.isArray(data.elements) ? [...data.elements] : [],
      appState:
        data.state && typeof data.state === 'object' ? { ...data.state } : {},
      files:
        data.files && typeof data.files === 'object' ? { ...data.files } : {},
    }
  }, [data])

  const handleSave = () => {
    const api = apiRef.current
    if (!api) {
      onSave({ data })
      return
    }
    onSave({ data: toSerializableScene(api) })
  }

  return createElement(
    'div',
    { className: 'plate-excalidraw-modal', 'data-plate-excalidraw-modal': 'true' },
    createElement(
      'div',
      { className: 'plate-excalidraw-canvas' },
      createElement(Excalidraw, {
        initialData: initialData as any,
        theme: isDark ? 'dark' : 'light',
        excalidrawAPI: (api: unknown) => {
          apiRef.current = api as ExcalidrawApi
        },
      }),
    ),
    createElement(
      'div',
      { className: 'plate-excalidraw-actions' },
      createElement(
        'button',
        {
          type: 'button',
          className: 'plate-excalidraw-btn',
          onClick: onCancel,
        },
        '取消',
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'plate-excalidraw-btn is-primary',
          onClick: handleSave,
        },
        '保存白板',
      ),
    ),
  )
}
