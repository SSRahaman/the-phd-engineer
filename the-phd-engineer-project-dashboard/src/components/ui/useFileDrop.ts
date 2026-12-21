"use client";
import { useState, type DragEvent } from "react";
import { toast } from "../Toaster";

type Target = { files: (files: File[]) => void } | { folder: (data: DataTransfer) => void };

function hasFiles(data: DataTransfer) {
  // During dragover the browser protects the file list. Types are available until drop.
  return data.types.includes("Files") || data.files.length > 0;
}

/** Only take OS files. Text, links and in-editor moves keep their native handlers. */
export function useFileDrop(target: Target, disabled = false) {
  const [over, setOver] = useState(false);
  function enter(e: DragEvent) {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setOver(!disabled);
  }

  function leave(e: DragEvent) {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setOver(false);
  }

  function drop(e: DragEvent) {
    const data = e.dataTransfer;
    if (!hasFiles(data)) return;
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    if (disabled) return;
    // >>> RULE: Skills reads folder entries synchronously before the drag data disappears.
    if ("folder" in target) return target.folder(data);
    if (Array.from(data.items).some(item => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory))
      return toast("Drop individual files here. Folders are supported in Skills.", "error");
    const files = Array.from(data.files);
    if (!files.length) return toast("Could not read the drop. Use the file picker instead.", "error");
    target.files(files);
  }

  return { over, handlers: { onDragEnter: enter, onDragOver: enter, onDragLeave: leave, onDrop: drop } };
}
