import { useCallback, useRef, useState } from "react"
import { createPortal } from "react-dom"
import ImageCropDialog from "@food/components/admin/ImageCropDialog"
import { IMAGE_ASPECTS, IMAGE_OUTPUT_WIDTHS } from "@food/components/admin/imageAspects"

/**
 * Crop picked pictures one at a time, to the shape the customer sees them in,
 * before a page uses them.
 *
 *   const { cropImages, cropDialog } = useImageCropQueue()
 *   cropImages(files, { kind: "category", title: "Crop category image", onDone: (files) => ... })
 *   ...render {cropDialog} once in the page.
 *
 * onDone gets the batch's files in the order picked, once the last one is
 * cropped: cropped images, plus anything that is not a croppable image (a
 * video, a PDF, a GIF or an SVG) passed through untouched. A cropped-away
 * (cancelled) picture is left out; when every one is, onDone is not called.
 * With several pictures the title reads "… (N left)".
 */

/** GIFs would lose their animation and SVGs their sharpness on a canvas. */
const isCroppable = (file) => {
  const type = String(file?.type || "").toLowerCase()
  // HEIC/HEIF cannot be drawn by most browsers, so they go up as picked.
  return type.startsWith("image/") && !["image/gif", "image/svg+xml", "image/heic", "image/heif"].includes(type)
}

export function useImageCropQueue() {
  // Each entry: { file, batch, index }. The dialog shows the first.
  const [queue, setQueue] = useState([])
  const queueRef = useRef(queue)
  queueRef.current = queue

  const settle = (batch, index, file) => {
    batch.results[index] = file
    batch.remaining -= 1
    if (batch.remaining === 0) {
      const files = batch.results.filter(Boolean)
      if (files.length) batch.onDone(files)
    }
  }

  const cropImages = useCallback((fileList, { kind, aspect, outputWidth, title, onDone }) => {
    const files = Array.from(fileList || []).filter(Boolean)
    if (!files.length) return
    const batch = {
      aspect: aspect ?? IMAGE_ASPECTS[kind] ?? 1,
      outputWidth: outputWidth ?? IMAGE_OUTPUT_WIDTHS[kind] ?? 1200,
      title: title || "Crop image",
      onDone,
      results: new Array(files.length).fill(null),
      remaining: files.length,
    }
    const toCrop = []
    files.forEach((file, index) => {
      if (isCroppable(file)) toCrop.push({ file, batch, index })
      else batch.results[index] = file
    })
    batch.remaining = toCrop.length
    if (!toCrop.length) {
      onDone(files)
      return
    }
    setQueue((q) => [...q, ...toCrop])
  }, [])

  const current = queue[0] || null
  const finish = (file) => {
    const head = queueRef.current[0]
    if (!head) return
    setQueue((q) => q.slice(1))
    settle(head.batch, head.index, file)
  }

  // Portalled to <body> above everything, and its clicks, focus and keys kept
  // to itself: a page whose own (Radix) modal is open would otherwise read a
  // click in the crop dialog as a click outside and close itself.
  const stop = (e) => e.stopPropagation()
  const cropDialog = current && typeof document !== "undefined" ? createPortal(
    <div
      style={{ position: "relative", zIndex: 2147483000, pointerEvents: "auto" }}
      onPointerDown={stop}
      onMouseDown={stop}
      onTouchStart={stop}
      onFocus={stop}
      onBlur={stop}
      onKeyDown={stop}
    >
    <ImageCropDialog
      file={current ? current.file : null}
      aspect={current ? current.batch.aspect : 1}
      outputWidth={current ? current.batch.outputWidth : 1200}
      title={current ? (queue.length > 1 ? `${current.batch.title} (${queue.length} left)` : current.batch.title) : ""}
      onDone={(file) => finish(file)}
      onCancel={() => finish(null)}
    />
    </div>,
    document.body,
  ) : null

  return { cropImages, cropDialog }
}

export default useImageCropQueue
