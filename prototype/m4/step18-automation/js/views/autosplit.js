/*
 * Resizable panels: three columns (Input | middle | Output) with a drag handle between them, like n8n's node view.
 * Used by the node details popup (the same widths for every node, kept in localStorage) and by the full-screen code editor (its own widths).
 * The box must hold: pane, handle, pane, handle, pane (handles are `<div class="rs" data-rs="0|1">`). Widths are stored as shares of the width,
 * so they survive a different window size. A hidden pane (class `no-in` / `no-out` on the box) gives its width back to the others.
 */
const AutoSplit = (() => {
  const HANDLE = '<div class="rs" data-rs="0" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize the left and middle panels"></div>';
  const HANDLE2 = '<div class="rs" data-rs="1" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize the middle and right panels"></div>';
  const HS = 8; // handle width in px
  const load = (key, dflt) => { try { const v = JSON.parse(localStorage.getItem(key)); if (Array.isArray(v) && v.length === 3 && v.every((x) => x > 0)) return v; } catch (e) { /* none saved */ } return dflt; };
  const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full: the widths just are not remembered */ } };

  /** @param box the grid element, opts { key, dflt: [a, b, c] shares, min: [px, px, px] } */
  function attach(box, { key, dflt = [1, 1.25, 1], min = [180, 300, 180] }) {
    let share = load(key, dflt);
    const hidden = () => [box.classList.contains('no-in'), false, box.classList.contains('no-out')];
    /** The three widths in px for the current box width, with hidden panes at 0 and every shown pane at least its minimum. */
    const widths = () => {
      const h = hidden(), room = box.clientWidth - HS * 2; const on = [0, 1, 2].filter((i) => !h[i]); const total = on.reduce((s, i) => s + share[i], 0);
      return [0, 1, 2].map((i) => (h[i] ? 0 : Math.max(min[i], (room * share[i]) / total)));
    };
    const apply = () => { const w = widths(); box.style.setProperty('--cols', `${w[0]}px ${h0() ? 0 : HS}px ${w[1]}px ${h2() ? 0 : HS}px ${w[2]}px`); };
    const h0 = () => hidden()[0], h2 = () => hidden()[2];
    const setFromPx = (w) => { const sum = w.reduce((s, x) => s + x, 0) || 1; share = w.map((x, i) => (hidden()[i] ? share[i] : Math.max(0.05, x / sum * 3))); save(key, share); apply(); };
    const drag = (idx, clientX) => {
      const w = widths(), r = box.getBoundingClientRect(), room = box.clientWidth - HS * 2;
      if (idx === 0) { const left = Math.min(Math.max(clientX - r.left - HS / 2, min[0]), room - w[2] - min[1]); w[0] = left; w[1] = room - left - w[2]; }
      else { const right = Math.min(Math.max(r.right - clientX - HS / 2, min[2]), room - w[0] - min[1]); w[2] = right; w[1] = room - right - w[0]; }
      setFromPx(w);
    };
    box.querySelectorAll('.rs').forEach((h) => {
      const idx = +h.dataset.rs;
      h.addEventListener('pointerdown', (e) => { e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('on'); box.classList.add('resizing'); });
      h.addEventListener('pointermove', (e) => { if (h.hasPointerCapture(e.pointerId)) drag(idx, e.clientX); });
      const stop = (e) => { if (h.hasPointerCapture(e.pointerId)) h.releasePointerCapture(e.pointerId); h.classList.remove('on'); box.classList.remove('resizing'); };
      h.addEventListener('pointerup', stop); h.addEventListener('pointercancel', stop);
      h.addEventListener('dblclick', () => { share = [...dflt]; save(key, share); apply(); }); // double-click a handle: back to the default widths
      h.addEventListener('keydown', (e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); const r = h.getBoundingClientRect(); drag(idx, r.left + HS / 2 + (e.key === 'ArrowLeft' ? -24 : 24)); });
    });
    const ro = new ResizeObserver(apply); ro.observe(box); apply();
    return { apply, destroy: () => ro.disconnect() };
  }
  return { attach, HANDLE, HANDLE2 };
})();
