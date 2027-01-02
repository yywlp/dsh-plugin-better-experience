/**
 * Client half of the better-experience bundle.
 *
 * A small tray pinned to the top of the sidebar's workspace list. It lists the
 * main conversations that need the user or are still running: those waiting
 * for an answer (a pending approval or question) at the top, then those with
 * a running turn, then those whose latest turn finished (or failed) and are
 * still unread — the same "completion unread" state the sidebar rows show.
 * Clicking an entry opens that conversation in the main view and scrolls the
 * sidebar to its row; a completion the user is already looking at never shows
 * up here.
 */
window.__ModuleLoader__.load({
  id: '@local/better-experience',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useEffect, useMemo, useState } = React;

    /** Set by apply(); the component only reads it while mounted. */
    let api = null;

    // The BTW chunk publishes active temp chats here. FinishedTray folds each
    // one into its source conversation, so a side chat doesn't create a row.
    const sideChats = (() => {
      try {
        const existing = globalThis.__dshBetterExperienceSideChats;
        if (existing && typeof existing.getSnapshot === 'function' && typeof existing.subscribe === 'function'
          && typeof existing.update === 'function') return existing;
      } catch { /* frozen global */ }
      let snapshot = new Map();
      const listeners = new Set();
      const bridge = {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        update(entries) {
          const next = new Map(entries);
          const same = next.size === snapshot.size
            && [...next].every(([child, parent]) => snapshot.get(child) === parent);
          if (same) return;
          snapshot = next;
          for (const listener of [...listeners]) {
            try { listener(); } catch { /* one mounted tray never blocks another */ }
          }
        },
      };
      try { globalThis.__dshBetterExperienceSideChats = bridge; } catch { /* optional sharing */ }
      return bridge;
    })();

    /** Subscribe to a HostObservable-shaped service (getSnapshot / subscribe). */
    function useSnapshot(observable) {
      const [snapshot, setSnapshot] = useState(() => observable.getSnapshot());
      useEffect(() => {
        const sync = () => setSnapshot(() => observable.getSnapshot());
        sync();
        return observable.subscribe(sync);
      }, [observable]);
      return snapshot;
    }

    const TRAY_HOST_ATTR = 'data-better-experience-tray-host';
    let trayHost = null;

    // Live feature switches from this plugin's settings form. Defaults are
    // all-on so the pre-settings behaviour is kept until the form loads.
    let featureState = { enableTray: true, enableProjectTint: true, enableCtrlExplorer: true, enableSessionPrompt: true, enableEffortSlider: true };
    // Attribute-toggle CSS keeps the tint live without observing React's DOM.
    const PROJECT_TINT_ATTR = 'data-better-experience-project-tint';
    const PROJECT_TINT_STYLE_ID = 'dsh-better-experience-project-tint-styles';
    const PROJECT_TINT_CSS = `
      html[${PROJECT_TINT_ATTR}] [data-sidebar-list-area] [data-row-key^="workspace:"] {
        --be-project-tint: var(--dsw-alias-label-tertiary, #8c9199);
        background-color: color-mix(in srgb, var(--be-project-tint) 14%, transparent);
        box-shadow: inset 3px 0 0 var(--be-project-tint), inset 0 0 0 1px color-mix(in srgb, var(--be-project-tint) 28%, transparent);
        font-weight: 600;
      }
      html[${PROJECT_TINT_ATTR}] [data-sidebar-list-area] [data-row-key^="workspace:"] > span:first-child,
      html[${PROJECT_TINT_ATTR}] [data-sidebar-list-area] [data-row-key^="workspace:"] > span:nth-child(2) {
        color: var(--be-project-tint);
      }
      @media (hover: hover) {
        html[${PROJECT_TINT_ATTR}] [data-sidebar-list-area] [data-row-key^="workspace:"]:hover {
          background-color: color-mix(in srgb, var(--be-project-tint) 24%, transparent);
        }
      }
    `;
    const EFFORT_SLIDER_STYLE_ID = 'dsh-better-experience-effort-slider-styles';
    const EFFORT_INSET_PX = 12;
    const EFFORT_DRAG_THRESHOLD_PX = 3;
    const OFF_HIDDEN_PROVIDERS = new Set(['deepseek-account', 'deepseek-official']);
    const EFFORT_NEUTRAL_COLOR = '#8c9199';
    const EFFORT_COSMIC_STOPS = [
      {
        at: 0, id: 'off',
        gradient: ['#525866', '#6b7280', '#8c9199'],
        color: '#8c9199', text: '#8c9199', glow: '#8c9199',
        starIntensity: 0, glowAlpha: 0,
      },
      {
        at: 0.25, id: 'low',
        gradient: ['#2563eb', '#3b82f6', '#60a5fa'],
        color: '#3b82f6', text: '#60a5fa', glow: '#60a5fa',
        starIntensity: 0.25, glowAlpha: 0.12,
      },
      {
        at: 0.5, id: 'medium',
        gradient: ['#3b6cf6', '#5b73ff', '#7a82ff'],
        color: '#5b73ff', text: '#6e9bff', glow: '#6e9bff',
        starIntensity: 0.45, glowAlpha: 0.4,
      },
      {
        at: 0.75, id: 'high',
        gradient: ['#3f4fc8', '#7c3aed', '#b76cff'],
        color: '#7c3aed', text: '#8c8cff', glow: '#8c8cff',
        starIntensity: 0.75, glowAlpha: 0.72,
      },
      {
        at: 1, id: 'max',
        gradient: ['#4c1d95', '#8b2cf5', '#d084ff'],
        color: '#8b2cf5', text: '#a78bfa', glow: '#a78bfa',
        starIntensity: 1, glowAlpha: 1,
      },
    ];
    const EFFORT_KNOWN_COLORS = {
      off: '#8c9199',
      none: '#8c9199',
      minimal: '#3b82f6',
      low: '#3b82f6',
      medium: '#5b73ff',
      high: '#7c3aed',
      xhigh: '#8b2cf5',
      max: '#8b2cf5',
      extra: '#8b2cf5',
    };
    const EFFORT_COSMIC_STAGE_INDEX = {
      off: 0, none: 0,
      minimal: 1, low: 1,
      medium: 2,
      high: 3,
      xhigh: 4, 'extra-high': 4, extrahigh: 4, extra: 4, max: 4,
    };
    const EFFORT_COLOR_ANCHORS = EFFORT_COSMIC_STOPS.map((stop) => stop.color);
    const EFFORT_SHORT_LABELS = {
      off: 'Off',
      none: 'Off',
      minimal: 'Min',
      low: 'Low',
      medium: 'Med',
      high: 'High',
      xhigh: 'XHigh',
      max: 'Max',
    };
    const EFFORT_STAR_SEEDS = [
      [4, 34, 1.5, 0.12, 'a', 2.2, -0.6],
      [13, 68, 2.5, 0.34, 'b', 2.7, -1.4],
      [19, 24, 3.5, 0.49, 'c', 3.1, -2.0],
      [25, 78, 1.5, 0.18, 'a', 2.5, -1.1],
      [31, 42, 2.5, 0.53, 'b', 1.9, -0.3],
      [37, 62, 3.5, 0.61, 'c', 3.4, -2.5],
      [43, 20, 1.5, 0.23, 'a', 2.8, -1.8],
      [48, 82, 2.5, 0.57, 'b', 2.1, -0.8],
      [54, 36, 3.5, 0.65, 'c', 3.6, -2.9],
      [60, 72, 1.5, 0.41, 'a', 2.4, -1.5],
      [66, 26, 2.5, 0.68, 'b', 2.9, -2.2],
      [72, 58, 3.5, 0.74, 'c', 2.0, -0.5],
      [78, 18, 1.5, 0.71, 'a', 3.2, -2.6],
      [84, 46, 2.5, 0.78, 'b', 2.3, -1.0],
      [90, 76, 3.5, 0.84, 'c', 3.0, -2.1],
      [95, 32, 1.5, 0.81, 'a', 2.6, -1.3],
      [10, 50, 2.5, 0.87, 'b', 3.3, -2.7],
      [22, 14, 3.5, 0.89, 'c', 2.2, -0.4],
      [34, 86, 1.5, 0.92, 'a', 1.8, -0.2],
      [46, 54, 2.5, 0.93, 'b', 2.8, -1.9],
      [64, 44, 3.5, 0.94, 'c', 3.5, -3.0],
      [82, 66, 2.5, 0.95, 'a', 2.5, -1.6],
    ];
    const EFFORT_STARS = EFFORT_STAR_SEEDS.map(([x, y, size, threshold, anim, duration, delay]) => ({
      x, y, size, threshold, anim, duration, delay,
    }));
    const EFFORT_SLIDER_CSS = `
      [data-model-menu]:has([data-better-experience-effort-menu]) {
        width: min(284px, calc(100vw - 24px));
      }
      [data-model-menu]:has([data-better-experience-effort-menu]) > button[role="menuitem"][class*="_cell"]:not(:first-of-type):not(:has([data-provider-id])):not([data-model-menu-pane]):not(:has([data-model-menu-pane])) {
        display: none !important;
      }
      .dsh-be-effort-menu {
        position: relative;
        box-sizing: border-box; width: 100%; padding: 8px 10px 10px; margin: 2px 0 3px;
        border: 1px solid transparent;
        border-top-color: var(--dsw-alias-border-l1, rgba(127, 127, 127, .18));
        border-bottom-color: var(--dsw-alias-border-l1, rgba(127, 127, 127, .18));
        border-radius: 12px;
        background-color: transparent;
        box-shadow: inset 0 0 0 transparent, 0 0 0 transparent;
        color: var(--dsw-alias-label-primary, #16181d);
        font-family: var(--dsw-font-family, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif);
        user-select: none; -webkit-user-select: none;
        transition: border-color 220ms ease, background-color 220ms ease, box-shadow 220ms ease;
      }
      .dsh-be-effort-menu.is-cosmic {
        border-color: color-mix(in srgb, var(--dsh-be-effort-glow) 36%, transparent);
        background-color: color-mix(in srgb, var(--dsh-be-effort-glow) 5%, transparent);
        box-shadow:
          inset 0 0 20px color-mix(in srgb, var(--dsh-be-effort-glow) 13%, transparent),
          0 0 16px color-mix(in srgb, var(--dsh-be-effort-glow) 24%, transparent);
      }
      .dsh-be-effort-head {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        margin-bottom: 6px;
      }
      .dsh-be-effort-title {
        font-size: 13px; line-height: 18px; font-weight: 400;
        color: inherit;
      }
      .dsh-be-effort-value {
        font-size: 14px; line-height: 18px; font-weight: 700; letter-spacing: .01em;
        color: var(--dsh-be-effort-text, var(--dsh-be-effort-color));
        text-shadow: 0 0 12px color-mix(in srgb, var(--dsh-be-effort-text, var(--dsh-be-effort-color)) calc(var(--dsh-be-effort-glow-alpha, 0) * 32%), transparent);
        transition: color 180ms cubic-bezier(.22, 1, .36, 1), text-shadow 180ms ease;
      }
      .dsh-be-effort-range {
        position: relative; display: flex; align-items: center;
        width: 100%; height: 32px; border-radius: 999px; outline: none;
        cursor: pointer; touch-action: none;
      }
      .dsh-be-effort-range:focus-visible {
        outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
        outline-offset: 1px;
      }
      .dsh-be-effort-track {
        position: absolute; left: 0; right: 0; top: 50%; height: 24px; margin-top: -12px;
        box-sizing: border-box; border-radius: 999px; overflow: hidden;
        background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8c9199) 26%, transparent);
        box-shadow:
          inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 10%, transparent),
          0 0 9px color-mix(in srgb, var(--dsh-be-effort-glow) calc(var(--dsh-be-effort-glow-alpha, 0) * 68%), transparent),
          0 0 18px color-mix(in srgb, var(--dsh-be-effort-glow) calc(var(--dsh-be-effort-glow-alpha, 0) * 36%), transparent);
        transition: box-shadow 220ms ease;
      }
      .dsh-be-effort-fillLayer {
        position: absolute; inset: 0; border-radius: 999px; overflow: hidden; pointer-events: none;
        clip-path: inset(0 100% 0 0 round 999px);
        transition: clip-path 180ms cubic-bezier(.22, 1, .36, 1);
        will-change: clip-path;
      }
      .dsh-be-effort-fill {
        position: absolute; inset: 0; border-radius: inherit;
        background: linear-gradient(90deg, var(--dsh-be-effort-g0, #525866), var(--dsh-be-effort-g1, #6b7280), var(--dsh-be-effort-g2, #8c9199));
      }
      .dsh-be-effort-stars {
        position: absolute; inset: 0; overflow: hidden; pointer-events: none;
      }
      .dsh-be-effort-star {
        position: absolute; display: block; border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 0 4px 1px rgba(255, 255, 255, .85), 0 0 10px 2px var(--dsh-be-effort-glow);
        opacity: var(--dsh-be-star-opacity, 0);
        transform: translate(-50%, -50%);
        transition: opacity 160ms ease, box-shadow 180ms ease;
        will-change: opacity, transform;
      }
      .dsh-be-effort-star[data-active="true"] {
        animation-name: var(--dsh-be-star-anim, dsh-be-effort-star-twinkle-a);
        animation-duration: var(--dsh-be-star-duration, 2.4s);
        animation-delay: var(--dsh-be-star-delay, 0s);
        animation-timing-function: linear;
        animation-iteration-count: infinite;
      }
      .dsh-be-effort-tick {
        position: absolute; top: 50%; width: 5px; height: 5px; margin: -2.5px 0 0 -2.5px;
        z-index: 1; border-radius: 50%;
        background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8c9199) 62%, transparent);
        transition: background-color 180ms cubic-bezier(.22, 1, .36, 1);
      }
      .dsh-be-effort-tick[data-passed="true"] { display: none; }
      .dsh-be-effort-thumb {
        position: absolute; top: 50%; z-index: 2; width: 28px; height: 28px; aspect-ratio: 1 / 1; margin: -14px 0 0 -14px;
        box-sizing: border-box; border: 0; border-radius: 50% !important; corner-shape: round; background: #ffffff;
        box-shadow: 0 2px 6px rgba(0, 0, 0, .32), 0 0 0 .5px rgba(0, 0, 0, .1);
        transition: left 180ms cubic-bezier(.22, 1, .36, 1), transform 120ms ease, box-shadow 120ms ease;
      }
      .dsh-be-effort-range:hover .dsh-be-effort-thumb { transform: scale(1.05); }
      .dsh-be-effort-menu[data-busy="true"] .dsh-be-effort-range,
      .dsh-be-effort-menu.is-disabled .dsh-be-effort-range { cursor: progress; }
      .dsh-be-effort-menu.is-disabled .dsh-be-effort-range { opacity: .5; cursor: default; }
      .dsh-be-effort-menu[data-locked="true"]:not([data-busy="true"]) .dsh-be-effort-range { opacity: .65; cursor: default; }
      .dsh-be-effort-menu[data-busy="true"] .dsh-be-effort-thumb { transform: scale(1.03); }
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-fillLayer,
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-star,
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-tick,
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-thumb,
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-value { transition: none; }
      .dsh-be-effort-menu[data-dragging="true"] .dsh-be-effort-range { cursor: grabbing; }
      .dsh-be-effort-spinner {
        position: absolute; inset: 5px; box-sizing: border-box; border-radius: 50%;
        border: 2px solid color-mix(in srgb, var(--dsh-be-effort-color) 28%, transparent);
        border-top-color: var(--dsh-be-effort-color);
        animation: dsh-be-effort-spin .7s linear infinite;
      }
      .dsh-be-effort-notice {
        display: block; margin-top: 5px; padding: 3px 6px; border-radius: 5px;
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 10%, transparent);
        color: var(--dsw-alias-state-error-primary, #dc2626);
        font-size: 11px; line-height: 15px; word-break: break-word;
      }
      @keyframes dsh-be-effort-spin { to { transform: rotate(360deg); } }
      @keyframes dsh-be-effort-star-twinkle-a {
        0% { opacity: 0; transform: translate(18px, -50%) scale(.72); }
        22% { opacity: calc(var(--dsh-be-star-opacity, 0) * .72); }
        50% { transform: translate(-27px, -50%) scale(1); }
        56% { opacity: var(--dsh-be-star-opacity, 0); }
        100% { opacity: 0; transform: translate(-72px, -50%) scale(.58); }
      }
      @keyframes dsh-be-effort-star-twinkle-b {
        0% { opacity: 0; transform: translate(12px, -50%) scale(.82); }
        18% { opacity: calc(var(--dsh-be-star-opacity, 0) * .58); }
        50% { transform: translate(-38px, -50%) scale(1.12); }
        48% { opacity: var(--dsh-be-star-opacity, 0); }
        100% { opacity: 0; transform: translate(-88px, -50%) scale(.64); }
      }
      @keyframes dsh-be-effort-star-twinkle-c {
        0% { opacity: 0; transform: translate(24px, -50%) scale(.68); }
        28% { opacity: calc(var(--dsh-be-star-opacity, 0) * .66); }
        50% { transform: translate(-20px, -50%) scale(1.08); }
        64% { opacity: var(--dsh-be-star-opacity, 0); }
        100% { opacity: 0; transform: translate(-64px, -50%) scale(.54); }
      }
    `;

    function interpolateHexColor(from, to, amount) {
      const parse = (hex) => [
        Number.parseInt(hex.slice(1, 3), 16),
        Number.parseInt(hex.slice(3, 5), 16),
        Number.parseInt(hex.slice(5, 7), 16),
      ];
      const left = parse(from);
      const right = parse(to);
      const t = Math.max(0, Math.min(1, amount));
      return '#' + left.map((value, index) => Math.round(value + (right[index] - value) * t).toString(16).padStart(2, '0')).join('');
    }

    function cloneEffortCosmic(state) {
      const gradient = [...state.gradient];
      return {
        gradient,
        g0: gradient[0],
        g1: gradient[1],
        g2: gradient[2],
        color: state.color,
        text: state.text,
        glow: state.glow,
        glowAlpha: state.glowAlpha,
        starIntensity: state.starIntensity,
      };
    }

    function mixEffortCosmic(from, to, amount) {
      const t = Math.max(0, Math.min(1, Number(amount) || 0));
      const gradient = [0, 1, 2].map((index) => interpolateHexColor(from.gradient[index], to.gradient[index], t));
      const lerp = (left, right) => left + (right - left) * t;
      return {
        gradient,
        g0: gradient[0],
        g1: gradient[1],
        g2: gradient[2],
        color: interpolateHexColor(from.color, to.color, t),
        text: interpolateHexColor(from.text, to.text, t),
        glow: interpolateHexColor(from.glow, to.glow, t),
        glowAlpha: Number(lerp(from.glowAlpha, to.glowAlpha).toFixed(4)),
        starIntensity: Number(lerp(from.starIntensity, to.starIntensity).toFixed(4)),
      };
    }

    function effortCosmicAtFraction(fraction) {
      const value = Math.max(0, Math.min(1, Number(fraction) || 0));
      const stops = EFFORT_COSMIC_STOPS;
      for (let index = 0; index < stops.length - 1; index += 1) {
        const left = stops[index];
        const right = stops[index + 1];
        if (value <= right.at) {
          const span = right.at - left.at;
          const t = span > 0 ? (value - left.at) / span : 0;
          if (t <= 0) return cloneEffortCosmic(left);
          if (t >= 1) return cloneEffortCosmic(right);
          return mixEffortCosmic(left, right, t);
        }
      }
      return cloneEffortCosmic(stops[stops.length - 1]);
    }

    /** Known semantic ids win; unknown ids map by relative list position. */
    function effortCosmic(effortId, index = 0, total = 1) {
      if (effortId === undefined || effortId === null || effortId === '') {
        return cloneEffortCosmic(EFFORT_COSMIC_STOPS[0]);
      }
      const key = String(effortId).trim().toLowerCase().replace(/[\s_]+/g, '-');
      if (Object.hasOwn(EFFORT_COSMIC_STAGE_INDEX, key)) {
        return cloneEffortCosmic(EFFORT_COSMIC_STOPS[EFFORT_COSMIC_STAGE_INDEX[key]]);
      }
      const denominator = Math.max(1, (Number(total) || 1) - 1);
      return effortCosmicAtFraction((Number(index) || 0) / denominator);
    }

    function effortCosmicOfChoice(choice) {
      if (choice?.cosmic) return choice.cosmic;
      if (typeof choice?.color === 'string' && /^#[0-9a-f]{6}$/i.test(choice.color)) {
        return {
          gradient: [choice.color, choice.color, choice.color],
          g0: choice.color, g1: choice.color, g2: choice.color,
          color: choice.color, text: choice.color, glow: choice.color,
          glowAlpha: 0, starIntensity: 0,
        };
      }
      return effortCosmic(choice?.effort, 0, 1);
    }

    function effortCosmicAtRatio(choices, ratio) {
      if (!Array.isArray(choices) || choices.length === 0) return effortCosmicAtFraction(0);
      if (choices.length === 1) return cloneEffortCosmic(effortCosmicOfChoice(choices[0]));
      const scaled = Math.max(0, Math.min(1, Number(ratio) || 0)) * (choices.length - 1);
      const index = Math.min(choices.length - 2, Math.floor(scaled));
      const left = effortCosmicOfChoice(choices[index]);
      const right = effortCosmicOfChoice(choices[index + 1]);
      return mixEffortCosmic(left, right, scaled - index);
    }

    function effortColorAtFraction(fraction) {
      return effortCosmicAtFraction(fraction).color;
    }

    /** Representative main color kept for the existing palette helpers. */
    function effortColor(effortId, index = 0, total = 1) {
      return effortCosmic(effortId, index, total).color;
    }

    function effortPosition(ratio) {
      const value = Math.max(0, Math.min(1, Number(ratio) || 0));
      return `calc(${EFFORT_INSET_PX}px + (100% - ${EFFORT_INSET_PX * 2}px) * ${value})`;
    }

    function effortFillWidth(ratio) {
      return effortPosition(ratio);
    }

    function effortColorAtRatio(choices, ratio) {
      if (!Array.isArray(choices) || choices.length === 0) return EFFORT_NEUTRAL_COLOR;
      return effortCosmicAtRatio(choices, ratio).color;
    }

    function effortStarState(star, intensity) {
      const value = Math.max(0, Math.min(1, Number(intensity) || 0));
      if (!star || value < star.threshold) return { active: false, opacity: 0 };
      const headroom = Math.max(0.001, 1 - star.threshold);
      const progress = Math.max(0, Math.min(1, (value - star.threshold) / headroom));
      const sizeWeight = star.size >= 3.5 ? 1 : star.size >= 2.5 ? 0.92 : 0.82;
      const opacity = Math.max(0.2, Math.min(1, (0.3 + progress * 0.7) * (0.58 + value * 0.42) * sizeWeight));
      return { active: true, opacity: Number(opacity.toFixed(3)) };
    }

    function shortEffortLabel(level) {
      const id = String(level?.id ?? '').trim().toLowerCase();
      if (Object.hasOwn(EFFORT_SHORT_LABELS, id)) return EFFORT_SHORT_LABELS[id];
      return typeof level?.name === 'string' && level.name.trim() ? level.name.trim() : String(level?.id ?? '');
    }

    /** Mirror ModelSelect's effort list, including its hidden-off and provider-default rules. */
    function buildEffortChoices(reasoning, providerId) {
      if (!reasoning || typeof reasoning !== 'object' || !Array.isArray(reasoning.efforts)) return [];
      const defaultEffort = typeof reasoning.defaultEffort === 'string' ? reasoning.defaultEffort : undefined;
      const hidesOff = OFF_HIDDEN_PROVIDERS.has(providerId);
      const choices = [];
      if (defaultEffort === undefined) {
        choices.push({ key: 'provider-default', effort: undefined, label: '默认', shortLabel: '默认' });
      }
      for (const level of reasoning.efforts) {
        if (!level || typeof level.id !== 'string' || !level.id) continue;
        if (hidesOff && level.id === 'off' && defaultEffort !== 'off') continue;
        choices.push({
          key: `effort:${level.id}`,
          effort: level.id,
          label: typeof level.name === 'string' && level.name.trim() ? level.name.trim() : level.id,
          shortLabel: shortEffortLabel(level),
        });
      }
      return choices.map((choice, index) => {
        const cosmic = effortCosmic(choice.effort, index, choices.length);
        return { ...choice, color: cosmic.color, cosmic };
      });
    }

    function findCurrentModel(groups, current) {
      if (!current || typeof current.provider !== 'string' || typeof current.model !== 'string') return undefined;
      for (const group of Array.isArray(groups) ? groups : []) {
        if (!group || group.id !== current.provider) continue;
        for (const model of Array.isArray(group.models) ? group.models : []) {
          if (model && model.id === current.model) return { provider: group, model };
        }
      }
      return undefined;
    }

    function effortSelection(current, effort) {
      return {
        provider: current.provider,
        model: current.model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      };
    }

    // DSH 0.4.0-rc.1 can accept a model selection while leaving the shared
    // directory projection on its previous effort. Keep the acknowledged
    // selection until the host projection catches up (or changes elsewhere).
    const effortConfirmations = new WeakMap();

    function effortSelectionKey(selection) {
      if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return '';
      return [selection.provider, selection.model, typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort : ''].join('\u0000');
    }

    function projectedEffortSelection(directory) {
      try {
        const value = directory?.projected?.getSnapshot?.();
        return value && typeof value === 'object' ? (value.next ?? null) : null;
      } catch { return null; }
    }

    function forgetEffortSelection(directory) {
      const confirmation = effortConfirmations.get(directory);
      if (!confirmation) return;
      effortConfirmations.delete(directory);
      try { confirmation.unsubscribe?.(); } catch { /* the store may already be disposed */ }
    }

    function resolveEffortSelection(directory, nativeCurrent) {
      const confirmation = effortConfirmations.get(directory);
      if (!confirmation) return nativeCurrent;
      const projectedKey = effortSelectionKey(projectedEffortSelection(directory));
      const nativeMatches = effortSelectionKey(nativeCurrent) === confirmation.acceptedKey;
      const projectionCaughtUp = !projectedKey || projectedKey === confirmation.acceptedKey;
      if ((projectedKey && projectedKey !== confirmation.baselineKey && projectedKey !== confirmation.acceptedKey)
        || (nativeMatches && projectionCaughtUp)) {
        forgetEffortSelection(directory);
        return nativeCurrent;
      }
      return confirmation.accepted;
    }

    // The host can emit a late modelSelection projection after acknowledge,
    // replacing the whole snapshot from its still-stale baseline. Reapply only
    // the value the server confirmed; never overwrite an in-flight selection.
    function settleEffortSelection(directory) {
      const confirmation = effortConfirmations.get(directory);
      if (!confirmation || confirmation.applying) return;
      const live = directory?.store?.getSnapshot?.();
      if (!live) return;
      const projectedKey = effortSelectionKey(projectedEffortSelection(directory));
      const settleSignature = [
        projectedKey,
        effortSelectionKey(live.current),
        live.retainedEffort ?? '',
        live.pending ? effortSelectionKey(live.pending) : '',
      ].join('\u0001');
      // A failed native projection can emit the same snapshot indefinitely.
      // Do not write the same correction back into the store on every emit.
      if (confirmation.lastSettleSignature === settleSignature) return;
      confirmation.lastSettleSignature = settleSignature;
      const nativeMatches = effortSelectionKey(live.current) === confirmation.acceptedKey
        && (confirmation.label ? live.retainedEffort === confirmation.label : !live.retainedEffort);
      const externalProjection = projectedKey && projectedKey !== confirmation.baselineKey && projectedKey !== confirmation.acceptedKey;
      const projectionCaughtUp = !projectedKey || projectedKey === confirmation.acceptedKey;
      if (externalProjection || confirmation.external) {
        forgetEffortSelection(directory);
        return;
      }
      if (live.pending != null) {
        if (effortSelectionKey(live.pending) !== confirmation.acceptedKey) confirmation.external = true;
        return;
      }
      if (nativeMatches) {
        if (projectionCaughtUp) forgetEffortSelection(directory);
        return;
      }
      const corrected = (draft) => {
        draft.current = confirmation.accepted;
        if (confirmation.label) draft.retainedEffort = confirmation.label;
        else delete draft.retainedEffort;
        return draft;
      };
      confirmation.applying = true;
      try {
        if (typeof directory.store.update === 'function') directory.store.update(corrected);
        else directory.store.set({ ...live, ...corrected({ current: live.current, retainedEffort: live.retainedEffort }) });
      } catch { /* keep the native snapshot if this store cannot be updated */ }
      finally {
        confirmation.applying = false;
        // The corrected snapshot differs from the stale one that triggered
        // this pass. Let a later stale projection be reconciled again.
        confirmation.lastSettleSignature = '';
      }
    }

    function acknowledgeEffortSelection(directory, selection, label) {
      const live = directory?.store?.getSnapshot?.();
      if (!live || !selection) return;
      const accepted = { provider: selection.provider, model: selection.model };
      if (typeof selection.reasoningEffort === 'string' && selection.reasoningEffort) accepted.reasoningEffort = selection.reasoningEffort;
      const acceptedKey = effortSelectionKey(accepted);
      const existing = effortConfirmations.get(directory);
      const projectedKey = effortSelectionKey(projectedEffortSelection(directory));
      const nativeMatchesLive = effortSelectionKey(live.current) === acceptedKey
        && (label ? live.retainedEffort === label : !live.retainedEffort);
      const projectionCaughtUp = !projectedKey || projectedKey === acceptedKey;
      if (nativeMatchesLive && projectionCaughtUp) {
        forgetEffortSelection(directory);
        return;
      }
      const confirmation = existing ?? {
        baselineKey: projectedKey || effortSelectionKey(live.current),
      };
      confirmation.accepted = accepted;
      confirmation.acceptedKey = acceptedKey;
      confirmation.label = typeof label === 'string' && label ? label : undefined;
      confirmation.external = false;
      confirmation.applying = false;
      effortConfirmations.set(directory, confirmation);
      if (!existing && typeof directory.store.subscribe === 'function') {
        try { confirmation.unsubscribe = directory.store.subscribe(() => settleEffortSelection(directory)); }
        catch { /* the projection guard still works without a subscription */ }
      }
      // Native success already cleared pending and status; preserve any error
      // state that arrived meanwhile, and only own the displayed selection.
      const corrected = (draft) => {
        draft.current = accepted;
        if (confirmation.label) draft.retainedEffort = confirmation.label;
        else delete draft.retainedEffort;
        return draft;
      };
      confirmation.applying = true;
      try {
        if (typeof directory.store.update === 'function') directory.store.update(corrected);
        else directory.store.set({ ...live, ...corrected({ current: live.current, retainedEffort: live.retainedEffort }) });
      } catch { /* keep native state if this store cannot be updated */ }
      finally { confirmation.applying = false; }
      let afterUpdate = directory.store.getSnapshot?.();
      if (effortSelectionKey(afterUpdate?.current) !== acceptedKey) {
        try {
          directory.store.set({ ...afterUpdate, current: accepted });
          afterUpdate = directory.store.getSnapshot?.();
        } catch { /* keep the previous snapshot and try again on the next projection */ }
      }
      if (effortSelectionKey(afterUpdate?.current) === acceptedKey
        && (confirmation.label ? afterUpdate.retainedEffort === confirmation.label : !afterUpdate.retainedEffort)
        && (!projectedEffortSelection(directory) || effortSelectionKey(projectedEffortSelection(directory)) === acceptedKey)) forgetEffortSelection(directory);
    }

    function formatEffortFailure(error) {
      if (error && typeof error === 'object') {
        if (error.code === 'session/writer-held') return '推理等级切换失败：当前会话正被占用，请稍后重试';
        const message = error.message || error.error?.message;
        if (typeof message === 'string' && message.trim()) return `推理等级切换失败：${message.trim()}`;
      }
      if (typeof error === 'string' && error.trim()) return `推理等级切换失败：${error.trim()}`;
      return '推理等级切换失败，请重试';
    }

    const featureListeners = new Set();
    function applyProjectTint() {
      const root = typeof document !== 'undefined' ? document.documentElement : null;
      if (!root) return;
      if (featureState.enableProjectTint) root.setAttribute(PROJECT_TINT_ATTR, '');
      else root.removeAttribute(PROJECT_TINT_ATTR);
    }
    function updateFeatureState(next) {
      if (next.enableTray === featureState.enableTray
        && next.enableProjectTint === featureState.enableProjectTint
        && next.enableCtrlExplorer === featureState.enableCtrlExplorer
        && next.enableSessionPrompt === featureState.enableSessionPrompt
        && next.enableEffortSlider === featureState.enableEffortSlider) return;
      featureState = next;
      for (const listener of [...featureListeners]) {
        try { listener(); } catch { /* a UI listener must not break settings */ }
      }
    }
    function useFeatureState() {
      const [state, setState] = useState(() => featureState);
      useEffect(() => {
        const sync = () => setState(featureState);
        featureListeners.add(sync);
        sync();
        return () => { featureListeners.delete(sync); };
      }, []);
      return state;
    }

    // Optional modelDirectories bridge: the official service is looked up
    // defensively so this bundle still loads when model selection is absent.
    let effortDirectories = null;
    let effortDirectoriesOwner = null;
    let effortSessionSelectable = () => true;
    const effortDirectoryListeners = new Set();
    function notifyEffortDirectories() {
      for (const listener of [...effortDirectoryListeners]) {
        try { listener(); } catch { /* a UI listener must not break the host */ }
      }
    }
    function bindEffortDirectories(service) {
      if (!service) return () => {};
      const owner = {};
      if (effortDirectories !== service) {
        effortDirectories = service;
        notifyEffortDirectories();
      }
      effortDirectoriesOwner = owner;
      return () => {
        if (effortDirectoriesOwner !== owner) return;
        effortDirectoriesOwner = null;
        effortDirectories = null;
        notifyEffortDirectories();
      };
    }
    function useEffortDirectories() {
      const [service, setService] = useState(() => effortDirectories);
      useEffect(() => {
        const sync = () => setService(effortDirectories);
        effortDirectoryListeners.add(sync);
        sync();
        return () => { effortDirectoryListeners.delete(sync); };
      }, []);
      return service;
    }

    /**
     * Put the tray host as the first child of the sidebar's own scroll area so
     * the tray sits in flow (sticky at the top) and pushes the workspace rows
     * down instead of floating over them. Returns null while the sidebar list
     * is collapsed or hidden.
     */
    function attachTrayHost() {
      const area = document.querySelector('[data-sidebar-list-area]');
      if (!area) return null;
      const rect = area.getBoundingClientRect();
      const visible = rect.width >= 140 && rect.height >= 80 && rect.right > 0 && rect.bottom > 0;
      if (!visible) return null;
      if (!trayHost) {
        trayHost = document.createElement('div');
        trayHost.setAttribute(TRAY_HOST_ATTR, '');
        trayHost.style.position = 'sticky';
        trayHost.style.top = '0px';
        trayHost.style.zIndex = '12';
        trayHost.style.display = 'block';
      }
      if (area.firstChild !== trayHost) area.insertBefore(trayHost, area.firstChild);
      return trayHost;
    }

    function detachTrayHost() {
      const stale = trayHost || document.querySelector(`[${TRAY_HOST_ATTR}]`);
      if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
    }

    /** The live tray host element (in the sidebar list) while the tray should show. */
    function useTrayHost(active) {
      const [host, setHost] = useState(null);
      useEffect(() => {
        if (!active) { setHost(null); return undefined; }
        const sync = () => {
          const el = attachTrayHost();
          setHost(prev => (prev === el ? prev : el));
        };
        sync();
        const timer = window.setInterval(sync, 400);
        window.addEventListener('resize', sync);
        return () => {
          window.clearInterval(timer);
          window.removeEventListener('resize', sync);
          detachTrayHost();
        };
      }, [active]);
      return host;
    }

    function rowElement(sessionId) {
      const key = `session:${sessionId}`;
      const escaped = window.CSS && typeof window.CSS.escape === 'function'
        ? window.CSS.escape(key)
        : key.replace(/["\\]/g, '\\$&');
      return document.querySelector(`[data-row-key="${escaped}"]`);
    }

   /**
     * Main conversations waiting for an answer, still running, or finished but
     * unread. Waiting come first, then running, then finished; newest first
     * within each group.
    */
    function attentionItems(statuses, sessions, sideParents = null) {
      const rows = sessions && sessions.byId ? sessions.byId : {};
      const merged = new Map();
      if (!statuses) return [];
      const parentOf = (id) => {
        if (!sideParents) return undefined;
        if (typeof sideParents.get === 'function') return sideParents.get(id);
        return Object.prototype.hasOwnProperty.call(sideParents, id) ? sideParents[id] : undefined;
      };
      for (const [id, status] of statuses) {
        if (!status) continue;
        const waiting = status.pendingInteraction !== undefined && status.pendingInteraction !== null;
        const running = !waiting && status.running === true;
        if (!waiting && !running && !status.completionUnread) continue;
        const row = rows[id];
        const parentId = parentOf(id);
        const isSideChat = typeof parentId === 'string' && parentId.length > 0;
        if (!isSideChat && (!row || row.origin === 'subagent' || row.origin === 'side')) continue;
        const targetId = isSideChat ? parentId : id;
        const target = isSideChat ? rows[targetId] : row;
        if (!target) continue;
        const item = {
          id: targetId,
          title: target.displayTitle || target.title || targetId,
          waiting,
          running,
          failed: !waiting && !running && status.completionFailed === true,
          updatedAt: typeof row?.updatedAt === 'number' ? row.updatedAt : (typeof target.updatedAt === 'number' ? target.updatedAt : 0),
        };
        const prior = merged.get(targetId);
        if (!prior) {
          merged.set(targetId, item);
          continue;
        }
        const rank = (entry) => (entry.waiting ? 0 : entry.running ? 1 : 2);
        const newer = item.updatedAt > prior.updatedAt ? item : prior;
        const older = newer === item ? prior : item;
        // A running side chat outranks its source's earlier unread completion,
        // but keeps that source as the single row and the newest timestamp.
        const chosen = rank(older) < rank(newer) ? older : newer;
        const combined = {
          ...chosen,
          failed: rank(older) === rank(newer) ? (older.failed || newer.failed) : chosen.failed,
          updatedAt: Math.max(prior.updatedAt, item.updatedAt),
        };
        merged.set(targetId, combined);
      }
      const out = [...merged.values()];
      const rank = (item) => (item.waiting ? 0 : item.running ? 1 : 2);
      out.sort((left, right) => (rank(left) - rank(right)) || (right.updatedAt - left.updatedAt));
      return out;
    }

    /** Header counts and label for the tray's current entries. */
    function traySummary(items) {
      let waiting = 0;
      let running = 0;
      let done = 0;
      for (const item of items || []) {
        if (item.waiting) waiting += 1;
        else if (item.running) running += 1;
        else done += 1;
      }
      const parts = [];
      if (waiting > 0) parts.push(`待回答 ${waiting}`);
      if (running > 0) parts.push(`运行中 ${running}`);
      if (done > 0) parts.push(done > 1 ? `已完成 ${done}` : '已完成');
      return { waiting, running, done, headText: parts.join(' · '), canDismissAll: done > 0 };
    }

    /** Scroll the sidebar to a session row, retrying while the list re-renders. */
    function revealRow(sessionId) {
      const tryScroll = () => {
        const el = rowElement(sessionId);
        if (!el) return false;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return true;
      };
      if (tryScroll()) return;
      let attempts = 0;
      const timer = window.setInterval(() => {
        attempts += 1;
        if (tryScroll() || attempts >= 24) window.clearInterval(timer);
      }, 150);
    }

    const ROW_BASE = {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '6px 8px',
      borderRadius: 8,
      fontSize: 12,
      lineHeight: '18px',
      cursor: 'pointer',
      userSelect: 'none',
      background: 'transparent',
      transition: 'background 120ms ease',
    };

    function TrayItem({ item, onOpen, onDismiss }) {
      const [hover, setHover] = useState(false);
      const accent = item.waiting
        ? 'var(--dsw-alias-state-warn-primary, #d9a520)'
        : item.running
          ? 'var(--dsw-alias-state-business-primary, #4a8cff)'
          : item.failed
            ? 'var(--dsw-alias-state-error-primary, #d9534f)'
            : 'var(--dsw-alias-state-success-primary, #3fae6a)';
      const stateLabel = item.waiting ? '待回答' : item.running ? '运行中' : item.failed ? '失败' : '完成';
      const detail = item.waiting ? '等待你回答' : item.running ? '正在运行' : item.failed ? '执行失败' : '已完成';
      const dismissible = !item.waiting && !item.running;
      return h('div', {
        role: 'button',
        tabIndex: 0,
        title: `${item.title} — ${detail}`,
        onClick: () => onOpen(item.id),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen(item.id);
          }
        },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        style: {
          ...ROW_BASE,
          background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.18))' : 'transparent',
        },
      },
        h('span', {
          style: {
            flex: '0 0 auto', width: 7, height: 7, borderRadius: '50%',
            background: accent, boxShadow: item.failed ? 'none' : `0 0 0 2px var(--dsw-alias-bg-layer-2, #2a2a2a)`,
          },
        }),
        h('span', {
          style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }, item.title),
        h('span', {
          style: { flex: '0 0 auto', fontSize: 11, color: accent, opacity: 0.95 },
        }, stateLabel),
        // A pending interaction clears by answering it; a running entry clears
        // when its turn ends. Neither can be marked read.
        dismissible ? h('button', {
          type: 'button',
          'aria-label': '标记为已读',
          title: '标记为已读',
          onClick: (event) => { event.stopPropagation(); onDismiss(item.id); },
          style: {
            flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 18, height: 18, padding: 0, border: 'none', borderRadius: 6,
            background: 'transparent', color: 'var(--dsw-alias-label-tertiary, #8c8c8c)',
            cursor: 'pointer', fontSize: 13, lineHeight: '16px',
            opacity: hover ? 1 : 0, transition: 'opacity 120ms ease',
          },
        }, '×') : null,
      );
    }

    const RESTART_STYLE_ID = 'dsh-better-experience-restart-styles';
    const RESTART_CSS = [
      '.be-restart-dsh{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));background:transparent;color:var(--dsw-alias-label-secondary,#b7b7b7);font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s,border-color .15s;}',
      '.be-restart-dsh:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#eee);border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.4));}',
      '.be-restart-dsh:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d8dff);outline-offset:1px;}',
      '.be-restart-dsh:disabled{cursor:wait;opacity:.72;}',
      '.be-restart-dsh-icon{flex:0 0 auto;width:14px;height:14px;}',
      '.be-restart-dsh[data-phase="sending"] .be-restart-dsh-icon,.be-restart-dsh[data-phase="restarting"] .be-restart-dsh-icon{animation:be-restart-spin .9s linear infinite;}',
      '@keyframes be-restart-spin{to{transform:rotate(360deg);}}',
      '.be-restart-note{margin-left:6px;font-size:11px;color:var(--dsw-alias-label-error,#ff7875);white-space:nowrap;}',
    ].join('\n');

    // Main conversation header: one click asks the detached helper to restart DSH.
    function RestartDshButton() {
      const [phase, setPhase] = useState('idle');
      const [note, setNote] = useState('');
      const mounted = React.useRef(true);
      useEffect(() => () => { mounted.current = false; }, []);
      useEffect(() => {
        if (phase !== 'restarting') return undefined;
        const timer = setTimeout(() => {
          if (!mounted.current) return;
          setNote('没有检测到重启，请再试一次');
          setPhase('error');
        }, 15000);
        return () => clearTimeout(timer);
      }, [phase]);

      const restart = async () => {
        if (phase === 'sending' || phase === 'restarting') return;
        setPhase('sending');
        setNote('');
        let rejected = false;
        try {
          const response = await fetch('/api/better-experience/restart', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'content-type': 'application/json' }, body: '{}',
          });
          let data = null;
          try { data = await response.json(); } catch { /* handled below */ }
          if (!response.ok || !data || data.ok !== true || data.accepted !== true) {
            rejected = true;
            throw new Error(data && data.error && data.error.message ? data.error.message : '重启入口没有响应');
          }
          if (mounted.current) setPhase('restarting');
        } catch (error) {
          if (!mounted.current) return;
          if (rejected) {
            setNote(error && error.message ? error.message : '重启入口没有响应');
            setPhase('error');
          } else {
            // The socket can close after the helper has already accepted the request.
            setPhase('restarting');
          }
        }
      };

      const busy = phase === 'sending' || phase === 'restarting';
      const label = phase === 'sending' ? '正在请求重启…'
        : phase === 'restarting' ? '正在重启 DSH…'
          : phase === 'error' ? '重启 DSH（重试）' : '重启 DSH';
      return h(React.Fragment, null,
        h('button', {
          type: 'button', className: 'be-restart-dsh', 'data-phase': phase,
          'aria-busy': busy ? 'true' : 'false', disabled: busy,
          title: phase === 'error' && note ? note : '自动退出并重新启动 DeepSeek Harness',
          onClick: restart,
        },
          h('svg', { className: 'be-restart-dsh-icon', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M13.5 6.3A5.7 5.7 0 1 0 13.4 10' }),
            h('path', { d: 'M13.5 2.8v3.6h-3.6' }),
          ),
          h('span', null, label),
        ),
        phase === 'error' && note ? h('span', { className: 'be-restart-note', role: 'alert' }, note) : null,
      );
    }

    function FinishedTray() {
      const features = useFeatureState();
      const statuses = useSnapshot(api.status);
      const sessions = useSnapshot(api.sessions);
      const sideParents = useSnapshot(sideChats);

      const trayEnabled = features.enableTray;
      const items = useMemo(
        () => (trayEnabled ? attentionItems(statuses, sessions, sideParents) : []),
        [trayEnabled, statuses, sessions, sideParents],
      );

      const host = useTrayHost(trayEnabled && items.length > 0);
      if (!trayEnabled || items.length === 0 || host === null) return null;

      const open = (id) => {
        api.markSideRead(id);
        api.openSession(id);
        revealRow(id);
      };

      const summary = traySummary(items);
      const dismissAll = () => {
        for (const item of items) if (!item.waiting && !item.running) api.markRead(item.id);
      };
      const headText = summary.headText;

      const children = [
        h('div', {
          key: 'head',
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '2px 6px 4px',
          },
        },
          h('span', {
            style: {
              flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              fontSize: 11, color: 'var(--dsw-alias-label-tertiary, #8c8c8c)',
            },
          }, headText),
          summary.canDismissAll ? h('button', {
            type: 'button',
            title: '全部标记为已读',
            onClick: dismissAll,
            style: {
              flex: '0 0 auto', border: 'none', background: 'transparent', padding: '2px 4px',
              borderRadius: 6, cursor: 'pointer', fontSize: 11,
              color: 'var(--dsw-alias-label-tertiary, #8c8c8c)',
            },
          }, '全部已读') : null,
        ),
      ];

      for (const item of items) {
        children.push(h(TrayItem, {
          key: item.id,
          item,
          onOpen: open,
          onDismiss: (id) => api.markRead(id),
        }));
      }

      const tray = h('div', {
        'data-better-experience-tray': '',
        style: {
          position: 'relative',
          margin: '6px 8px 4px',
          maxHeight: 320,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          padding: 5,
          overflowY: 'auto',
          borderRadius: 12,
          border: '1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.30))',
          background: 'var(--dsw-alias-bg-layer-2, #2a2a2a)',
          boxShadow: '0 6px 18px rgba(0, 0, 0, 0.22)',
          color: 'var(--dsw-alias-label-primary, #e9e9e9)',
          pointerEvents: 'auto',
        },
      }, children);
      return typeof ReactDOM.createPortal === 'function' ? ReactDOM.createPortal(tray, host) : null;
    }

    // Ctrl+Click on a local file/folder link opens Windows Explorer instead of the preview panel.
    const EXPLORER_LINK_CLASS = /(?:^|\s)[A-Za-z0-9_-]+_file(?:Link|Mention)(?:\s|$)/;

    function resolveLocalPath(raw) {
      let s = String(raw == null ? '' : raw).trim().replace(/^["']|["']$/g, '');
      if (!s) return '';
      if (/^file:\/\//i.test(s)) {
        try { s = decodeURIComponent(s.replace(/^file:\/\//i, '')); } catch { return ''; }
        if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
      }
      const withLine = s.match(/^(.*\.[^\\/:.]+):(\d+)(?::\d+)?$/);
      if (withLine) s = withLine[1];
      if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]+\\[^\\]+/.test(s)) return s.replace(/\//g, '\\');
      return '';
    }

    // The desktop bridge is a cordis namespaced service. `ctx.get()` bypasses the
    // inject requirement, so probe every spelling instead of relying on one shape.
    function findDesktopFiles(ctx) {
      const probes = [
        () => ctx.get('remote.desktopFiles'),
        () => ctx.get('remote').desktopFiles,
        () => ctx.remote.desktopFiles,
      ];
      for (const probe of probes) {
        try {
          const service = probe();
          if (service && typeof service.open === 'function') return service;
        } catch {
          // try the next spelling
        }
      }
      return undefined;
    }

    function looksLikeDirectory(path) {
      if (/[\\/]$/.test(path)) return true;
      const base = path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1);
      if (!base || base === '.' || base === '..') return true;
      return !/\.[^.]/.test(base);
    }

    // ── per-session prompt editor ──────────────────────────────────
    // Integrated from @local/dsh-session-prompt@1.2.1. The host half owns
    // the files (%DSH_HOME%\session-prompts\<sessionId>.md) and the scoped
    // system-prompt section; this only provides the composer button + dialog.
    const PROMPT_STYLE_ID = 'dsh-better-experience-prompt-styles';
    const PROMPT_CSS = `
.dsh-sp-trigger {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 28px; padding: 0 9px; border-radius: 9px; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25));
  background: transparent; color: var(--dsw-alias-label-secondary, #777);
  font: 500 12px/1 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  white-space: nowrap; cursor: pointer; transition: background .15s, color .15s, border-color .15s;
}
.dsh-sp-trigger:hover { color: var(--dsw-alias-label-primary, #222); background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); }
.dsh-sp-trigger[data-active="true"] { color: var(--dsw-alias-brand-primary, #2563eb); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2563eb) 36%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #2563eb) 8%, transparent); }
.dsh-sp-trigger:focus-visible, .dsh-sp-btn:focus-visible, .dsh-sp-close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2563eb); outline-offset: 2px; }
.dsh-sp-trigger-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; flex: none; }
.dsh-sp-trigger svg { width: 14px; height: 14px; flex: none; }
.dsh-sp-backdrop {
  position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center; justify-content: center;
  padding: 24px; box-sizing: border-box; background: rgba(8, 12, 20, .46); animation: dsh-sp-fade .14s ease-out;
}
.dsh-sp-dialog {
  width: min(720px, 100%); max-height: min(86vh, 760px); display: flex; flex-direction: column; overflow: hidden;
  color: var(--dsw-alias-label-primary, #1f2328); background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25)); border-radius: 16px;
  box-shadow: 0 24px 80px rgba(0, 0, 0, .28), 0 4px 18px rgba(0, 0, 0, .12);
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; animation: dsh-sp-rise .16s ease-out;
}
.dsh-sp-head { display: flex; align-items: flex-start; gap: 14px; padding: 21px 24px 16px; }
.dsh-sp-heading { flex: 1; min-width: 0; }
.dsh-sp-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 650; letter-spacing: .01em; }
.dsh-sp-subtitle { margin: 5px 0 0; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12.5px; line-height: 19px; }
.dsh-sp-close {
  width: 30px; height: 30px; margin: -3px -5px 0 0; border: 0; border-radius: 8px; flex: none;
  display: inline-flex; align-items: center; justify-content: center; background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; transition: background .15s, color .15s;
}
.dsh-sp-close:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); color: var(--dsw-alias-label-primary, #222); }
.dsh-sp-close:disabled { opacity: .45; cursor: default; }
.dsh-sp-body { padding: 0 24px; min-height: 0; }
.dsh-sp-editor-wrap { position: relative; }
.dsh-sp-textarea {
  display: block; width: 100%; height: clamp(230px, 42vh, 360px); min-height: 160px; resize: vertical;
  box-sizing: border-box; padding: 14px 15px; border-radius: 11px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25));
  background: var(--dsw-alias-bg-base, transparent); color: var(--dsw-alias-label-primary, inherit);
  font: 13.5px/1.7 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  outline: none; transition: border-color .15s, box-shadow .15s;
  scrollbar-width: thin;
}
.dsh-sp-textarea::placeholder { color: var(--dsw-alias-label-secondary, #8b93a1); opacity: .72; }
.dsh-sp-textarea:focus { border-color: var(--dsw-alias-brand-primary, #2563eb); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #2563eb) 15%, transparent); }
.dsh-sp-textarea:disabled { opacity: .72; }
.dsh-sp-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 16px; margin-top: 9px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-sp-count[data-over="true"] { color: var(--dsw-alias-state-error-primary, #dc2626); font-weight: 500; }
.dsh-sp-message { min-height: 20px; margin-top: 8px; font-size: 12.5px; line-height: 20px; }
.dsh-sp-message[data-kind="success"] { color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-sp-message[data-kind="error"] { color: var(--dsw-alias-state-error-primary, #dc2626); }
.dsh-sp-message[data-kind="hint"] { color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-sp-loading { height: 270px; display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 13px; }
.dsh-sp-spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3)); border-top-color: var(--dsw-alias-brand-primary, #2563eb); animation: dsh-sp-spin .8s linear infinite; }
.dsh-sp-load-error { min-height: 230px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 20px; box-sizing: border-box; text-align: center; border: 1px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.25)); border-radius: 11px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 13px; line-height: 1.7; }
.dsh-sp-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 14px 24px 19px; }
.dsh-sp-footer-note { flex: 1; min-width: 170px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; line-height: 18px; }
.dsh-sp-btn {
  height: 34px; padding: 0 15px; border-radius: 9px; box-sizing: border-box; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25)); background: transparent;
  color: var(--dsw-alias-label-primary, inherit); font: 500 13px/1 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  transition: background .15s, opacity .15s, border-color .15s;
}
.dsh-sp-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); }
.dsh-sp-btn:disabled { opacity: .48; cursor: default; }
.dsh-sp-btn-primary { min-width: 78px; border-color: #1d4ed8; color: #fff; background: #2563eb; }
.dsh-sp-btn-primary:hover:not(:disabled) { background: #1d4ed8; }
.dsh-sp-btn-primary:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.dsh-sp-btn-quiet { border-color: transparent; color: var(--dsw-alias-label-secondary, #6b7280); padding: 0 10px; }
.dsh-sp-btn-quiet:hover:not(:disabled) { color: var(--dsw-alias-label-primary, #222); }
.dsh-sp-btn-danger { color: var(--dsw-alias-state-error-primary, #dc2626); border-color: transparent; }
.dsh-sp-btn-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 9%, transparent); }
@keyframes dsh-sp-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes dsh-sp-rise { from { opacity: 0; transform: translateY(5px) scale(.992); } to { opacity: 1; transform: none; } }
@keyframes dsh-sp-spin { to { transform: rotate(360deg); } }
@media (max-width: 520px) {
  .dsh-sp-backdrop { padding: 12px; }
  .dsh-sp-head { padding: 17px 17px 13px; }
  .dsh-sp-body { padding: 0 17px; }
  .dsh-sp-foot { padding: 12px 17px 16px; }
  .dsh-sp-footer-note { flex-basis: 100%; }
}
@media (prefers-reduced-motion: reduce) { .dsh-sp-backdrop, .dsh-sp-dialog { animation: none; } .dsh-sp-spinner { animation-duration: 1.6s; } }
`;

    const PROMPT_SERVICE_HINT = '本地提示词服务暂时不可用，请重新加载 DSH 后再试。';

    function PromptIcon() {
      return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9l-4.5 3v-3A1.5 1.5 0 0 1 3 16V6a1.5 1.5 0 0 1 1.5-1.5Z' }),
        h('path', { d: 'M7.5 8.5h9M7.5 12.5h5.5' }))
    }

    function PromptCloseIcon() {
      return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'm6.5 6.5 11 11M17.5 6.5l-11 11' }))
    }

    async function promptCallApi(endpoint, payload) {
      let response
      try {
        response = await fetch('/api/session-prompt/' + endpoint, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        })
      } catch (error) { throw new Error('无法连接本地提示词服务，请确认 DSH 仍在运行。') }
      const type = response.headers.get('content-type') || ''
      if (!type.includes('application/json')) throw new Error(PROMPT_SERVICE_HINT)
      let data
      try { data = await response.json() } catch (error) { throw new Error('提示词服务返回了无法识别的内容。') }
      if (!data || data.ok !== true) throw new Error(data?.error?.message || '操作没有完成，请重试。')
      return data.value
    }

    function PromptEditor(props) {
      const sid = typeof props.sessionId === 'string' ? props.sessionId : ''
      const triggerRef = React.useRef(null)
      const textareaRef = React.useRef(null)
      const sequence = React.useRef(0)
      const wasOpen = React.useRef(false)
      const [open, setOpen] = React.useState(false)
      const [configured, setConfigured] = React.useState(false)
      const [loading, setLoading] = React.useState(false)
      const [loadError, setLoadError] = React.useState('')
      const [text, setText] = React.useState('')
      const [savedText, setSavedText] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [message, setMessage] = React.useState(null)
      const [maxChars, setMaxChars] = React.useState(100000)

      const dirty = text !== savedText
      const chars = text.trim().length
      const over = chars > maxChars
      const effectiveSaved = savedText.length > 0

      // Refresh the small active dot when the slot moves to another session.
      React.useEffect(() => {
        sequence.current += 1
        setOpen(false); setConfigured(false); setLoading(false); setLoadError(''); setSaving(false)
        setText(''); setSavedText(''); setMessage(null)
        let current = true
        if (!sid) return undefined
        promptCallApi('read', { sessionId: sid }).then((value) => {
          if (!current) return
          setMaxChars(value.maxChars || 100000)
          setConfigured(value.text.length > 0)
        }).catch(() => {})
        return () => { current = false }
      }, [sid])

      async function loadEditor() {
        const seq = ++sequence.current
        setOpen(true); setLoading(true); setLoadError(''); setMessage(null)
        try {
          const value = await promptCallApi('read', { sessionId: sid })
          if (seq !== sequence.current) return
          setMaxChars(value.maxChars || 100000)
          setText(value.text); setSavedText(value.text); setConfigured(value.text.length > 0)
          setLoading(false)
        } catch (error) {
          if (seq !== sequence.current) return
          setLoading(false); setLoadError(error.message || '读取失败，请重试。')
        }
      }

      function closeEditor(force) {
        if (saving) return
        if (!force && dirty) {
          setMessage({ kind: 'error', text: '有尚未保存的修改，请先保存，或点击“放弃修改”。' })
          return
        }
        sequence.current += 1
        setOpen(false); setLoading(false); setLoadError(''); setMessage(null)
      }

      async function save() {
        if (saving || loading || !dirty || over) return
        setSaving(true); setMessage(null)
        const seq = sequence.current
        try {
          const value = await promptCallApi('save', { sessionId: sid, text })
          if (seq !== sequence.current) return
          setMaxChars(value.maxChars || maxChars)
          setText(value.text); setSavedText(value.text); setConfigured(value.text.length > 0)
          setMessage({ kind: 'success', text: value.text.length > 0 ? '已保存。此会话的下一条回复将使用新的提示词。' : '已清空并停用提示词。此会话恢复原有行为。' })
        } catch (error) {
          if (seq !== sequence.current) return
          setMessage({ kind: 'error', text: error.message || '保存失败，修改仍保留在输入框中，请重试。' })
        } finally {
          if (seq === sequence.current) setSaving(false)
        }
      }

      React.useEffect(() => {
        if (!open) return undefined
        const previousOverflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => { document.body.style.overflow = previousOverflow }
      }, [open])

      React.useEffect(() => {
        if (open && !loading && !loadError) textareaRef.current?.focus()
      }, [open, loading, loadError])

      React.useEffect(() => {
        if (!open && wasOpen.current) triggerRef.current?.focus()
        wasOpen.current = open
      }, [open])

      React.useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') { event.preventDefault(); closeEditor(false) }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      })

      function triggerKeyDown(event) {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); save() }
      }

      let content
      if (loading) {
        content = h('div', { className: 'dsh-sp-loading' }, h('span', { className: 'dsh-sp-spinner', 'aria-hidden': true }), '正在读取当前会话的提示词…')
      } else if (loadError) {
        content = h('div', { className: 'dsh-sp-load-error', role: 'alert' },
          h('div', null, loadError),
          h('button', { type: 'button', className: 'dsh-sp-btn', onClick: loadEditor }, '重试'))
      } else {
        content = h(React.Fragment, null,
          h('div', { className: 'dsh-sp-editor-wrap' },
            h('textarea', {
              ref: textareaRef, className: 'dsh-sp-textarea', value: text, disabled: saving,
              spellCheck: false, 'aria-label': '当前会话提示词', 'aria-describedby': 'dsh-sp-count dsh-sp-message',
              placeholder: '在这里写下只针对当前会话的提示词，例如：\n\n- 回答先给结论，再给必要的依据。\n- 语气简洁、直接，使用简体中文。\n- 始终按我指定的格式输出。',
              onChange: (event) => { setText(event.target.value); if (message) setMessage(null) },
            })),
          h('div', { className: 'dsh-sp-meta' },
            h('span', { id: 'dsh-sp-count', className: 'dsh-sp-count', 'data-over': String(over) }, chars.toLocaleString('en-US') + ' / ' + maxChars.toLocaleString('en-US') + ' 字符'),
            h('span', null, effectiveSaved ? '当前会话已配置' : '当前会话尚未配置')),
          h('div', { id: 'dsh-sp-message', className: 'dsh-sp-message', 'data-kind': message?.kind || 'hint', role: message?.kind === 'error' ? 'alert' : 'status', 'aria-live': 'polite' },
            message?.text || (over ? '内容超过长度上限，请精简后再保存。' : dirty ? '有尚未保存的修改。' : '纯文本保存；原始换行和字符会保留。')))
      }

      const dialog = open ? ReactDOM.createPortal(
        h('div', {
          className: 'dsh-sp-backdrop', onMouseDown: (event) => { if (event.target === event.currentTarget) closeEditor(false) },
        }, h('div', { className: 'dsh-sp-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dsh-sp-title', 'aria-busy': saving || loading },
          h('div', { className: 'dsh-sp-head' },
            h('div', { className: 'dsh-sp-heading' },
              h('h2', { id: 'dsh-sp-title', className: 'dsh-sp-title' }, '当前会话提示词'),
              h('p', { className: 'dsh-sp-subtitle' }, '只作用于当前会话；其他会话和子代理各自独立，不会继承。')),
            h('button', { type: 'button', className: 'dsh-sp-close', 'aria-label': '关闭', title: '关闭', disabled: saving, onClick: () => closeEditor(false) }, h(PromptCloseIcon))),
          h('div', { className: 'dsh-sp-body' }, content),
          !loading && !loadError ? h('div', { className: 'dsh-sp-foot' },
            h('button', { type: 'button', className: 'dsh-sp-btn dsh-sp-btn-danger', disabled: saving || text.length === 0, onClick: () => { setText(''); setMessage(null); textareaRef.current?.focus() } }, '清空输入'),
            h('span', { className: 'dsh-sp-footer-note' }, '保存后从此会话的下一条回复开始生效。'),
            h('button', { type: 'button', className: 'dsh-sp-btn dsh-sp-btn-quiet', disabled: saving, onClick: () => closeEditor(true) }, dirty ? '放弃修改' : '关闭'),
            h('button', { type: 'button', className: 'dsh-sp-btn dsh-sp-btn-primary', disabled: saving || loading || !dirty || over, title: '保存（Ctrl + Enter）', onClick: save }, saving ? '保存中…' : '保存')) : null
        )), document.body) : null

      return h(React.Fragment, null,
        h('button', {
          ref: triggerRef, type: 'button', className: 'dsh-sp-trigger', 'data-active': String(configured),
          'aria-label': configured ? '编辑当前会话提示词（已配置）' : '配置当前会话提示词', title: '配置当前会话提示词（仅当前会话）',
          'aria-haspopup': 'dialog', 'aria-expanded': open,
          onClick: () => { if (!open) loadEditor() },
          onKeyDown: triggerKeyDown,
        }, h(PromptIcon), h('span', null, '提示词'), configured ? h('span', { className: 'dsh-sp-trigger-dot', 'aria-hidden': true }) : null),
        dialog)
    }

    /** The composer entry obeys the plugin-wide 会话提示词 switch live. */
    function SessionPrompt(props) {
      const features = useFeatureState();
      return features.enableSessionPrompt ? h(PromptEditor, props) : null;
    }

    // ── reasoning-effort slider (inside the model popup root menu) ──
    // Replaces the native Effort row and stays over the shared per-session
    // model directory. While it is mounted, CSS widens [data-model-menu] and
    // hides the native second cell; when it returns null both rules stop
    // matching and the native row/width return automatically.
    function EffortSlider(props) {
      const { directory, locked = false, reportFailure } = props;
      const state = useSnapshot(directory.store) || {};
      const [dragRatio, setDragRatio] = useState(null);
      const [submitting, setSubmitting] = useState(false);
      const [notice, setNotice] = useState(null);
      const trackRef = React.useRef(null);
      const pointerActiveRef = React.useRef(false);
      const pointerIdRef = React.useRef(null);
      const dragStartXRef = React.useRef(0);
      const dragStartRatioRef = React.useRef(null);
      const dragStartIndexRef = React.useRef(null);
      const dragMovedRef = React.useRef(false);
      const dragRatioRef = React.useRef(null);
      const lockRef = React.useRef(false);
      const mountedRef = React.useRef(true);
      const loadAttemptRef = React.useRef(null);
      const noticeTimerRef = React.useRef(null);

      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          pointerActiveRef.current = false;
          if (noticeTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
            try { window.clearTimeout(noticeTimerRef.current); } catch { /* ignore */ }
          }
          noticeTimerRef.current = null;
        };
      }, []);

      // The per-session directory starts idle until an entry asks for the
      // shared catalog; load it here so efforts exist without opening the menu.
      const status = state.status;
      useEffect(() => {
        if (status !== 'idle') {
          loadAttemptRef.current = null;
          return;
        }
        if (loadAttemptRef.current === directory || typeof directory.load !== 'function') return;
        loadAttemptRef.current = directory;
        try {
          const pending = directory.load();
          if (pending && typeof pending.catch === 'function') pending.catch(() => {});
        } catch { /* surfaced on the shared directory store */ }
      }, [directory, status]);

      const selectedCurrent = resolveEffortSelection(directory, state.current);
      const currentChoice = useMemo(
        () => findCurrentModel(state.groups, selectedCurrent),
        [state.groups, selectedCurrent],
      );
      const reasoning = currentChoice?.model?.reasoning;
      const choices = useMemo(
        () => buildEffortChoices(reasoning, currentChoice?.provider?.id ?? selectedCurrent?.provider),
        [reasoning, currentChoice, selectedCurrent?.provider],
      );

      if (!currentChoice || !reasoning || choices.length === 0) return null;

      const effectiveEffort = selectedCurrent?.reasoningEffort ?? reasoning.defaultEffort;
      const currentIndex = Math.max(0, choices.findIndex(choice => choice.effort === effectiveEffort));
      const pending = state.pending;
      const pendingSelection = pending && typeof pending === 'object' ? pending : null;
      const pendingBusy = submitting || pendingSelection !== null;
      const menuLocked = locked === true;
      const interactiveLocked = pendingBusy || menuLocked;
      let pendingIndex = -1;
      if (pendingSelection && selectedCurrent
        && pendingSelection.provider === selectedCurrent.provider
        && pendingSelection.model === selectedCurrent.model) {
        const pendingEffort = pendingSelection.reasoningEffort ?? reasoning.defaultEffort;
        pendingIndex = choices.findIndex(choice => choice.effort === pendingEffort);
      }
      const lastIndex = Math.max(0, choices.length - 1);
      const baseIndex = pendingBusy && pendingIndex >= 0 ? pendingIndex : currentIndex;
      const shownIndex = Math.max(0, Math.min(lastIndex, baseIndex));
      const previewIndex = dragRatio !== null
        ? (lastIndex === 0 ? 0 : Math.max(0, Math.min(lastIndex, Math.round(dragRatio * lastIndex))))
        : shownIndex;
      const liveRatio = dragRatio !== null
        ? Math.max(0, Math.min(1, dragRatio))
        : (lastIndex === 0 ? 0 : shownIndex / lastIndex);
      const displayChoice = choices[Math.max(0, Math.min(lastIndex, previewIndex))];
      const liveCosmic = effortCosmicAtRatio(choices, liveRatio);
      const liveColor = liveCosmic.color;
      const cosmicFrame = liveCosmic.starIntensity >= 0.85;
      const fullLabel = displayChoice?.label || displayChoice?.shortLabel || 'Off';
      const position = effortPosition(liveRatio);
      const fillWidth = effortFillWidth(liveRatio);
      const disabled = choices.length <= 1;
      const tooltip = pendingBusy
        ? `推理等级：${fullLabel}（切换中…）`
        : `推理等级：${fullLabel}（拖动或点击切换）`;

      function showNotice(message) {
        if (!mountedRef.current) return;
        setNotice(message);
        if (noticeTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
          try { window.clearTimeout(noticeTimerRef.current); } catch { /* ignore */ }
        }
        noticeTimerRef.current = null;
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          noticeTimerRef.current = window.setTimeout(() => {
            noticeTimerRef.current = null;
            if (mountedRef.current) setNotice(null);
          }, 4500);
        }
      }

      function reportEffortFailure(error) {
        const message = formatEffortFailure(error);
        if (typeof reportFailure === 'function') {
          try { reportFailure(message); return; } catch { /* fall back to inline notice */ }
        }
        showNotice(message);
      }

      function ratioFromClientX(clientX, fallbackNode) {
        if (typeof clientX !== 'number' || !Number.isFinite(clientX)) return null;
        const node = trackRef.current || fallbackNode;
        const rect = node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
        if (!rect || !(rect.width > 0)) return null;
        const usable = rect.width - EFFORT_INSET_PX * 2;
        if (!(usable > 0)) return 0;
        return Math.max(0, Math.min(1, (clientX - rect.left - EFFORT_INSET_PX) / usable));
      }

      function indexFromClientX(clientX, fallbackNode) {
        const ratio = ratioFromClientX(clientX, fallbackNode);
        if (ratio === null) return null;
        return lastIndex === 0 ? 0 : Math.round(ratio * lastIndex);
      }

      function targetIndexFromEvent(event) {
        const target = event?.target;
        let raw;
        if (target && typeof target.getAttribute === 'function') raw = target.getAttribute('data-effort-index');
        else if (target && target.dataset) raw = target.dataset.effortIndex;
        if (raw !== undefined && raw !== null && raw !== '') {
          const parsed = Number(raw);
          if (Number.isInteger(parsed) && parsed >= 0 && parsed <= lastIndex) return parsed;
        }
        return null;
      }

      function indexFromEvent(event) {
        const targetIndex = targetIndexFromEvent(event);
        if (targetIndex !== null) return targetIndex;
        return indexFromClientX(event?.clientX, event?.currentTarget);
      }

      function commitIndex(index) {
        if (!Number.isInteger(index) || index < 0 || index >= choices.length) return;
        if (disabled || interactiveLocked || lockRef.current || !selectedCurrent) return;
        const target = choices[index];
        if (!target || target.effort === effectiveEffort) return;
        try {
          const live = directory.store?.getSnapshot?.();
          if (live && live.pending !== null && live.pending !== undefined) return;
          if (live?.current && live.current.provider === selectedCurrent.provider && live.current.model === selectedCurrent.model
            && (live.current.reasoningEffort ?? reasoning.defaultEffort) === target.effort) return;
        } catch { /* keep the rendered snapshot as the fallback */ }
        lockRef.current = true;
        setSubmitting(true);
        setNotice(null);
        let request;
        let acceptedSelection = null;
        let restoreSelectModel = null;
        try {
          if (typeof directory.select !== 'function') throw new Error('当前宿主不支持切换推理等级');
          // Observe the native receipt without changing how the host handles the
          // request. The host currently discards it before refreshing its store.
          const previousSelectModel = directory.selectModel;
          if (typeof previousSelectModel === 'function') {
            const hadOwn = Object.prototype.hasOwnProperty.call(directory, 'selectModel');
            const observeSelection = async (choice) => {
              const raw = await previousSelectModel.call(directory, choice);
              if (raw && raw.ok === true) acceptedSelection = raw.value?.selected ?? choice;
              return raw;
            };
            directory.selectModel = observeSelection;
            restoreSelectModel = () => {
              try {
                if (directory.selectModel !== observeSelection) return;
                if (hadOwn) directory.selectModel = previousSelectModel;
                else delete directory.selectModel;
              } catch { /* temporary observer only */ }
            };
          }
          request = directory.select(effortSelection(selectedCurrent, target.effort));
        } catch (error) {
          lockRef.current = false;
          if (mountedRef.current) setSubmitting(false);
          reportEffortFailure(error);
          return;
        } finally {
          if (restoreSelectModel) restoreSelectModel();
        }
        Promise.resolve(request).then((result) => {
          if (result && result.ok === false) { reportEffortFailure(result.error); return; }
          if (result && result.ok === true && acceptedSelection) {
            const effort = typeof acceptedSelection.reasoningEffort === 'string' ? acceptedSelection.reasoningEffort : undefined;
            const label = choices.find(choice => choice.effort === effort)?.label ?? effort;
            acknowledgeEffortSelection(directory, acceptedSelection, label);
          }
        }, (error) => {
          reportEffortFailure(error);
        }).finally(() => {
          lockRef.current = false;
          if (mountedRef.current) setSubmitting(false);
        });
      }

      function releasePointerCapture(event) {
        const el = event?.currentTarget || trackRef.current;
        try {
          if (el && typeof el.releasePointerCapture === 'function' && event?.pointerId !== undefined) {
            el.releasePointerCapture(event.pointerId);
          }
        } catch { /* capture may already be released */ }
      }

      function clearPointerState() {
        pointerActiveRef.current = false;
        pointerIdRef.current = null;
        dragStartRatioRef.current = null;
        dragStartIndexRef.current = null;
        dragMovedRef.current = false;
        dragRatioRef.current = null;
        setDragRatio(null);
      }

      function onPointerDown(event) {
        if (disabled || interactiveLocked || pointerActiveRef.current) return;
        if (event?.button !== undefined && event.button !== 0) return;
        const startRatio = ratioFromClientX(event?.clientX, event?.currentTarget);
        const targetIndex = targetIndexFromEvent(event);
        pointerActiveRef.current = true;
        pointerIdRef.current = event?.pointerId ?? null;
        dragStartXRef.current = typeof event?.clientX === 'number' && Number.isFinite(event.clientX) ? event.clientX : 0;
        dragStartRatioRef.current = startRatio;
        dragStartIndexRef.current = targetIndex !== null
          ? targetIndex
          : (startRatio !== null ? (lastIndex === 0 ? 0 : Math.round(startRatio * lastIndex)) : null);
        dragMovedRef.current = false;
        dragRatioRef.current = null;
        const el = event?.currentTarget || trackRef.current;
        try { if (el && typeof el.focus === 'function') el.focus({ preventScroll: true }); } catch { /* ignore */ }
        try {
          if (el && typeof el.setPointerCapture === 'function' && event?.pointerId !== undefined) {
            el.setPointerCapture(event.pointerId);
          }
        } catch { /* pointer capture is best effort */ }
      }

      function onPointerMove(event) {
        if (!pointerActiveRef.current || disabled || interactiveLocked) return;
        if (pointerIdRef.current !== null && event?.pointerId !== undefined && event.pointerId !== pointerIdRef.current) return;
        const clientX = event?.clientX;
        if (!dragMovedRef.current) {
          if (typeof clientX !== 'number' || !Number.isFinite(clientX)) return;
          if (Math.abs(clientX - dragStartXRef.current) <= EFFORT_DRAG_THRESHOLD_PX) return;
          dragMovedRef.current = true;
        }
        const ratio = ratioFromClientX(clientX, event?.currentTarget);
        if (ratio === null) return;
        dragRatioRef.current = ratio;
        setDragRatio(ratio);
        if (typeof event?.preventDefault === 'function') event.preventDefault();
      }

      function onPointerUp(event) {
        if (!pointerActiveRef.current) return;
        if (pointerIdRef.current !== null && event?.pointerId !== undefined && event.pointerId !== pointerIdRef.current) return;
        const wasDragging = dragMovedRef.current;
        const endRatio = ratioFromClientX(event?.clientX, event?.currentTarget);
        let targetIndex = null;
        if (wasDragging) {
          const finalRatio = endRatio !== null ? endRatio : dragRatioRef.current;
          if (finalRatio !== null) targetIndex = lastIndex === 0 ? 0 : Math.round(finalRatio * lastIndex);
        } else if (endRatio !== null) {
          targetIndex = lastIndex === 0 ? 0 : Math.round(endRatio * lastIndex);
        } else if (dragStartRatioRef.current !== null) {
          targetIndex = lastIndex === 0 ? 0 : Math.round(dragStartRatioRef.current * lastIndex);
        } else {
          targetIndex = dragStartIndexRef.current;
        }
        pointerActiveRef.current = false;
        pointerIdRef.current = null;
        dragMovedRef.current = false;
        dragStartRatioRef.current = null;
        dragStartIndexRef.current = null;
        dragRatioRef.current = null;
        setDragRatio(null);
        releasePointerCapture(event);
        if (targetIndex !== null && targetIndex >= 0 && targetIndex <= lastIndex) commitIndex(targetIndex);
      }

      function onPointerCancel(event) {
        if (!pointerActiveRef.current) return;
        clearPointerState();
        releasePointerCapture(event);
      }

      function handleTickClick(index, event) {
        if (typeof event?.stopPropagation === 'function') event.stopPropagation();
        if (disabled || interactiveLocked) return;
        commitIndex(index);
      }

      function handleTrackClick(event) {
        if (disabled || interactiveLocked) return;
        const index = indexFromEvent(event);
        if (index === null) return;
        if (typeof event?.stopPropagation === 'function') event.stopPropagation();
        commitIndex(index);
      }

      function handleKeyDown(event) {
        if (disabled || interactiveLocked) return;
        const key = event?.key;
        let next = null;
        if (key === 'ArrowRight' || key === 'ArrowUp') next = Math.min(lastIndex, currentIndex + 1);
        else if (key === 'ArrowLeft' || key === 'ArrowDown') next = Math.max(0, currentIndex - 1);
        else if (key === 'Home') next = 0;
        else if (key === 'End') next = lastIndex;
        if (next === null) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        if (next !== currentIndex) commitIndex(next);
      }

      const tickNodes = choices.map((choice, index) => {
        const stopRatio = lastIndex === 0 ? 0 : index / lastIndex;
        return h('span', {
          key: choice.key,
          className: 'dsh-be-effort-tick',
          'data-effort-index': index,
          'data-passed': stopRatio <= liveRatio ? 'true' : 'false',
          'data-color': choice.color,
          style: {
            left: effortPosition(stopRatio),
          },
          onClick: (event) => handleTickClick(index, event),
        });
      });
      const starNodes = EFFORT_STARS.map((star, index) => {
        const starState = effortStarState(star, liveCosmic.starIntensity);
        return h('span', {
          key: `star-${index}`,
          className: 'dsh-be-effort-star',
          'data-active': starState.active ? 'true' : 'false',
          'data-size': String(star.size),
          'data-threshold': String(star.threshold),
          style: {
            left: `${star.x}%`,
            top: `${star.y}%`,
            width: `${star.size}px`,
            height: `${star.size}px`,
            opacity: starState.opacity,
            '--dsh-be-star-opacity': String(starState.opacity),
            '--dsh-be-star-anim': `dsh-be-effort-star-twinkle-${star.anim}`,
            '--dsh-be-star-duration': `${star.duration}s`,
            '--dsh-be-star-delay': `${star.delay}s`,
          },
        });
      });

      return h('div', {
        className: `dsh-be-effort-menu${disabled ? ' is-disabled' : ''}${cosmicFrame ? ' is-cosmic' : ''}`,
        'data-better-experience-effort-menu': '',
        'data-effort-id': displayChoice?.effort ?? 'default',
        'data-color': liveColor,
        'data-text-color': liveCosmic.text,
        'data-star-intensity': String(liveCosmic.starIntensity),
        'data-cosmic': cosmicFrame ? 'true' : 'false',
        'data-busy': pendingBusy ? 'true' : undefined,
        'data-locked': interactiveLocked ? 'true' : undefined,
        'data-dragging': dragRatio !== null ? 'true' : undefined,
        title: tooltip,
        style: {
          '--dsh-be-effort-color': liveColor,
          '--dsh-be-effort-text': liveCosmic.text,
          '--dsh-be-effort-glow': liveCosmic.glow,
          '--dsh-be-effort-glow-alpha': String(liveCosmic.glowAlpha),
          '--dsh-be-effort-star-intensity': String(liveCosmic.starIntensity),
          '--dsh-be-effort-g0': liveCosmic.gradient[0],
          '--dsh-be-effort-g1': liveCosmic.gradient[1],
          '--dsh-be-effort-g2': liveCosmic.gradient[2],
        },
      },
        h('div', { className: 'dsh-be-effort-head' },
          h('span', { className: 'dsh-be-effort-title' }, '推理等级'),
          h('span', { className: 'dsh-be-effort-value' }, fullLabel),
        ),
        h('div', {
          ref: trackRef,
          className: 'dsh-be-effort-range',
          role: 'slider',
          tabIndex: disabled ? -1 : 0,
          'aria-label': '推理等级',
          'aria-valuemin': 0,
          'aria-valuemax': lastIndex,
          'aria-valuenow': previewIndex,
          'aria-valuetext': `推理等级：${fullLabel}`,
          'aria-busy': pendingBusy ? 'true' : undefined,
          'aria-disabled': (disabled || interactiveLocked) ? 'true' : undefined,
          title: tooltip,
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel,
          onClick: handleTrackClick,
          onKeyDown: handleKeyDown,
        },
          h('span', { className: 'dsh-be-effort-track', 'aria-hidden': 'true' },
            h('span', {
              className: 'dsh-be-effort-fillLayer',
              style: {
                clipPath: `inset(0 calc(100% - ${fillWidth}) 0 0 round 999px)`,
                WebkitClipPath: `inset(0 calc(100% - ${fillWidth}) 0 0 round 999px)`,
              },
            },
              h('span', { className: 'dsh-be-effort-fill' }),
              h('span', { className: 'dsh-be-effort-stars' }, ...starNodes)),
            ...tickNodes,
          ),
          h('span', { className: 'dsh-be-effort-thumb', 'aria-hidden': 'true', style: { left: position } },
            pendingBusy ? h('span', { className: 'dsh-be-effort-spinner' }) : null,
          ),
        ),
        notice ? h('span', { className: 'dsh-be-effort-notice', role: 'alert', title: notice }, notice) : null,
      );
    }

    function EffortSliderSlot(props) {
      const features = useFeatureState();
      const service = useEffortDirectories();
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : '';
      const selectable = useMemo(() => {
        if (!sessionId) return false;
        try { return !!effortSessionSelectable(sessionId); } catch { return false; }
      }, [sessionId]);
      const directory = useMemo(() => {
        if (!features.enableEffortSlider || !service || !sessionId || !selectable) return null;
        try {
          if (typeof service.directoryFor !== 'function') return null;
          const current = service.directoryFor(sessionId);
          return current && current.store ? current : null;
        } catch {
          return null;
        }
      }, [features.enableEffortSlider, service, sessionId, selectable]);
      if (!features.enableEffortSlider || !directory) return null;
      return h(EffortSlider, {
        key: sessionId,
        sessionId,
        directory,
        locked: props?.locked === true,
        reportFailure: props?.reportFailure,
      });
    }

    const effortKit = {
      OFF_HIDDEN_PROVIDERS,
      EFFORT_COSMIC_STOPS,
      EFFORT_STARS,
      EFFORT_KNOWN_COLORS,
      EFFORT_SHORT_LABELS,
      EFFORT_SLIDER_STYLE_ID,
      EFFORT_SLIDER_CSS,
      EFFORT_INSET_PX,
      EFFORT_DRAG_THRESHOLD_PX,
      effortColor,
      effortColorAtFraction,
      effortColorAtRatio,
      effortCosmic,
      effortCosmicAtFraction,
      effortCosmicAtRatio,
      effortStarState,
      effortPosition,
      effortFillWidth,
      buildEffortChoices,
      findCurrentModel,
      effortSelection,
    };
    // Share the one effort kit with the sibling btw chunks (client.views.js): the
    // temp-chat slider must use exactly these colors/stars/positions as the main
    // composer, never a hard-coded copy that could drift.
    if (typeof globalThis !== 'undefined') {
      try { globalThis.__dshBetterExperienceEffort = effortKit; } catch { /* frozen global */ }
    }

    return {
      inject: ['slots', 'uiSession', 'uiSession.sessionStatus', 'sessions', 'uiWorkspace'],
      effort: effortKit,
      tray: { attentionItems, traySummary, TrayItem, FinishedTray, sideChats },
      apply(ctx) {
        api = {
          status: ctx.uiSession.sessionStatus,
          sessions: ctx.sessions.list,
          openSession: (id) => { ctx.uiWorkspace.openSession(id); },
          markRead: (id) => {
            try {
              const ready = ctx.uiSession.sessionStatus.readingReady;
              if (ready && typeof ready.getSnapshot === 'function' && ready.getSnapshot() === false) return;
              const ids = [id];
              for (const [child, parent] of sideChats.getSnapshot()) if (parent === id) ids.push(child);
              for (const target of ids) {
                const result = ctx.uiSession.sessionStatus.mark(target, false);
                if (result && typeof result.catch === 'function') result.catch(() => {});
              }
            } catch {
              // Reading marks are best effort; the row also clears when the view opens it.
            }
          },
          markSideRead: (parent) => {
            try {
              const ready = ctx.uiSession.sessionStatus.readingReady;
              if (ready && typeof ready.getSnapshot === 'function' && ready.getSnapshot() === false) return;
              for (const [child, linkedParent] of sideChats.getSnapshot()) {
                if (linkedParent !== parent) continue;
                const result = ctx.uiSession.sessionStatus.mark(child, false);
                if (result && typeof result.catch === 'function') result.catch(() => {});
              }
            } catch {
              // Reading marks are best effort; the side chat also clears when focused.
            }
          },
        };
        effortSessionSelectable = (sessionId) => {
          try {
            const address = typeof ctx.sessions?.subagentAddress === 'function'
              ? ctx.sessions.subagentAddress(sessionId)
              : undefined;
            return address === undefined || address.mode === 'continuable';
          } catch {
            return true;
          }
        };
        // The same settings form scope the btw chunk uses; subscribe here so
        // the tray and Ctrl+Click read the live values without a reload.
        const bindFeatureSettings = (forms) => {
          try {
            const scope = forms && typeof forms.get === 'function' ? forms.get('better-experience') : null;
            if (!scope) return undefined;
            const project = () => {
              let value = {};
              try {
                const snap = scope.getSnapshot?.();
                if (snap?.status === 'ready' && snap.value && typeof snap.value === 'object') value = snap.value;
              } catch { value = {}; }
              updateFeatureState({
                enableTray: typeof value.enableTray === 'boolean' ? value.enableTray : true,
                enableProjectTint: typeof value.enableProjectTint === 'boolean' ? value.enableProjectTint : true,
                enableCtrlExplorer: typeof value.enableCtrlExplorer === 'boolean' ? value.enableCtrlExplorer : true,
                enableSessionPrompt: typeof value.enableSessionPrompt === 'boolean' ? value.enableSessionPrompt : true,
                enableEffortSlider: typeof value.enableEffortSlider === 'boolean' ? value.enableEffortSlider : true,
              });
            };
            let unsubscribe;
            try { unsubscribe = scope.subscribe?.(project); } catch { unsubscribe = undefined; }
            project();
            return () => {
              try { if (typeof unsubscribe === 'function') unsubscribe(); } catch { /* ignore */ }
              updateFeatureState({ enableTray: true, enableProjectTint: true, enableCtrlExplorer: true, enableSessionPrompt: true, enableEffortSlider: true });
            };
          } catch {
            return undefined;
          }
        };
        let featureSettingsFiber = null;
        try {
          if (typeof ctx.inject === 'function') featureSettingsFiber = ctx.inject(['configForms'], (scope) => bindFeatureSettings(scope.configForms));
          else if (ctx.configForms) featureSettingsFiber = bindFeatureSettings(ctx.configForms);
        } catch { /* settings are optional; defaults stay on */ }
        let effortDirectoriesFiber = null;
        let unbindEffortDirectories = () => {};
        try {
          const direct = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : ctx.modelDirectories;
          if (direct) unbindEffortDirectories = bindEffortDirectories(direct);
          if (typeof ctx.inject === 'function') {
            effortDirectoriesFiber = ctx.inject(['modelDirectories'], (scope) => bindEffortDirectories(scope.modelDirectories));
          }
        } catch { /* optional service: the slider stays hidden when unavailable */ }
        ctx.effect(() => () => {
          try {
            const pending = typeof featureSettingsFiber?.dispose === 'function'
              ? featureSettingsFiber.dispose()
              : (typeof featureSettingsFiber === 'function' ? featureSettingsFiber() : undefined);
            if (pending && typeof pending.catch === 'function') pending.catch(() => {});
          } catch { /* ignore */ }
          featureSettingsFiber = null;
          try {
            const pending = typeof effortDirectoriesFiber?.dispose === 'function'
              ? effortDirectoriesFiber.dispose()
              : (typeof effortDirectoriesFiber === 'function' ? effortDirectoriesFiber() : undefined);
            if (pending && typeof pending.catch === 'function') pending.catch(() => {});
          } catch { /* ignore */ }
          effortDirectoriesFiber = null;
          try { unbindEffortDirectories(); } catch { /* ignore */ }
          unbindEffortDirectories = () => {};
          effortSessionSelectable = () => true;
          updateFeatureState({ enableTray: true, enableProjectTint: true, enableCtrlExplorer: true, enableSessionPrompt: true, enableEffortSlider: true });
        });
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'better-experience-finished',
          order: 30,
        }, FinishedTray));

        // One-click DSH restart, visible in every main conversation header.
        const staleRestartStyle = document.getElementById(RESTART_STYLE_ID);
        if (staleRestartStyle) staleRestartStyle.remove();
        const restartStyle = document.createElement('style');
        restartStyle.id = RESTART_STYLE_ID;
        restartStyle.textContent = RESTART_CSS;
        document.head.appendChild(restartStyle);
        ctx.effect(() => () => restartStyle.remove());
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'better-experience-restart-dsh',
          order: 20,
        }, RestartDshButton));

        // Per-session prompt editor button at the right end of the composer.
        // Style is owned by this plugin instance and removed on unload.
        const stalePromptStyle = document.getElementById(PROMPT_STYLE_ID);
        if (stalePromptStyle) stalePromptStyle.remove();
        const promptStyle = document.createElement('style');
        promptStyle.id = PROMPT_STYLE_ID;
        promptStyle.textContent = PROMPT_CSS;
        document.head.appendChild(promptStyle);
        ctx.effect(() => () => promptStyle.remove());

        // Tint project (workspace) rows so they read as group headers rather
        // than session rows. The switch flips a root attribute live.
        const staleProjectTintStyle = document.getElementById(PROJECT_TINT_STYLE_ID);
        if (staleProjectTintStyle) staleProjectTintStyle.remove();
        const projectTintStyle = document.createElement('style');
        projectTintStyle.id = PROJECT_TINT_STYLE_ID;
        projectTintStyle.textContent = PROJECT_TINT_CSS;
        document.head.appendChild(projectTintStyle);
        featureListeners.add(applyProjectTint);
        applyProjectTint();
        ctx.effect(() => () => {
          featureListeners.delete(applyProjectTint);
          projectTintStyle.remove();
          if (document.documentElement) document.documentElement.removeAttribute(PROJECT_TINT_ATTR);
        });

        // Reasoning-effort slider: mounted in the model popup root menu before
        // the agent-team row (order -10). CSS widens the menu and hides only
        // the native effort row while this component is rendered.
        const staleEffortStyle = document.getElementById(EFFORT_SLIDER_STYLE_ID);
        if (staleEffortStyle) staleEffortStyle.remove();
        const effortStyle = document.createElement('style');
        effortStyle.id = EFFORT_SLIDER_STYLE_ID;
        effortStyle.textContent = EFFORT_SLIDER_CSS;
        document.head.appendChild(effortStyle);
        ctx.effect(() => () => {
          effortStyle.remove();
          effortSessionSelectable = () => true;
        });
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register(
          { name: 'conversation.input.model.options', id: 'better-experience-effort-slider', order: -10 },
          EffortSliderSlot,
        ));
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
          { name: 'conversation.input.right', id: 'better-experience-session-prompt', order: 4, label: () => '当前会话提示词' },
          SessionPrompt,
        ));

        // /btw side questions and temporary chat, integrated from iluluyu-dsh-btw.
        // The btw entry is shipped as a sibling chunk of this bundle and runs on
        // this same plugin context, so its cleanup follows this plugin's lifetime.
        if (typeof require === 'function' && typeof require.async === 'function') {
          Promise.resolve().then(() => require.async('./client.btw.js')).then((mod) => {
            const target = mod && typeof mod.apply === 'function' ? mod : (mod && mod.default);
            if (target && typeof target.apply === 'function') target.apply(ctx);
          }).catch((error) => {
            if (typeof console !== 'undefined' && console.error) console.error('[better-experience] /btw chunk failed to load', error);
          });
        }

        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          const onExplorerClick = (event) => {
            try { handleExplorerClick(event); } catch { /* never disturb the chat link itself */ }
          };
          const handleExplorerClick = (event) => {
            if (!featureState.enableCtrlExplorer) return;
            if (!event || !event.ctrlKey || event.altKey || event.shiftKey) return;
            if (typeof event.button === 'number' && event.button !== 0) return;
            const target = event.target;
            if (!target || typeof target.closest !== 'function') return;
            const button = target.closest('button');
            if (!button) return;
            const className = typeof button.className === 'string' ? button.className : '';
            if (!EXPLORER_LINK_CLASS.test(className)) return;
            const title = typeof button.getAttribute === 'function' ? button.getAttribute('title') : null;
            const path = resolveLocalPath(title);
            if (!path) return;
            const desktopFiles = findDesktopFiles(ctx);
            if (!desktopFiles) return;
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            const request = looksLikeDirectory(path) ? { path } : { path, action: 'reveal' };
            try {
              const pending = desktopFiles.open(request);
              if (pending && typeof pending.catch === 'function') pending.catch(() => {});
            } catch {
              // Explorer hand-off is best effort; the link keeps its normal preview action next time.
            }
          };
          window.addEventListener('click', onExplorerClick, true);
          ctx.effect(() => () => window.removeEventListener('click', onExplorerClick, true));
        }
      },
    };
  },
});
