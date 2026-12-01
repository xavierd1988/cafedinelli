const HEIGHT_PROPERTY = "--paper-viewport-min-height";

// The café is scaled as a whole. Convert the remaining visible pixels back
// into scene units so the paper reaches the bottom on tall screens too.
export function paperViewportHeight({ top, renderedWidth, localWidth, viewportBottom }) {
  if (![top, renderedWidth, localWidth, viewportBottom].every(Number.isFinite)
    || renderedWidth <= 0 || localWidth <= 0) return null;
  return Math.max(0, (viewportBottom - top + 2) / (renderedWidth / localWidth));
}

export function startPaperViewportFill(element, view) {
  let frame = null;
  let stopped = false;

  function measure() {
    frame = null;
    if (stopped || element.classList.contains("is-fullscreen")) return;
    const rect = element.getBoundingClientRect();
    const viewport = view.visualViewport;
    const height = paperViewportHeight({
      top: rect.top,
      renderedWidth: rect.width,
      localWidth: Number.parseFloat(element.style.width),
      viewportBottom: viewport ? viewport.offsetTop + viewport.height : view.innerHeight
    });
    if (height === null) return; // The desktop tree is hidden on mobile.
    const value = `${Math.ceil(height * 100) / 100}px`;
    if (element.style.getPropertyValue(HEIGHT_PROPERTY) !== value) {
      element.style.setProperty(HEIGHT_PROPERTY, value);
    }
  }

  function schedule() {
    if (!stopped && frame === null) frame = view.requestAnimationFrame(measure);
  }

  const resize = view.ResizeObserver ? new view.ResizeObserver(schedule) : null;
  const mutation = view.MutationObserver ? new view.MutationObserver(schedule) : null;
  resize?.observe(element);
  mutation?.observe(element, { attributes: true, attributeFilter: ["class", "style"] });
  view.addEventListener("resize", schedule);
  view.visualViewport?.addEventListener("resize", schedule);
  view.visualViewport?.addEventListener("scroll", schedule);
  schedule();

  return () => {
    stopped = true;
    if (frame !== null) view.cancelAnimationFrame(frame);
    resize?.disconnect();
    mutation?.disconnect();
    view.removeEventListener("resize", schedule);
    view.visualViewport?.removeEventListener("resize", schedule);
    view.visualViewport?.removeEventListener("scroll", schedule);
    element.style.removeProperty(HEIGHT_PROPERTY);
  };
}
