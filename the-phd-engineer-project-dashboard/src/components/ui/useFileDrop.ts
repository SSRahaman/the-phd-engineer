"use client";
import { useState, type DragEvent } from "react";
import { toast } from "../Toaster";

type Target = { files: (files: File[], element: EventTarget) => void } | { folder: (data: DataTransfer) => void };

function hasFiles(data: DataTransfer) {
  // During dragover the browser protects the file list. Types are available until drop.
  return data.types.includes("Files") || data.files.length > 0;
}

/** Only take OS files. Text, links and in-editor moves keep their native handlers. */
export function useFileDrop(target: Target, disabled = false) {
  const [overTarget, setOverTarget] = useState<EventTarget | null>(null);
  function enter(e: DragEvent) {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    // >>> WHY: React bubbles events from portalled dialogs through the page behind them.
    const allowed = !disabled && e.currentTarget.contains(e.target as Node);
    e.dataTransfer.dropEffect = allowed ? "copy" : "none";
    setOverTarget(allowed ? e.target : null);
  }

  function leave(e: DragEvent) {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setOverTarget(null);
  }

  function drop(e: DragEvent) {
    const data = e.dataTransfer;
    if (!hasFiles(data)) return;
    e.preventDefault();
    e.stopPropagation();
    setOverTarget(null);
    if (disabled || !e.currentTarget.contains(e.target as Node)) return;
    // >>> RULE: Skills reads folder entries synchronously before the drag data disappears.
    if ("folder" in target) return target.folder(data);
    if (Array.from(data.items).some(item => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory))
      return toast("Drop individual files here. Folders are supported in Skills.", "error");
    const files = Array.from(data.files);
    if (!files.length) return toast("Could not read the drop. Use the file picker instead.", "error");
    target.files(files, e.target);
  }

  return { over: !!overTarget, overTarget, handlers: { onDragEnter: enter, onDragOver: enter, onDragLeave: leave, onDrop: drop } };
}

/** Capture a file before an embedded editor can also consume the same drop as HTML. */
export function useImageDrop(insert: (images: File[]) => void, disabled = false) {
  const { over, handlers } = useFileDrop({ files: (files) => {
    const images = files.filter(file => file.type.startsWith("image/"));
    if (images.length !== files.length) toast("Only images can be dropped into this editor.", "warning");
    if (images.length) insert(images);
  } }, disabled);

  return {
    over,
    handlers: {
      onDragEnterCapture: handlers.onDragEnter,
      onDragOverCapture: handlers.onDragOver,
      onDragLeaveCapture: handlers.onDragLeave,
      onDropCapture: handlers.onDrop,
    },
  };
}
