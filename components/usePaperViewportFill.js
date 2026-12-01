"use client";

import { useLayoutEffect } from "react";
import { startPaperViewportFill } from "../lib/paperViewport.js";

export function usePaperViewportFill(element) {
  useLayoutEffect(() => {
    if (element) return startPaperViewportFill(element, window);
  }, [element]);
}
