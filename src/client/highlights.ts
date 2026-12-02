// Client-side highlights: selection -> anchor creation, and fetch -> paint.

import { type Anchor, buildAnchor } from "../anchor";
import {
  getAnnotationRoot,
  getCanonicalSelection,
  paintHighlights,
  scrollToHighlight,
} from "./highlight-renderer";
import { renderHighlightsSummary } from "./highlights-summary";

type Highlight = {
  id: string;
  exact: string;
  prefix: string;
  suffix: string;
  notes: string | null;
  createdAt: number;
};

type Placement = "above" | "below";

const VIEW_PREFIX = "/view/";
const FRAGMENT_PREFIX = "#highlight-";
const MARK_SELECTOR = "mark.llmd-highlight";
// Clicks on these open/toggle the details popup, so they are not "outside" it.
const DETAILS_TRIGGER_SELECTOR = `${MARK_SELECTOR}, .highlight-summary-item`;
const POPUP_MARGIN_PX = 8;

let highlights: Highlight[] = [];
let staleIds = new Set<string>();

// "Add highlight" popup and the anchor for the selection it was opened for.
let createPopup: HTMLElement | null = null;
let pendingAnchor: Anchor | null = null;

// Details popup (edit note + delete) for an existing highlight.
let detailsPopup: { el: HTMLElement; highlightId: string } | null = null;
// Tracks whether the current pointer gesture started inside a popup so dragging
// a selection out of a note textarea does not dismiss the popup.
let pointerStartedInsidePopup = false;

// The relative resource path for the current view (decoded, so files with
// spaces or non-ASCII names match what the server has on disk).
const currentResourcePath = (): string => {
  const encoded = window.location.pathname.slice(VIEW_PREFIX.length);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
};

// Read the `error` message from a failed API response, if it has one.
const readErrorMessage = async (response: Response, fallback: string): Promise<string> => {
  try {
    const data = (await response.json()) as { error?: unknown };
    return typeof data.error === "string" ? data.error : fallback;
  } catch {
    return fallback;
  }
};

// Place a popup next to `anchor` (viewport coordinates), flipping to the other
// side when the preferred one has no room, and keeping it inside the viewport.
const positionPopup = (el: HTMLElement, anchor: DOMRect, preferred: Placement): void => {
  // Measure at the origin so the width is not squeezed by the viewport edge.
  el.style.left = "0px";
  el.style.top = "0px";
  el.style.display = "block";
  const width = el.offsetWidth;
  const height = el.offsetHeight;

  const maxLeft = document.documentElement.clientWidth - width - POPUP_MARGIN_PX;
  const left = Math.max(POPUP_MARGIN_PX, Math.min(anchor.left, maxLeft));

  const below = anchor.bottom + POPUP_MARGIN_PX;
  const above = anchor.top - height - POPUP_MARGIN_PX;
  const fitsBelow = below + height <= window.innerHeight - POPUP_MARGIN_PX;
  const fitsAbove = above >= POPUP_MARGIN_PX;
  const useAbove = preferred === "above" ? fitsAbove || !fitsBelow : fitsAbove && !fitsBelow;
  const rawTop = useAbove ? above : below;
  const maxTop = Math.max(POPUP_MARGIN_PX, window.innerHeight - height - POPUP_MARGIN_PX);
  const clampedTop = Math.max(POPUP_MARGIN_PX, Math.min(rawTop, maxTop));

  el.style.left = `${left + window.scrollX}px`;
  el.style.top = `${clampedTop + window.scrollY}px`;
};

// Build a popup shell: a titled header with a close button.
const buildPopupShell = (title: string, onClose: () => void): HTMLElement => {
  const el = document.createElement("div");
  el.className = "highlight-popup";

  const header = document.createElement("div");
  header.className = "highlight-popup-header";

  const heading = document.createElement("span");
  heading.className = "highlight-popup-title";
  heading.textContent = title;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "highlight-close-btn";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", onClose);

  header.append(heading, closeBtn);
  el.appendChild(header);
  return el;
};

// --- Details popup (existing highlight) ------------------------------------

const closeDetailsPopup = (): void => {
  detailsPopup?.el.remove();
  detailsPopup = null;
};

// Delete a highlight via the API, then repaint.
const deleteHighlight = async (highlight: Highlight, errorEl: HTMLElement): Promise<void> => {
  try {
    const response = await fetch(`/api/highlights/${encodeURIComponent(highlight.id)}`, {
      method: "DELETE",
    });
    // 404 means it is already gone (e.g. deleted from another tab).
    if (!(response.ok || response.status === 404)) {
      errorEl.textContent = await readErrorMessage(response, "Failed to delete highlight");
      return;
    }
    closeDetailsPopup();
    await refreshHighlights();
  } catch (err) {
    console.error("[highlights] Failed to delete highlight:", err);
    errorEl.textContent = "Could not reach the llmd server";
  }
};

// Save an edited note via the API, then repaint. A blank note clears it.
const saveNote = async (
  highlight: Highlight,
  note: string,
  errorEl: HTMLElement
): Promise<void> => {
  try {
    const response = await fetch(`/api/highlights/${encodeURIComponent(highlight.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: note || null }),
    });
    if (!response.ok) {
      errorEl.textContent = await readErrorMessage(response, "Failed to save note");
      return;
    }
    closeDetailsPopup();
    await refreshHighlights();
  } catch (err) {
    console.error("[highlights] Failed to save note:", err);
    errorEl.textContent = "Could not reach the llmd server";
  }
};

// Build the note editor: a textarea holding the current note, and a save
// button that is enabled only while the note differs from what is stored.
const buildNoteEditor = (
  highlight: Highlight,
  errorEl: HTMLElement
): { input: HTMLTextAreaElement; saveButton: HTMLButtonElement } => {
  const savedNote = highlight.notes ?? "";

  const input = document.createElement("textarea");
  input.className = "highlight-notes-input";
  input.placeholder = "Add a note (optional)";
  input.rows = 2;
  input.value = savedNote;

  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "highlight-save-btn";
  saveButton.textContent = "Save note";
  saveButton.disabled = true;

  input.addEventListener("input", () => {
    saveButton.disabled = input.value.trim() === savedNote;
  });
  saveButton.addEventListener("click", () => {
    saveButton.disabled = true;
    saveNote(highlight, input.value.trim(), errorEl).finally(() => {
      saveButton.disabled = input.value.trim() === savedNote;
    });
  });

  return { input, saveButton };
};

// Build a delete button that asks for a second click before deleting (a
// highlight's note cannot be recovered).
const buildDeleteButton = (highlight: Highlight, errorEl: HTMLElement): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "highlight-delete-btn";
  button.textContent = "Delete highlight";

  let isArmed = false;
  button.addEventListener("click", () => {
    if (isArmed) {
      button.disabled = true;
      deleteHighlight(highlight, errorEl).finally(() => {
        button.disabled = false;
      });
      return;
    }
    isArmed = true;
    button.classList.add("is-armed");
    button.textContent = "Click again to delete";
  });

  return button;
};

// Show the edit-note + delete popup for an existing highlight, next to `anchor`.
// Activating the same highlight again closes it.
const toggleDetailsPopup = (highlight: Highlight, anchor: DOMRect): void => {
  const wasOpenForSame = detailsPopup?.highlightId === highlight.id;
  hideCreatePopup();
  closeDetailsPopup();
  if (wasOpenForSame) {
    return;
  }

  const el = buildPopupShell("Highlight", closeDetailsPopup);
  el.classList.add("highlight-details-popup");

  if (staleIds.has(highlight.id)) {
    const stale = document.createElement("div");
    stale.className = "highlight-popup-hint";
    stale.textContent = "Stale: the highlighted text is no longer in this document.";
    el.appendChild(stale);
  }

  const error = document.createElement("div");
  error.className = "highlight-popup-error";
  error.setAttribute("role", "alert");

  const { input, saveButton } = buildNoteEditor(highlight, error);
  const actions = document.createElement("div");
  actions.className = "highlight-popup-actions";
  actions.append(saveButton, buildDeleteButton(highlight, error));

  el.append(input, error, actions);
  document.body.appendChild(el);
  detailsPopup = { el, highlightId: highlight.id };
  positionPopup(el, anchor, "below");
};

// Click on a painted highlight -> details popup (delegated, so it survives
// repaints).
const handleMarkClick = (e: MouseEvent): void => {
  const mark = (e.target as Element | null)?.closest<HTMLElement>(MARK_SELECTOR);
  const selection = window.getSelection();
  // A drag that ends on a highlight is a text selection, not a click.
  if (!mark || (selection && !selection.isCollapsed)) {
    return;
  }

  const highlight = highlights.find((h) => h.id === mark.dataset.highlightId);
  if (highlight) {
    toggleDetailsPopup(highlight, mark.getBoundingClientRect());
  }
};

// Summary item activated: jump to the highlight, or (for a stale highlight,
// which has nothing to jump to) open its details so it can be edited/deleted.
const handleSummarySelect = (highlightId: string, item: HTMLElement): void => {
  if (scrollToHighlight(highlightId)) {
    return;
  }
  const highlight = highlights.find((h) => h.id === highlightId);
  if (highlight) {
    toggleDetailsPopup(highlight, item.getBoundingClientRect());
  }
};

// --- Fetch + paint -----------------------------------------------------------

// Fetch highlights for the current page, paint them, and render the summary.
// Returns false when highlights are unavailable (e.g. the tracking service is
// disabled), in which case no highlight UI should be offered.
const refreshHighlights = async (): Promise<boolean> => {
  const root = getAnnotationRoot();
  if (!root) {
    return false;
  }

  const response = await fetch(
    `/api/highlights/resource?path=${encodeURIComponent(currentResourcePath())}`
  );
  if (!response.ok) {
    return false;
  }

  const data = (await response.json()) as { highlights?: Highlight[] };
  highlights = data.highlights ?? [];

  closeDetailsPopup();
  staleIds = paintHighlights(root, highlights).staleIds;
  renderHighlightsSummary(
    highlights.map((h) => ({
      id: h.id,
      exact: h.exact,
      notes: h.notes,
      createdAt: h.createdAt,
      isStale: staleIds.has(h.id),
    })),
    handleSummarySelect
  );
  return true;
};

// Deep-link support: #highlight-<id> (used by the highlights page).
const scrollToFragmentHighlight = (behavior: ScrollBehavior): void => {
  const hash = window.location.hash;
  if (!hash.startsWith(FRAGMENT_PREFIX)) {
    return;
  }
  let id: string;
  try {
    id = decodeURIComponent(hash.slice(FRAGMENT_PREFIX.length));
  } catch {
    return;
  }
  if (id) {
    scrollToHighlight(id, behavior);
  }
};

// --- Create popup (new highlight) ------------------------------------------

const setCreateError = (message: string): void => {
  const error = createPopup?.querySelector(".highlight-popup-error");
  if (error) {
    error.textContent = message;
  }
};

const hideCreatePopup = (): void => {
  if (createPopup) {
    createPopup.style.display = "none";
    const input = createPopup.querySelector<HTMLTextAreaElement>(".highlight-notes-input");
    if (input) {
      input.value = "";
    }
    setCreateError("");
  }
  pendingAnchor = null;
};

// Create a highlight from the pending selection via the API, then repaint.
const submitHighlight = async (): Promise<void> => {
  const button = createPopup?.querySelector<HTMLButtonElement>(".highlight-create-btn");
  if (!(pendingAnchor && button) || button.disabled) {
    return;
  }

  const input = createPopup?.querySelector<HTMLTextAreaElement>(".highlight-notes-input");
  const notes = input?.value.trim() || undefined;

  button.disabled = true;
  setCreateError("");
  try {
    const response = await fetch("/api/highlights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resourcePath: currentResourcePath(), ...pendingAnchor, notes }),
    });
    if (!response.ok) {
      setCreateError(await readErrorMessage(response, "Failed to create highlight"));
      return;
    }

    window.getSelection()?.removeAllRanges();
    hideCreatePopup();
    await refreshHighlights();
  } catch (err) {
    console.error("[highlights] Failed to create highlight:", err);
    setCreateError("Could not reach the llmd server");
  } finally {
    button.disabled = false;
  }
};

// Build the "Add highlight" popup.
const buildCreatePopup = (): HTMLElement => {
  const el = buildPopupShell("Add Highlight", hideCreatePopup);

  const input = document.createElement("textarea");
  input.className = "highlight-notes-input";
  input.placeholder = "Add a note (optional)";
  input.rows = 2;

  const error = document.createElement("div");
  error.className = "highlight-popup-error";
  error.setAttribute("role", "alert");

  const button = document.createElement("button");
  button.type = "button";
  button.className = "highlight-create-btn";
  button.textContent = "Create Highlight";
  button.addEventListener("click", submitHighlight);

  el.append(input, error, button);
  return el;
};

// Where to attach the create popup: just past the end of the selection the
// user stopped at (below a forward selection, above a backward one), so the
// popup does not cover the selected text.
const selectionAnchor = (
  selection: Selection,
  range: Range
): { rect: DOMRect; placement: Placement } => {
  const isBackward =
    selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
  const rects = range.getClientRects();
  const rect = (isBackward ? rects[0] : rects.item(rects.length - 1)) ?? null;
  return {
    rect: rect ?? range.getBoundingClientRect(),
    placement: isBackward ? "above" : "below",
  };
};

// Offer to highlight the current text selection (or withdraw the offer when
// there is no usable selection inside the document).
const syncCreatePopupToSelection = (): void => {
  const root = getAnnotationRoot();
  const selection = window.getSelection();
  if (!(root && selection) || selection.isCollapsed || selection.rangeCount === 0) {
    hideCreatePopup();
    return;
  }

  const range = selection.getRangeAt(0);
  const canonical = getCanonicalSelection(root, range);
  if (!canonical) {
    hideCreatePopup();
    return;
  }

  closeDetailsPopup();
  pendingAnchor = buildAnchor(canonical.text, canonical.start, canonical.end);
  if (!createPopup) {
    createPopup = buildCreatePopup();
    document.body.appendChild(createPopup);
  }
  const { rect, placement } = selectionAnchor(selection, range);
  positionPopup(createPopup, rect, placement);
};

const isInsidePopup = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(".highlight-popup") !== null;

const handleDocumentMouseDown = (e: MouseEvent): void => {
  pointerStartedInsidePopup = isInsidePopup(e.target);
};

// The selection is only final after the browser has processed the event (a
// click inside an existing selection collapses it after mouseup).
const handleSelectionGesture = (e: Event): void => {
  const fromMouse = e.type === "mouseup";
  if (fromMouse && pointerStartedInsidePopup) {
    // Clear after the synchronous click event that follows mouseup.
    setTimeout(() => {
      pointerStartedInsidePopup = false;
    }, 0);
    return;
  }
  if (isInsidePopup(e.target)) {
    return;
  }
  setTimeout(syncCreatePopupToSelection, 0);
};

const handleKeyUp = (e: KeyboardEvent): void => {
  // Shift+arrows / Shift+click extend a selection from the keyboard.
  if (e.shiftKey || e.key === "Shift") {
    handleSelectionGesture(e);
  }
};

const handleKeyDown = (e: KeyboardEvent): void => {
  if (e.key === "Escape") {
    hideCreatePopup();
    closeDetailsPopup();
  }
};

const handleDocumentClick = (e: MouseEvent): void => {
  const startedInside = pointerStartedInsidePopup;
  pointerStartedInsidePopup = false;
  if (startedInside) {
    return;
  }
  const target = e.target instanceof Element ? e.target : null;
  const keepsDetailsOpen = isInsidePopup(target) || target?.closest(DETAILS_TRIGGER_SELECTOR);
  if (!keepsDetailsOpen) {
    closeDetailsPopup();
  }
};

// Fetch + paint, then wire up the interactive UI.
const start = async (root: HTMLElement): Promise<void> => {
  const isAvailable = await refreshHighlights();
  if (!isAvailable) {
    return;
  }

  root.addEventListener("click", handleMarkClick);
  document.addEventListener("mousedown", handleDocumentMouseDown, true);
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("mouseup", handleSelectionGesture);
  document.addEventListener("keyup", handleKeyUp);
  document.addEventListener("keydown", handleKeyDown);
  window.addEventListener("hashchange", () => scrollToFragmentHighlight("smooth"));

  // Highlights are painted now, so a #highlight-<id> link has a target. Jump
  // instantly: smooth scrolling does not run while a tab is in the background
  // (e.g. a link opened in a new tab).
  scrollToFragmentHighlight("auto");
};

// Initialize highlights on a markdown page.
export const initHighlights = (): void => {
  const root = getAnnotationRoot();
  if (!root) {
    return;
  }

  start(root).catch((err) => {
    console.error("[highlights] Failed to initialize highlights:", err);
  });
};
