import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./ContextHelp.css";

type ShownHelp = { owner: HTMLElement; text: string; caption?: string; placement?: string };

function repeatsVisibleLabel(target: HTMLElement, text: string): boolean {
  if (target.dataset.helpCaption) return false;
  const label = (target.innerText ?? target.textContent ?? "").trim().replace(/\s+/g, " ");
  if (!label || label !== text.trim()) return false;
  // Icon-only buttons and clipped labels still need a readable name.
  const clipped = (element: Element) => element.scrollWidth > element.clientWidth + 1;
  return !clipped(target) && ![...target.children].some(clipped);
}

/** Native titles and explicitly authored help share one dismissible surface per window or dialog. */
export function ContextHelp({ enabled = true, scopeRef }: {
  enabled?: boolean;
  scopeRef?: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const [help, setHelp] = useState<ShownHelp | null>(null);

  useLayoutEffect(() => {
    if (!surface.current || !help) return;
    const anchor = help.owner.getBoundingClientRect();
    const tip = surface.current.getBoundingClientRect();
    const gap = 6, edge = 8;
    let x = anchor.left + (anchor.width - tip.width) / 2;
    let y = anchor.bottom + gap;
    if (help.placement === "side" && anchor.right + gap + tip.width <= window.innerWidth - edge) {
      x = anchor.right + gap;
      y = anchor.top;
    } else if (help.placement === "side" && anchor.left - gap - tip.width >= edge) {
      x = anchor.left - gap - tip.width;
      y = anchor.top;
    } else if ((help.placement !== "below" || y + tip.height > window.innerHeight - edge) && anchor.top - gap - tip.height >= edge) {
      y = anchor.top - gap - tip.height;
    }
    surface.current.style.left = `${Math.max(edge, Math.min(x, window.innerWidth - edge - tip.width))}px`;
    surface.current.style.top = `${Math.max(edge, Math.min(y, window.innerHeight - edge - tip.height))}px`;
  }, [help]);

  useEffect(() => {
    const scope = scopeRef?.current ?? document.querySelector(".image-first-workbench, .image-first-empty") ?? document.body;
    const titles = new WeakMap<HTMLElement, string>();
    let dwell: ReturnType<typeof setTimeout> | undefined;
    let bridge: ReturnType<typeof setTimeout> | undefined;
    let pending: HTMLElement | null = null;
    let owner: HTMLElement | null = null;
    let ownerText: string | undefined;
    let warmGroup: Element | null = null;
    let keyboard = true;
    let touch = false;
    let readingTip = false;
    let press: { x: number; y: number } | null = null;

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
        if (pending !== target) return;
        pending = null;
        if (!target.isConnected || !scope.contains(target) || target.dataset.lociHelp !== text || repeatsVisibleLabel(target, text)) return;
        owner = target;
        ownerText = text;
        warmGroup = group;
        const describedBy = target.getAttribute("aria-describedby");
        target.setAttribute("aria-describedby", [describedBy, id].filter(Boolean).join(" "));
        setHelp({ owner: target, text, caption: target.dataset.helpCaption, placement: group?.dataset.helpGroup });
      };
      if (immediate) reveal();
      else dwell = setTimeout(reveal, 500);
    };
    const suppressNative = (element: Element) => {
      for (const control of [element, ...element.querySelectorAll("[title]")]) {
        if (!(control instanceof HTMLElement) || !control.hasAttribute("title")) continue;
        titles.set(control, control.title);
        control.dataset.lociHelp = control.title;
        control.removeAttribute("title");
      }
    };
    const restoreNative = (element: Element) => {
      // A project can replace many thousands of rows over a session. Retain no detached trees.
      for (const control of [element, ...element.querySelectorAll("[data-loci-help]")]) {
        if (!(control instanceof HTMLElement)) continue;
        const title = titles.get(control);
        if (title === undefined) continue;
        if (!control.hasAttribute("title")) control.setAttribute("title", title);
        delete control.dataset.lociHelp;
        titles.delete(control);
      }
    };
    suppressNative(scope);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes" && record.attributeName === "title") suppressNative(record.target as Element);
        if (record.attributeName === "aria-activedescendant" && keyboard && record.target === document.activeElement) {
          const selectedId = document.activeElement.getAttribute("aria-activedescendant");
          const target = selectedId && targetAt(document.getElementById(selectedId));
          if (target) show(target, true);
          else reset();
        }
        if (record.type === "childList") {
          for (const node of record.removedNodes) {
            if (node instanceof Element && !scope.contains(node)) restoreNative(node);
          }
          for (const node of record.addedNodes) if (node instanceof Element && scope.contains(node)) suppressNative(node);
        }
      }
      if ((pending && !scope.contains(pending)) || (warmGroup && !scope.contains(warmGroup))) reset();
      if (owner && (!scope.contains(owner) || owner.dataset.lociHelp !== ownerText ||
        records.some(record => record.target === owner && record.attributeName === "data-help-caption"))) reset();
    });
    observer.observe(scope, { childList: true, subtree: true, attributes: true, attributeFilter: ["title", "data-loci-help", "data-help-caption", "aria-activedescendant"] });

    const ignorePointer = (event: MouseEvent) => {
      if ("pointerType" in event) touch = event.pointerType === "touch";
      if (touch || event.buttons > 0) return true;
      // Entering 3D or changing tools can move another control under a stationary pointer.
      // Ignore those layout-generated enter/leave events until the user moves again.
      // Chromium truncates the compatibility mouse event on HiDPI screens.
      if (press && Math.floor(event.clientX) === press.x && Math.floor(event.clientY) === press.y) return true;
      press = null;
      return false;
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
      const target = targetAt(event.target);
      if (keyboard && target) show(target, true);
    };
    const focusOut = (event: FocusEvent) => {
      if (keyboard && !targetAt(event.relatedTarget)) reset();
    };
    const pointerDown = (event: PointerEvent) => {
      keyboard = false;
      touch = event.pointerType === "touch";
      press = { x: Math.floor(event.clientX), y: Math.floor(event.clientY) };
      reset();
    };
    const keyDown = (event: KeyboardEvent) => {
      keyboard = true;
      if (["Escape", "Enter", " "].includes(event.key)) reset();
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
      restoreNative(scope);
    };
  }, [id, enabled, scopeRef]);
  return help ? createPortal(<div ref={surface} data-help-surface={id} className="context-tooltip">
    <div role="tooltip" id={id}>{help.caption ? <>
      <strong>{help.text}</strong><span className="context-tooltip-caption">{help.caption}</span>
    </> : help.text}</div>
  </div>, help.owner.closest("dialog[open]") ?? document.fullscreenElement ?? document.body) : null;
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

function recoverySummary(first: string) {
  if (first.includes("OME-Zarr store changed") && first.includes(".DS_Store"))
    return "The OME-Zarr folder changed, including macOS metadata. Verify the folder before reopening it.";
  if (window.loci?.platform === "darwin" && first.includes("cannot decode JPEG-XR with this reader"))
    return "This Mac reader needs x86-64 Java for JPEG-XR. Choose the vendor image again with a compatible JDK, or convert it to OME-TIFF with a trusted reader.";
  if (/source does not match the expected full SHA-256 fingerprint/i.test(first))
    return "The image does not match the saved fingerprint. Choose an exact copy of the original.";
  if (/source.*chang|fingerprint|checksum/i.test(first))
    return "This source has changed. Reopen an intact copy to continue.";
  if (/existing plain directory|symlink|unavailable.*study/i.test(first))
    return "This study is unavailable. Locate it again or open another image.";
  return first.length > 180 ? "This action could not be completed. Open details for the reason." : first;
}

export function ResearchError({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const details = sanitizeRendererError(error);
  const summary = recoverySummary(details.split("\n")[0]);
  return (
    <div role="alert" className="research-alert recoverable-error">
      <div>
        <span>{summary}</span>
        {details !== summary && <details>
          <summary>Details</summary>
          <pre>{details}</pre>
        </details>}
      </div>
      <button aria-label="Dismiss" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
