import { useEffect, useId, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/** One dismissible help surface; native title bubbles are suppressed while mounted. */
export function ContextHelp({ enabled = true }: { enabled?: boolean }) {
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const dismiss = useRef<() => void>(() => {});
  const [help, setHelp] = useState<{ text: string; x: number; y: number; above: boolean } | null>(null);
  useEffect(() => {
    const scope = document.querySelector(".image-first-workbench, .image-first-empty") ?? document.body;
    const titles = new Map<HTMLElement, string>();
    let dwell: ReturnType<typeof setTimeout> | undefined;
    let bridge: ReturnType<typeof setTimeout> | undefined;
    let pending: HTMLElement | null = null;
    let owner: HTMLElement | null = null;
    let ownerText: string | undefined;
    let warmGroup: Element | null = null;
    let keyboard = true;
    let touch = false;
    let readingTip = false;

    const groupAt = (target: Element) => target.closest<HTMLElement>("[data-help-group]");
    const targetAt = (target: EventTarget | null) => target instanceof Element && scope.contains(target)
      ? target.closest<HTMLElement>("[data-loci-help]") : null;
    const inTip = (target: EventTarget | null) => target instanceof Node && surface.current?.contains(target);
    const releaseOwner = () => {
      if (!owner) return;
      const remaining = (owner.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(token => token && token !== id);
      if (remaining.length) owner.setAttribute("aria-describedby", remaining.join(" "));
      else owner.removeAttribute("aria-describedby");
      owner = null;
      ownerText = undefined;
    };
    const reset = () => {
      clearTimeout(dwell);
      clearTimeout(bridge);
      pending = null;
      readingTip = false;
      warmGroup = null;
      releaseOwner();
      setHelp(null);
    };
    const dismissTip = () => {
      if (owner && inTip(document.activeElement)) {
        keyboard = false;
        owner.focus({ preventScroll: true });
      }
      reset();
    };
    dismiss.current = dismissTip;

    const show = (target: HTMLElement, fromKeyboard: boolean) => {
      const text = target.dataset.lociHelp;
      if (!enabled || !text || !target.isConnected) return reset();
      const group = groupAt(target);
      const immediate = fromKeyboard || (group !== null && group === warmGroup);
      clearTimeout(bridge);
      if (owner === target || (!immediate && pending === target)) return;
      reset();
      pending = target;
      const reveal = () => {
        if (pending !== target || !target.isConnected || !scope.contains(target)) return;
        if (target.dataset.lociHelp !== text) return reset();
        pending = null;
        owner = target;
        ownerText = text;
        warmGroup = group;
        const describedBy = target.getAttribute("aria-describedby");
        target.setAttribute("aria-describedby", [describedBy, id].filter(Boolean).join(" "));
        const bounds = target.getBoundingClientRect();
        setHelp({ text, x: Math.max(12, Math.min(window.innerWidth - 300, bounds.left)),
          y: bounds.top >= 100 ? bounds.top - 8 : bounds.bottom + 8, above: bounds.top >= 100 });
      };
      if (immediate) reveal();
      else dwell = setTimeout(reveal, 500);
    };
    const suppressNative = (element: Element) => {
      const controls = [element, ...element.querySelectorAll("[title]")];
      for (const control of controls) if (control instanceof HTMLElement && control.hasAttribute("title")) {
        const value = control.title;
        titles.set(control, value); control.dataset.lociHelp = value; control.removeAttribute("title");
      }
    };
    suppressNative(scope);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") suppressNative(record.target as Element);
        else for (const node of record.addedNodes) if (node instanceof Element) suppressNative(node);
      }
      if (owner && (!owner.isConnected || owner.dataset.lociHelp !== ownerText)) reset();
    });
    observer.observe(scope, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });

    const ignorePointer = (event: MouseEvent) => {
      if ("pointerType" in event) touch = event.pointerType === "touch";
      return touch || event.buttons > 0;
    };
    const leaveTo = (related: EventTarget | null) => {
      const next = targetAt(related);
      if (next) { show(next, false); return; }
      const staysInGroup = related instanceof Element && warmGroup?.contains(related);
      if (!staysInGroup) warmGroup = null;
      if (!owner) { reset(); return; }
      // Keep the card across row gutters. Leaving has a short grace period to reach the card.
      clearTimeout(bridge);
      if (!staysInGroup) bridge = setTimeout(reset, 80);
    };
    // The card stays readable without taking pointer input from controls under its text.
    const overTip = (event: MouseEvent, target: EventTarget | null) => {
      if (!surface.current) return false;
      if (inTip(target)) return true;
      const next = targetAt(target);
      if (next && next !== owner && warmGroup && groupAt(next) === warmGroup) return false;
      const bounds = surface.current.getBoundingClientRect();
      return event.clientX >= bounds.left && event.clientX < bounds.right &&
        event.clientY >= bounds.top && event.clientY < bounds.bottom;
    };
    const pointerHover = (event: MouseEvent) => {
      if (ignorePointer(event)) return;
      const moving = event.type.endsWith("move");
      if (!moving) keyboard = false;
      if (overTip(event, event.target)) {
        readingTip = true;
        clearTimeout(bridge);
        return;
      }
      if (readingTip) {
        // Leaving the card may still hit the same underlying element.
        readingTip = false;
        leaveTo(event.target);
        return;
      }
      const target = targetAt(event.target);
      if (!target) return;
      if (moving) {
        if (target !== pending) return;
        // A cold list opens after the pointer settles, including movement within a wide row.
        pending = null;
      }
      show(target, false);
    };
    const pointerOut = (event: MouseEvent) => {
      if (ignorePointer(event) || (event.relatedTarget && overTip(event, event.relatedTarget))) return;
      readingTip = false;
      leaveTo(event.relatedTarget);
    };
    const focusIn = (event: FocusEvent) => {
      if (inTip(event.target)) { clearTimeout(bridge); return; }
      const target = targetAt(event.target);
      if (keyboard && target) show(target, true);
    };
    const focusOut = (event: FocusEvent) => {
      if (keyboard && !inTip(event.relatedTarget) && !targetAt(event.relatedTarget)) reset();
    };
    const pointerDown = (event: PointerEvent) => {
      if (!inTip(event.target)) { keyboard = false; touch = event.pointerType === "touch"; reset(); }
    };
    const keyDown = (event: KeyboardEvent) => {
      keyboard = true;
      if (event.key === "Escape") dismissTip();
      else if (["Enter", " "].includes(event.key) && !inTip(event.target)) reset();
    };
    const events = new AbortController();
    const listen = { capture: true, signal: events.signal };
    document.addEventListener("pointerover", pointerHover, listen);
    document.addEventListener("mouseover", pointerHover, listen);
    document.addEventListener("pointermove", pointerHover, listen);
    document.addEventListener("mousemove", pointerHover, listen);
    document.addEventListener("pointerout", pointerOut, listen);
    document.addEventListener("mouseout", pointerOut, listen);
    document.addEventListener("pointerdown", pointerDown, listen);
    document.addEventListener("pointercancel", reset, listen);
    document.addEventListener("focusin", focusIn, listen);
    document.addEventListener("focusout", focusOut, listen);
    document.addEventListener("keydown", keyDown, listen);
    document.addEventListener("scroll", reset, listen);
    window.addEventListener("blur", reset, listen);
    window.addEventListener("resize", reset, listen);
    return () => {
      events.abort();
      observer.disconnect();
      reset();
      for (const [control, title] of titles) { control.setAttribute("title", title); delete control.dataset.lociHelp; }
    };
  }, [id, enabled]);
  return help ? createPortal(<div ref={surface} data-help-surface={id} className="context-tooltip"
    style={{ left: help.x, top: help.y, transform: help.above ? "translateY(-100%)" : undefined }}>
    <div role="tooltip" id={id}>{help.text}</div>
    <button type="button" aria-label="Close tip" onClick={() => dismiss.current()}><X size={14} /></button>
  </div>, document.fullscreenElement ?? document.body) : null;
}

export function sanitizeRendererError(error: string): string {
  return error
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
    .replace(
      /(["'`])(?:(?:[A-Za-z]:[\\/])|(?:\\\\)|\/(?:Users|Volumes|private|home|root|var|tmp|scratch|opt|mnt|media|srv|data|proc|sys|etc|usr|[^\s"'`\r\n/]+)\/)[^\r\n"'`]*\1/g,
      "$1[local path redacted]$1",
    )
    .replace(
      /(?:(?:[A-Za-z]:[\\/])|(?:\\\\)|\/(?:Users|Volumes|private|home|root|var|tmp|scratch|opt|mnt|media|srv|data|proc|sys|etc|usr)\/)(?:(?:[^:\r\n"'`)\\/,]|,(?!\s*\/))+[\\/])*(?:[^:\r\n,"'`)\\/]|:(?!\s)|,(?!\s)|,(?=\s*[^:\r\n,"'`)\\/]+\.[A-Za-z0-9]{1,8}(?::|\s|$)))+/g,
      "[local path redacted]",
    )
    .slice(0, 4000);
}

export function ResearchError({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const details = sanitizeRendererError(error);
  const first = details.split("\n")[0];
  const summary = /source.*chang|fingerprint|checksum/i.test(first)
    ? "This source has changed. Reopen an intact copy to continue."
    : /existing plain directory|symlink|unavailable.*study/i.test(first)
      ? "This study is unavailable. Locate it again or open another image."
      : first.length > 180
        ? "This action could not be completed. Open details for the reason."
        : first;
  return (
    <div role="alert" className="research-alert recoverable-error">
      <div>
        <span>{summary}</span>
        <details>
          <summary>Details</summary>
          <pre>{details}</pre>
        </details>
      </div>
      <button aria-label="Dismiss" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
