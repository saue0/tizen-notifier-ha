/* Tizen Notifier panel: message generator, JSON payload editor and TV preview. */
const PANEL_STATIC = '/tizen_notifier_static';
const SCREEN_W = 1920;
const SCREEN_H = 1080;

// ---- colors / small helpers ------------------------------------------------

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function parseColor(value, fallback = 'transparent') {
  if (value === null || value === undefined) return fallback;
  if (Array.isArray(value)) {
    const v = value.map(Number);
    if (v.slice(0, 3).some((x) => x > 1)) {
      const a = v.length > 3 ? (v[3] > 1 ? v[3] : v[3] * 255) / 255 : 1;
      return `rgba(${Math.round(v[0])},${Math.round(v[1])},${Math.round(v[2])},${a})`;
    }
    const a = v.length > 3 ? v[3] : 1;
    return `rgba(${Math.round(v[0] * 255)},${Math.round(v[1] * 255)},${Math.round(v[2] * 255)},${a})`;
  }
  const names = {
    white: '#ffffff', black: '#000000', red: '#ff0000', green: '#00ff00',
    blue: '#0000ff', yellow: '#ffff00', transparent: '#00000000',
  };
  let s = String(value).trim().toLowerCase();
  s = names[s] || s;
  if (!s.startsWith('#')) return fallback;
  s = s.slice(1);
  if (s.length === 3 || s.length === 4) s = s.split('').map((c) => c + c).join('');
  if (s.length === 6) s += 'ff';
  if (s.length !== 8) return fallback;
  const r = parseInt(s.slice(0, 2), 16);
  const g = parseInt(s.slice(2, 4), 16);
  const b = parseInt(s.slice(4, 6), 16);
  const a = parseInt(s.slice(6, 8), 16) / 255;
  if ([r, g, b, a].some((x) => Number.isNaN(x))) return fallback;
  return `rgba(${r},${g},${b},${a})`;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function markupToHtml(text) {
  let html = escapeHtml(text);
  html = html.replace(/&lt;color value=(['"])(.*?)\1\s*&gt;/gi, (_, _q, color) =>
    `<span style="color:${parseColor(color, 'inherit')}">`);
  html = html.replace(/&lt;\/color\s*&gt;/gi, '</span>');
  return html.replace(/\n/g, '<br>').replace(/\r?\n/g, '<br>');
}

function fontPx(node) {
  if (node.pixel_size !== undefined && node.pixel_size !== null) return num(node.pixel_size, 26);
  return num(node.size, 20) * 1.333;
}

function gradientCss(gradient) {
  if (!gradient || !Array.isArray(gradient.colors) || gradient.colors.length < 2) return null;
  const colors = gradient.colors;
  const stops = Array.isArray(gradient.stops) ? gradient.stops : null;
  const parts = colors.map((c, i) => {
    const stop = stops && stops[i] !== undefined
      ? `${(num(stops[i], 0) * 100).toFixed(1)}%`
      : `${(i / (colors.length - 1) * 100).toFixed(1)}%`;
    return `${parseColor(c, 'transparent')} ${stop}`;
  });
  return `linear-gradient(${90 + num(gradient.angle, 90)}deg, ${parts.join(', ')})`;
}

function scaleFrom(node) {
  if (node.scale === undefined || node.scale === null) return [1, 1];
  if (Array.isArray(node.scale)) return [num(node.scale[0], 1), num(node.scale[1], 1)];
  return [num(node.scale, 1), num(node.scale, 1)];
}

function mapHAlign(value) {
  if (typeof value === 'number') return value === 1 ? 'center' : value >= 2 ? 'right' : 'left';
  const s = String(value || '').toLowerCase();
  if (s.includes('center')) return 'center';
  if (s.includes('end') || s.includes('right')) return 'right';
  return 'left';
}

function mapVAlign(value) {
  if (typeof value === 'number') return value === 1 ? 'center' : value >= 2 ? 'bottom' : 'top';
  const s = String(value || '').toLowerCase();
  if (s.includes('center') || s.includes('middle')) return 'center';
  if (s.includes('bottom') || s.includes('end')) return 'bottom';
  return 'top';
}

function nuiToNode(node) {
  const rawType = String(node.type || 'box');
  if (!rawType.startsWith('nui:')) return node;
  const cls = rawType.slice(4);
  const props = (node.props && typeof node.props === 'object') ? node.props : {};
  const out = { ...node };
  const textValue = props.Text !== undefined ? props.Text : props.LabelText;
  if (textValue !== undefined || /TextLabel|Label|TextField/i.test(cls)) {
    out.type = 'text';
    out.text = textValue !== undefined ? String(textValue) : '';
    if (props.PointSize !== undefined) out.size = props.PointSize;
    if (props.PixelSize !== undefined) out.pixel_size = props.PixelSize;
    if (props.TextColor !== undefined) out.color = props.TextColor;
    if (props.FontFamily !== undefined) out.font = props.FontFamily;
    if (props.EnableMarkup !== undefined) out.markup = Boolean(props.EnableMarkup);
    if (props.MultiLine !== undefined) out.multiline = Boolean(props.MultiLine);
    if (props.Ellipsis !== undefined) out.ellipsis = Boolean(props.Ellipsis);
    if (props.HorizontalAlignment !== undefined) out.align = mapHAlign(props.HorizontalAlignment);
    if (props.VerticalAlignment !== undefined) out.valign = mapVAlign(props.VerticalAlignment);
  } else if (/ImageView/i.test(cls) || props.ResourceUrl !== undefined) {
    out.type = 'image';
    out.src = props.ResourceUrl || props.ImageUrl || '';
    if (props.BackgroundColor !== undefined) out.bg = props.BackgroundColor;
  } else {
    out.type = 'box';
  }
  return out;
}

// ---- lottie loader ---------------------------------------------------------

let lottiePromise = null;

function ensureLottie() {
  if (window.lottie) return Promise.resolve(window.lottie);
  if (!lottiePromise) {
    lottiePromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${PANEL_STATIC}/lottie.min.js`;
      script.onload = () => resolve(window.lottie);
      script.onerror = () => {
        lottiePromise = null;
        reject(new Error('lottie.js introuvable'));
      };
      document.head.appendChild(script);
    });
  }
  return lottiePromise;
}

// ---- animations ------------------------------------------------------------

const EASINGS = {
  linear: 'linear',
  easein: 'ease-in',
  easeout: 'ease-out',
  easeinout: 'ease-in-out',
  easeinsquare: 'cubic-bezier(0.11, 0, 0.5, 0)',
  easeoutsquare: 'cubic-bezier(0.5, 1, 0.89, 1)',
  easeinsine: 'cubic-bezier(0.12, 0, 0.39, 0)',
  easeoutsine: 'cubic-bezier(0.61, 1, 0.88, 1)',
  easeinoutsine: 'ease-in-out',
  bounce: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  sin: 'ease-in-out',
  easeoutback: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  reverse: 'linear',
};

function normalizeEase(name) {
  const key = String(name || '').toLowerCase().replace(/[-_ ]/g, '');
  return EASINGS[key] || 'ease-in-out';
}

function applyAnimations(el, node, ctx) {
  if (!Array.isArray(node.animate)) return;
  const baseScale = scaleFrom(node);

  for (const a of node.animate) {
    if (!a || typeof a !== 'object') continue;
    const key = String(a.prop || '').toLowerCase();
    let cssProp = null;
    let convert = (v) => String(v);

    if (key === 'opacity') {
      cssProp = 'opacity';
      convert = (v) => String(clamp(num(v, 1), 0, 1));
    } else if (key === 'x' || key === 'positionx') {
      cssProp = 'left';
      convert = (v) => `${num(v, 0)}px`;
    } else if (key === 'y' || key === 'positiony') {
      cssProp = 'top';
      convert = (v) => `${num(v, 0)}px`;
    } else if (key === 'w' || key === 'sizewidth') {
      cssProp = 'width';
      convert = (v) => `${Math.max(1, num(v, 1))}px`;
    } else if (key === 'h' || key === 'sizeheight') {
      cssProp = 'height';
      convert = (v) => `${Math.max(1, num(v, 1))}px`;
    } else if (key === 'scale' || key === 'scalex' || key === 'scaley') {
      cssProp = 'transform';
      convert = (v) => {
        const val = num(v, 1);
        const axis = key === 'scalex' ? [val, 1] : key === 'scaley' ? [1, val] : [val, val];
        return `scale(${baseScale[0] * axis[0]}, ${baseScale[1] * axis[1]})`;
      };
    } else if (key === 'color' || key === 'textcolor') {
      cssProp = 'color';
      convert = (v) => parseColor(v, '#ffffff');
    } else if (key === 'bg' || key === 'backgroundcolor') {
      cssProp = 'backgroundColor';
      convert = (v) => parseColor(v, 'transparent');
    }
    if (!cssProp) continue;

    const currentValue = () => {
      if (cssProp === 'opacity') return el.style.opacity || '1';
      if (cssProp === 'transform') return el.style.transform || `scale(${baseScale[0]}, ${baseScale[1]})`;
      if (cssProp === 'color') return el.style.color || '#ffffff';
      if (cssProp === 'backgroundColor') return el.style.backgroundColor || 'transparent';
      return el.style[cssProp] || convert(0);
    };

    let frames;
    if (Array.isArray(a.keyframes) && a.keyframes.length > 0) {
      frames = a.keyframes.map((frame) => {
        const progress = clamp(num(Array.isArray(frame) ? frame[0] : 0, 0), 0, 1);
        const value = Array.isArray(frame) ? frame[1] : frame;
        return { offset: progress, [cssProp]: convert(value) };
      });
      frames.sort((p, q) => p.offset - q.offset);
    } else {
      const from = a.from !== undefined ? convert(a.from) : currentValue();
      const to = a.to !== undefined ? convert(a.to) : currentValue();
      frames = [
        { offset: 0, [cssProp]: from },
        { offset: 1, [cssProp]: to },
      ];
    }

    let easing = normalizeEase(a.ease);
    if (String(a.ease || '').toLowerCase() === 'reverse') {
      frames = frames
        .map((f) => ({ ...f, offset: 1 - f.offset }))
        .sort((p, q) => p.offset - q.offset);
      easing = 'linear';
    }

    const ms = Math.max(1, num(a.ms, 1000));
    const delay = Math.max(0, num(a.delay, 0));
    let iterations = 1;
    if (a.loop === true) iterations = Infinity;
    else if (typeof a.loop === 'number' && a.loop > 1) iterations = a.loop;

    try {
      const animation = el.animate(frames, {
        duration: ms, delay, iterations, easing, fill: 'both',
      });
      ctx.animations.push(animation);
    } catch (err) {
      console.error('animate failed', err);
    }
  }
}

// ---- node rendering --------------------------------------------------------

function buildNode(rawNode, msg, parentW, parentH, ctx) {
  if (!rawNode || typeof rawNode !== 'object' || rawNode.visible === false) return null;
  const node = nuiToNode(rawNode);

  const type = String(node.type || 'box');
  const x = num(node.x, 0);
  const y = num(node.y, 0);
  const w = Math.max(1, num(node.w, parentW - x));
  const hasH = node.h !== undefined && node.h !== null;
  const h = hasH
    ? Math.max(1, num(node.h, parentH - y))
    : type === 'text' ? null : Math.max(1, parentH - y);

  const el = document.createElement('div');
  el.className = 'node';

  if (node.bg !== undefined && node.bg !== null) {
    el.style.backgroundColor = parseColor(node.bg, 'transparent');
  }
  const gradient = gradientCss(node.gradient);
  if (gradient) el.style.backgroundImage = gradient;
  if (node.radius !== undefined && node.radius !== null) {
    el.style.borderRadius = `${num(node.radius, 0)}px`;
  }
  if (node.opacity !== undefined && node.opacity !== null) {
    el.style.opacity = String(clamp(num(node.opacity, 1), 0, 1));
  }
  if (node.shadow && typeof node.shadow === 'object') {
    const s = node.shadow;
    el.style.boxShadow = `${num(s.x, 0)}px ${num(s.y, 6)}px ${num(s.blur, 20)}px ${num(s.spread, 0)}px ${parseColor(s.color, 'rgba(0,0,0,0.67)')}`;
  }
  if (node.scale !== undefined && node.scale !== null) {
    const sc = scaleFrom(node);
    el.style.transform = `scale(${sc[0]}, ${sc[1]})`;
  }

  if (node.props && typeof node.props === 'object') {
    const p = node.props;
    if (p.BorderlineWidth !== undefined) {
      const bw = num(p.BorderlineWidth, 0);
      if (bw > 0) el.style.border = `${bw}px solid ${parseColor(p.BorderlineColor, '#ffffff')}`;
    }
    if (p.BackgroundColor !== undefined && (node.bg === undefined || node.bg === null) && !gradient) {
      el.style.backgroundColor = parseColor(p.BackgroundColor, 'transparent');
    }
    if (p.CornerRadius !== undefined && (node.radius === undefined || node.radius === null)) {
      el.style.borderRadius = `${num(p.CornerRadius, 0)}px`;
    }
  }

  if (type === 'text') {
    el.classList.add('text-node');
    const px = fontPx(node);
    el.style.fontSize = `${px}px`;
    el.style.color = parseColor(node.color, '#ffffff');
    if (node.bold) el.style.fontWeight = '700';
    else if (node.weight && ['medium', 'semibold', 'demibold', 'bold', 'light'].includes(String(node.weight).toLowerCase())) {
      const weight = String(node.weight).toLowerCase();
      el.style.fontWeight = weight === 'bold' ? '700' : weight === 'light' ? '300' : '600';
    }
    if (node.font) el.style.fontFamily = `"${String(node.font)}", "Segoe UI", sans-serif`;

    const inner = document.createElement('div');
    inner.className = 'text-inner';
    const raw = node.text !== undefined && node.text !== null ? String(node.text) : '';
    if (node.markup) inner.innerHTML = markupToHtml(raw);
    else inner.textContent = raw;

    const align = String(node.align || 'left');
    inner.style.textAlign = align === 'center' ? 'center' : (align === 'right' || align === 'end') ? 'right' : 'left';

    let lineHeightFactor = 1.25;
    if (node.line_spacing !== undefined && node.line_spacing !== null) {
      lineHeightFactor = 1.25 + num(node.line_spacing, 0) / px;
    }
    inner.style.lineHeight = String(lineHeightFactor);
    const lineHeightPx = px * lineHeightFactor;

    if (node.multiline) {
      inner.style.whiteSpace = 'pre-wrap';
      inner.style.wordBreak = 'break-word';
      if (hasH && node.ellipsis !== false) {
        const lines = Math.max(1, Math.floor(h / lineHeightPx));
        inner.style.display = '-webkit-box';
        inner.style.webkitBoxOrient = 'vertical';
        inner.style.webkitLineClamp = String(lines);
        inner.style.overflow = 'hidden';
      }
    } else {
      inner.style.whiteSpace = 'nowrap';
      inner.style.overflow = 'hidden';
      inner.style.textOverflow = node.ellipsis === false ? 'clip' : 'ellipsis';
    }

    if (node.text_shadow && typeof node.text_shadow === 'object') {
      const ts = node.text_shadow;
      inner.style.textShadow = `${num(ts.x, 2)}px ${num(ts.y, 2)}px ${num(ts.blur, 2)}px ${parseColor(ts.color, '#000000')}`;
    }
    if (node.outline && typeof node.outline === 'object') {
      const width = num(node.outline.width, 0);
      if (width > 0) {
        inner.style.setProperty('-webkit-text-stroke', `${width}px ${parseColor(node.outline.color, '#000000')}`);
        inner.style.paintOrder = 'stroke fill';
      }
    }

    el.appendChild(inner);

    if (hasH) {
      const valign = String(node.valign || 'top');
      el.style.justifyContent = valign === 'center' || valign === 'middle'
        ? 'center' : valign === 'bottom' ? 'flex-end' : 'flex-start';
    }
  } else if (type === 'image' || type === 'gif') {
    const src = node.src !== undefined && node.src !== null ? String(node.src) : '';
    if (src) {
      const img = document.createElement('img');
      img.className = 'media';
      img.alt = '';
      img.src = src;
      const fit = String(node.fit || 'contain');
      img.style.objectFit = (fit === 'cover' || fit === 'fill' || fit === 'none') ? fit : 'contain';
      img.addEventListener('error', () => {
        img.remove();
        const fallback = document.createElement('div');
        fallback.textContent = 'image introuvable';
        fallback.style.cssText = 'padding:8px;font-size:18px;color:#ddd;background:rgba(60,60,70,.8);width:100%;height:100%;';
        el.appendChild(fallback);
      });
      el.appendChild(img);
    }
  } else if (type === 'lottie') {
    const holder = document.createElement('div');
    holder.style.cssText = 'width:100%;height:100%;';
    el.appendChild(holder);
    const src = node.src !== undefined && node.src !== null ? String(node.src) : '';
    const loop = !(node.loop === 0 || node.loop === false);
    const run = (animationData) => {
      if (!holder.isConnected) return;
      try {
        const animation = window.lottie.loadAnimation({
          container: holder,
          renderer: 'svg',
          loop,
          autoplay: true,
          animationData,
        });
        ctx.lotties.push(animation);
      } catch (err) {
        console.error('lottie failed', err);
        holder.textContent = 'lottie illisible';
      }
    };
    if (src.startsWith('data:')) {
      try {
        const comma = src.indexOf(',');
        const meta = src.slice(5, comma);
        const data = src.slice(comma + 1);
        let text;
        if (/;base64/i.test(meta)) {
          const bin = atob(data);
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          text = new TextDecoder().decode(bytes);
        } else {
          text = decodeURIComponent(data);
        }
        const animationData = JSON.parse(text);
        if (window.lottie) run(animationData);
        else ensureLottie().then(() => run(animationData)).catch(() => { holder.textContent = 'lottie.js non chargé'; });
      } catch (err) {
        console.error('lottie decode failed', err);
        holder.textContent = 'lottie illisible';
      }
    } else if (src) {
      fetch(src)
        .then((res) => res.json())
        .then((animationData) => ensureLottie().then(() => run(animationData)))
        .catch(() => { holder.textContent = 'lottie introuvable'; });
    }
  } else if (type === 'video') {
    const ph = document.createElement('div');
    ph.textContent = `video${node.src ? ': ' + String(node.src).slice(0, 60) : ''}`;
    ph.style.cssText = 'display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:20px;color:#ddd;background:rgba(40,42,52,.85);';
    el.appendChild(ph);
  } else if (type === 'progress') {
    const track = document.createElement('div');
    track.className = 'progress-track';
    track.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;';
    track.style.backgroundColor = parseColor(node.bg, '#ffffff22');
    if (node.radius !== undefined) track.style.borderRadius = `${num(node.radius, 0)}px`;
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    fill.style.backgroundColor = parseColor(node.color, '#4aa3ff');
    track.appendChild(fill);
    el.appendChild(track);
    const req = msg.request || {};
    const duration = num(req.duration, 10);
    const timeout = clamp(num(req.timeout, 60), 5, 600);
    const ms = node.ms !== undefined && node.ms !== null
      ? num(node.ms, 1000)
      : (duration > 0 ? duration * 1000 : timeout * 1000);
    ctx.progress.push({ fill, ms, reverse: node.reverse === true });
  }

  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${w}px`;
  if (h !== null) el.style.height = `${h}px`;

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const childEl = buildNode(child, msg, w, h !== null ? h : parentH - y, ctx);
      if (childEl) el.appendChild(childEl);
    }
  }

  applyAnimations(el, node, ctx);

  if (node.action !== undefined && node.action !== null && String(node.action).length > 0) {
    el.classList.add('button-node');
    ctx.buttons.push({ el, node, base: captureBase(el), focus: node.focus });
  }

  return el;
}

function captureBase(el) {
  return {
    backgroundColor: el.style.backgroundColor,
    backgroundImage: el.style.backgroundImage,
    borderRadius: el.style.borderRadius,
    transform: el.style.transform,
    opacity: el.style.opacity,
    color: el.style.color,
    left: el.style.left,
    top: el.style.top,
    width: el.style.width,
    height: el.style.height,
  };
}

// ---- custom element --------------------------------------------------------

class TizenNotifierPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._hass = null;
    this._tvs = [];
    this._tvSignature = '';
    this._tvId = '';
    this._mode = 'simple';
    this._soundMode = 'none';
    this._buttons = [
      { label: 'Déverrouiller', id: 'unlock' },
      { label: 'Ignorer', id: 'ignore' },
    ];
    this._renderAnimations = [];
    this._renderLotties = [];
    this._previewButtons = [];
    this._selected = 0;
    this._jsonTimer = null;
    this._built = false;
  }

  connectedCallback() {
    if (this._built) return;
    this.shadowRoot.innerHTML = `${this._styles()}${this._template()}`;
    this._bind();
    this._renderButtons();
    this._fit();
    this._resizeObserver = new ResizeObserver(() => this._fit());
    this._resizeObserver.observe(this._wrap);
    this._built = true;
    this._updateTvs();
    this._onSimpleChange();
  }

  disconnectedCallback() {
    if (this._resizeObserver) this._resizeObserver.disconnect();
    this._cleanupAnimations();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    // Home Assistant sets hass before it appends the element to the DOM.
    if (!this._built) return;
    this._updateTvs();
    if (first) this._onSimpleChange();
  }

  get hass() {
    return this._hass;
  }

  // ---- template -----------------------------------------------------------

  _styles() {
    return `<style>
      :host { display:block; background:#111317; color:#e8ebf1; min-height:100vh; font-family:"Segoe UI",system-ui,sans-serif; font-size:14px; }
      * { box-sizing:border-box; }
      .appbar { height:52px; display:flex; align-items:center; gap:14px; padding:0 18px; background:#0c0e12; border-bottom:1px solid #2c313c; color:#e8ebf1; }
      .home-icon { width:26px; height:26px; border-radius:6px; background:#3b82f6; display:grid; place-items:center; font-weight:700; font-size:13px; color:#fff; }
      .appbar .name { font-weight:600; }
      .appbar .crumb { color:#98a0b0; }
      .layout { display:grid; grid-template-columns:minmax(420px,560px) minmax(0,1fr); gap:18px; padding:18px; max-width:1500px; margin:0 auto; align-items:start; }
      h1 { font-size:20px; margin:0; }
      .editor-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; gap:10px; }
      .editor-head select { width:auto; margin:0; }
      .editor-head select.hidden { display:none; }
      .tv-single { display:none; background:#15181e; border:1px solid #2c313c; border-radius:8px; color:#e8ebf1; padding:8px 12px; font-size:14px; white-space:nowrap; }
      .tv-single.visible { display:inline-block; }
      .card { background:#1b1e25; border:1px solid #2c313c; border-radius:12px; padding:14px 16px; margin-bottom:12px; }
      .card h2 { margin:0 0 12px; font-size:12px; letter-spacing:.08em; text-transform:uppercase; color:#98a0b0; font-weight:600; }
      label.field { display:block; margin-bottom:10px; font-size:12px; color:#98a0b0; }
      label.field:last-child { margin-bottom:0; }
      input[type=text], input[type=number], textarea, select { width:100%; margin-top:4px; background:#15181e; border:1px solid #2c313c; border-radius:8px; color:#e8ebf1; padding:8px 10px; font-size:14px; font-family:inherit; }
      textarea { resize:vertical; min-height:62px; }
      textarea.code { font-family:Consolas,"SFMono-Regular",monospace; font-size:12px; line-height:1.5; min-height:380px; white-space:pre; }
      .row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
      .row-3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:10px; }
      .inline { display:flex; align-items:center; gap:8px; color:#98a0b0; font-size:12px; margin-top:6px; }
      .btn { border:1px solid #2c313c; background:#242934; color:#e8ebf1; border-radius:8px; padding:9px 14px; font-size:13px; cursor:pointer; }
      .btn:hover { background:#2d3340; }
      .btn.primary { background:#3b82f6; border-color:#3b82f6; color:#fff; }
      .btn.primary:hover { background:#2f6fd8; }
      .btn.small { padding:5px 9px; font-size:12px; }
      .btn.ghost { background:transparent; }
      .btn.danger:hover { background:#5b1f24; border-color:#8a2f36; }
      .actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:4px; }
      .button-row { display:grid; grid-template-columns:1fr 1fr auto; gap:8px; align-items:center; margin-bottom:8px; }
      .button-row:last-child { margin-bottom:0; }
      .button-row input { margin-top:0; }
      .tabs { display:flex; gap:6px; margin-bottom:12px; }
      .tab { flex:1; text-align:center; padding:8px 6px; border-radius:8px; border:1px solid #2c313c; background:#15181e; color:#98a0b0; cursor:pointer; font-size:13px; user-select:none; }
      .tab.active { background:#223554; border-color:#3b6cb5; color:#dbeafe; }
      .tab-panel { display:none; }
      .tab-panel.active { display:block; }
      .switch { display:inline-flex; align-items:center; gap:7px; color:#c7cfdd; font-size:13px; padding:7px 10px; border:1px solid #2c313c; border-radius:8px; background:#1b1e25; cursor:pointer; user-select:none; }
      .switch:hover { border-color:#3b6cb5; }
      .switch input { accent-color:#3b82f6; width:16px; height:16px; margin:0; cursor:pointer; }
      .error { color:#fca5a5; font-size:12px; margin-top:8px; white-space:pre-wrap; }
      .status { color:#98a0b0; font-size:12px; margin-left:auto; align-self:center; }
      .preview { position:sticky; top:18px; }
      .preview-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; }
      .device-chip { display:inline-flex; align-items:center; gap:8px; background:#1b1e25; border:1px solid #2c313c; border-radius:999px; padding:5px 12px 5px 6px; font-size:13px; }
      .device-chip .dot { width:22px; height:22px; border-radius:50%; background:#2c3e57; color:#60a5fa; display:grid; place-items:center; font-size:11px; }
      .tv-wrap { position:relative; width:100%; aspect-ratio:16/9; border-radius:12px; overflow:hidden; border:1px solid #2c313c; background:#05060a; }
      .tv-art { position:absolute; inset:0; background:radial-gradient(circle at 72% 40%, #e6c878 0, #e6c878 14%, transparent 15%), linear-gradient(160deg, #b4966e 0%, #8a7560 45%, #464b66 100%); }
      .tv-art::after { content:""; position:absolute; left:8%; top:58%; width:32%; height:38%; background:#465a78; }
      .tv-screen { position:absolute; left:0; top:0; width:1920px; height:1080px; transform-origin:0 0; outline:none; }
      .tv-caption { margin-top:10px; color:#98a0b0; font-size:12px; display:flex; justify-content:space-between; gap:12px; }
      .payload { margin-top:14px; background:#1b1e25; border:1px solid #2c313c; border-radius:12px; padding:12px 14px; }
      .payload h2 { margin:0 0 8px; font-size:12px; text-transform:uppercase; letter-spacing:.08em; color:#98a0b0; }
      .payload pre { margin:0; font-size:12px; line-height:1.5; color:#b9c3d6; white-space:pre-wrap; word-break:break-word; max-height:190px; overflow:auto; font-family:Consolas,"SFMono-Regular",monospace; }
      .message-window { position:absolute; overflow:hidden; }
      .node { position:absolute; box-sizing:border-box; overflow:hidden; display:flex; flex-direction:column; justify-content:flex-start; align-items:stretch; }
      .node.text-node { font-family:Roboto,"Segoe UI",sans-serif; line-height:1.25; }
      .node.text-node .text-inner { width:100%; }
      .button-node { cursor:pointer; }
      .media { display:block; width:100%; height:100%; }
      .progress-track { position:absolute; overflow:hidden; }
      .progress-fill { height:100%; width:100%; }
      @media (max-width:1050px) { .layout { grid-template-columns:1fr; } .preview { position:static; } }
    </style>`;
  }

  _template() {
    return `
    <header class="appbar">
      <div class="home-icon">HA</div>
      <span class="name">Home Assistant</span>
      <span class="crumb">/ Tizen Notifier</span>
    </header>
    <div class="layout">
      <main>
        <div class="editor-head">
          <h1>Nouveau message</h1>
          <select id="tv" title="TV cible"><option value="">Aucune TV</option></select>
          <span id="tv-single" class="tv-single" title="TV cible"></span>
        </div>
        <div class="tabs" id="mode-tabs">
          <div class="tab active" data-mode="simple">Formulaire</div>
          <div class="tab" data-mode="json">JSON / payload</div>
        </div>
        <div id="simple-panel" class="tab-panel active">
          <section class="card">
            <h2>Cible et fenêtre</h2>
            <div class="row">
              <label class="field">Niveau
                <select id="level">
                  <option value="base">Normal</option>
                  <option value="medium">Moyen</option>
                  <option value="high">Élevé</option>
                  <option value="top">Au-dessus de tout</option>
                </select>
              </label>
              <label class="field">Position
                <select id="anchor">
                  <option value="top-right">Haut droite</option>
                  <option value="top-left">Haut gauche</option>
                  <option value="top">Haut centre</option>
                  <option value="center">Centre</option>
                  <option value="bottom-right">Bas droite</option>
                  <option value="bottom-left">Bas gauche</option>
                </select>
              </label>
            </div>
            <div class="row">
              <label class="field">Durée (s)
                <input id="duration" type="number" value="20" min="0">
              </label>
              <label class="field">Largeur (px)
                <input id="width" type="number" value="900" min="200" max="1920">
              </label>
            </div>
          </section>
          <section class="card">
            <h2>Contenu</h2>
            <label class="field">Titre
              <input id="title" type="text" value="Porte d'entrée">
            </label>
            <label class="field">Message
              <textarea id="message">Quelqu'un sonne à la porte.</textarea>
            </label>
            <label class="field">Image (entité caméra, /local/... ou URL)
              <input id="image" type="text" placeholder="camera.portail">
            </label>
            <div class="inline">
              <input type="checkbox" id="markup"><label for="markup">Autoriser le balisage dans le texte</label>
            </div>
          </section>
          <section class="card">
            <h2>Boutons</h2>
            <div id="button-rows"></div>
            <div class="actions">
              <button class="btn small ghost" id="add-button" type="button">+ Ajouter un bouton</button>
            </div>
          </section>
          <section class="card">
            <h2>Son</h2>
            <div class="tabs" id="sound-tabs">
              <div class="tab active" data-tab="none">Aucun</div>
              <div class="tab" data-tab="file">Fichier</div>
              <div class="tab" data-tab="tts">Voix (TTS)</div>
            </div>
            <div class="tab-panel active" data-panel="none">
              <p style="margin:0;color:#98a0b0;">Aucun son joué.</p>
            </div>
            <div class="tab-panel" data-panel="file">
              <label class="field">URL ou /local/...
                <input id="sound-file" type="text" placeholder="/local/ding.mp3">
              </label>
            </div>
            <div class="tab-panel" data-panel="tts">
              <label class="field">Texte à dire
                <input id="tts-text" type="text" value="Quelqu'un sonne à la porte d'entrée.">
              </label>
              <div class="row">
                <label class="field">Voix TTS
                  <select id="tts-engine">
                    <option value="">Voix par défaut</option>
                    <option value="tts.piper">tts.piper</option>
                    <option value="tts.google_translate_fr_fr">tts.google_translate_fr_fr</option>
                  </select>
                </label>
                <label class="field">Langue
                  <input id="tts-language" type="text" value="fr_FR">
                </label>
              </div>
            </div>
            <div class="row" style="margin-top:10px;">
              <label class="field">Volume (0–1)
                <input id="volume" type="number" value="0.35" min="0" max="1" step="0.05">
              </label>
            </div>
          </section>
        </div>
        <div id="json-panel" class="tab-panel">
          <section class="card">
            <h2>Requête /notify complète (JSON)</h2>
            <textarea id="json" class="code" spellcheck="false" placeholder='{"w": 900, "h": 240, "anchor": "top-right", "root": { "type": "box", "bg": "#0d0d12f0", "radius": 28, "children": [] }}'></textarea>
            <div class="actions" style="margin-top:10px;">
              <button class="btn small" id="load-example" type="button">Charger l'exemple complet</button>
              <button class="btn small" id="from-form" type="button">Copier depuis le formulaire</button>
              <button class="btn small ghost" id="format-json" type="button">Formater</button>
            </div>
            <div class="error" id="json-error"></div>
          </section>
        </div>
        <div class="actions">
          <button class="btn primary" type="button" id="send">Envoyer sur la TV</button>
          <button class="btn ghost" type="button" id="reset">Réinitialiser</button>
          <label class="switch" title="Si l'application Tizen Notifier est fermée sur la TV, la lancer avant d'envoyer le message.">
            <input type="checkbox" id="ensure" checked>
            <span>Lancer l'app si elle est fermée</span>
          </label>
          <span class="status" id="status"></span>
        </div>
      </main>
      <aside class="preview">
        <div class="preview-head">
          <h1 style="font-size:17px;">Aperçu</h1>
          <span class="device-chip"><span class="dot">TV</span><span id="chip-tv">-</span></span>
        </div>
        <div class="tv-wrap" id="tv-wrap">
          <div class="tv-art"></div>
          <div class="tv-screen" id="stage" tabindex="0">
            <div id="screen"></div>
          </div>
        </div>
        <div class="tv-caption">
          <span>1920 × 1080 · flèches = boutons</span>
          <span id="preview-note"></span>
        </div>
        <div class="payload">
          <h2>Requête /notify</h2>
          <pre id="payload"></pre>
        </div>
      </aside>
    </div>`;
  }

  // ---- bindings -----------------------------------------------------------

  _bind() {
    const root = this.shadowRoot;
    const $ = (id) => root.getElementById(id);
    this._wrap = $('tv-wrap');
    this._stage = $('stage');
    this._screen = $('screen');
    this._payloadEl = $('payload');
    this._jsonEl = $('json');
    this._jsonError = $('json-error');
    this._statusEl = $('status');
    this._tvSelect = $('tv');
    this._tvSingle = $('tv-single');

    this._tvSelect.addEventListener('change', () => {
      this._tvId = this._tvSelect.value;
      this._updateChip();
    });

    root.getElementById('mode-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('.tab');
      if (!tab) return;
      this._mode = tab.dataset.mode;
      root.querySelectorAll('#mode-tabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
      $('simple-panel').classList.toggle('active', this._mode === 'simple');
      $('json-panel').classList.toggle('active', this._mode === 'json');
      if (this._mode === 'json' && !this._jsonEl.value.trim()) {
        this._jsonEl.value = JSON.stringify(this._buildSimplePayload(), null, 2);
        this._renderJson();
      } else if (this._mode === 'json') {
        this._renderJson();
      } else {
        this._onSimpleChange();
      }
    });

    root.getElementById('sound-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('.tab');
      if (!tab) return;
      this._soundMode = tab.dataset.tab;
      root.querySelectorAll('#sound-tabs .tab').forEach((t) => t.classList.toggle('active', t === tab));
      root.querySelectorAll('[data-panel]').forEach((p) =>
        p.classList.toggle('active', p.dataset.panel === this._soundMode));
      this._onSimpleChange();
    });

    const simpleIds = ['title', 'message', 'image', 'anchor', 'duration', 'width', 'level', 'markup',
      'volume', 'tts-text', 'tts-engine', 'tts-language', 'sound-file'];
    simpleIds.forEach((id) => {
      $(id).addEventListener('input', () => this._onSimpleChange());
      $(id).addEventListener('change', () => this._onSimpleChange());
    });

    root.getElementById('add-button').addEventListener('click', () => {
      this._buttons.push({ label: 'Nouveau bouton', id: 'action_' + (this._buttons.length + 1) });
      this._renderButtons();
      this._onSimpleChange();
    });

    $('load-example').addEventListener('click', async () => {
      try {
        const res = await fetch(`${PANEL_STATIC}/example-all.json`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        this._jsonEl.value = JSON.stringify(data, null, 2);
        this._renderJson();
      } catch (err) {
        this._jsonError.textContent = `Exemple introuvable : ${err.message || err}`;
      }
    });

    $('from-form').addEventListener('click', () => {
      this._jsonEl.value = JSON.stringify(this._buildSimplePayload(), null, 2);
      this._renderJson();
    });

    $('format-json').addEventListener('click', () => {
      try {
        const data = JSON.parse(this._jsonEl.value);
        this._jsonEl.value = JSON.stringify(data, null, 2);
        this._renderJson();
      } catch (err) {
        this._jsonError.textContent = `JSON invalide : ${err.message}`;
      }
    });

    this._jsonEl.addEventListener('input', () => {
      clearTimeout(this._jsonTimer);
      this._jsonTimer = setTimeout(() => this._renderJson(), 350);
    });

    $('send').addEventListener('click', () => this._send());
    $('reset').addEventListener('click', () => this._reset());

    this._stage.addEventListener('click', (event) => {
      const target = event.target.closest('.button-node');
      if (!target) return;
      const index = this._previewButtons.findIndex((entry) => entry.el === target);
      if (index >= 0) {
        this._selected = index;
        this._applyFocus();
      }
    });

    this._stage.addEventListener('keydown', (event) => {
      if (!this._previewButtons.length) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        this._selected = (this._selected + 1) % this._previewButtons.length;
        this._applyFocus();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        this._selected = (this._selected - 1 + this._previewButtons.length) % this._previewButtons.length;
        this._applyFocus();
      }
    });
  }

  _reset() {
    const root = this.shadowRoot;
    const $ = (id) => root.getElementById(id);
    $('title').value = "Porte d'entrée";
    $('message').value = "Quelqu'un sonne à la porte.";
    $('image').value = '';
    $('anchor').value = 'top-right';
    $('duration').value = 20;
    $('width').value = 900;
    $('level').value = 'base';
    $('markup').checked = false;
    this._soundMode = 'none';
    this._buttons = [
      { label: 'Déverrouiller', id: 'unlock' },
      { label: 'Ignorer', id: 'ignore' },
    ];
    root.querySelectorAll('#sound-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'none'));
    root.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === 'none'));
    this._renderButtons();
    this._onSimpleChange();
  }

  _renderButtons() {
    const container = this.shadowRoot.getElementById('button-rows');
    container.innerHTML = '';
    this._buttons.forEach((b, index) => {
      const row = document.createElement('div');
      row.className = 'button-row';
      row.innerHTML = `
        <input type="text" value="${escapeHtml(b.label).replace(/"/g, '&quot;')}" placeholder="Libellé" data-k="label" data-i="${index}">
        <input type="text" value="${escapeHtml(b.id).replace(/"/g, '&quot;')}" placeholder="id (callback)" data-k="id" data-i="${index}">
        <button class="btn small danger ghost" type="button" data-remove="${index}">✕</button>
      `;
      container.appendChild(row);
    });
    container.querySelectorAll('input').forEach((input) => {
      input.addEventListener('input', () => {
        this._buttons[Number(input.dataset.i)][input.dataset.k] = input.value;
        this._onSimpleChange();
      });
    });
    container.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._buttons.splice(Number(btn.dataset.remove), 1);
        this._renderButtons();
        this._onSimpleChange();
      });
    });
  }

  // ---- TVs ----------------------------------------------------------------

  _updateTvs() {
    const hass = this._hass;
    if (!this._built || !this._tvSelect || !hass || !hass.states) return;
    const tvs = [];
    for (const [entityId, st] of Object.entries(hass.states)) {
      const a = st.attributes || {};
      if (a.active === undefined || a.allow === undefined || a.capabilities === undefined || a.screen === undefined) continue;
      let name = null;
      try {
        if (hass.entities && hass.devices) {
          const ent = hass.entities[entityId];
          const dev = ent && ent.device_id && hass.devices[ent.device_id];
          if (dev && (dev.name_by_user || dev.name)) name = dev.name_by_user || dev.name;
        }
      } catch (err) { /* ignore */ }
      if (!name) {
        name = String(a.friendly_name || entityId)
          .replace(/\s*(messages actifs|active messages)$/i, '')
          .trim();
      }
      const online = a.error !== 'TV is off' && st.state !== 'unavailable' && st.state !== 'unknown';
      tvs.push({ entity_id: entityId, name, online });
    }
    tvs.sort((a, b) => a.name.localeCompare(b.name));
    const signature = tvs.map((t) => `${t.entity_id}|${t.name}|${t.online}`).join(';');
    if (signature === this._tvSignature) return;
    this._tvSignature = signature;
    this._tvs = tvs;
    if (!tvs.some((t) => t.entity_id === this._tvId)) {
      this._tvId = tvs.length ? tvs[0].entity_id : '';
    }
    const single = tvs.length <= 1;
    this._tvSelect.classList.toggle('hidden', single);
    this._tvSingle.classList.toggle('visible', single);
    if (single) {
      this._tvSingle.textContent = tvs.length
        ? `TV : ${tvs[0].name}${tvs[0].online ? '' : ' (hors ligne)'}`
        : 'Aucune TV configurée';
    }
    this._tvSelect.innerHTML = '';
    if (!single) {
      for (const tv of tvs) {
        const opt = document.createElement('option');
        opt.value = tv.entity_id;
        opt.textContent = `${tv.name}${tv.online ? '' : ' (hors ligne)'}`;
        this._tvSelect.appendChild(opt);
      }
      this._tvSelect.value = this._tvId;
    }
    this._updateChip();
  }

  _updateChip() {
    const tv = this._tvs.find((t) => t.entity_id === this._tvId);
    this.shadowRoot.getElementById('chip-tv').textContent = tv ? tv.name : '-';
  }

  // ---- simple form payload -------------------------------------------------

  _simpleValues() {
    const root = this.shadowRoot;
    const $ = (id) => root.getElementById(id);
    return {
      title: $('title').value,
      message: $('message').value,
      image: $('image').value.trim(),
      anchor: $('anchor').value,
      duration: Number($('duration').value || 0),
      width: clamp(Math.round(Number($('width').value || 900)), 200, 1920),
      level: $('level').value,
      markup: $('markup').checked,
      buttons: this._buttons.map((b) => ({ id: b.id, label: b.label })),
      soundMode: this._soundMode,
      soundFile: $('sound-file').value.trim(),
      ttsText: $('tts-text').value.trim(),
      ttsEngine: $('tts-engine').value,
      ttsLanguage: $('tts-language').value,
      volume: Number($('volume').value || 0),
      ensure: $('ensure').checked,
    };
  }

  _imageUrlForPreview(source) {
    let src = source;
    if (src.startsWith('camera.')) {
      const st = this._hass && this._hass.states ? this._hass.states[src] : null;
      const token = (st && st.attributes && st.attributes.access_token) || '';
      src = `${location.origin}/api/camera_proxy/${src}?token=${token}`;
    } else if (src.startsWith('/')) {
      src = `${location.origin}${src}`;
    }
    return src;
  }

  // Mirror of services.py build_notify_payload, so the preview matches the TV card.
  _buildSimplePayload() {
    const v = this._simpleValues();
    const source = v.image ? this._imageUrlForPreview(v.image) : '';
    const hasImg = source.length > 0;
    const duration = v.duration;
    const width = v.width;
    const cardH = hasImg ? 230 : 200;
    const tx = hasImg ? 370 : 40;
    const tw = width - tx - 40;
    const buttons = v.buttons.filter((b) => String(b.label || '').trim());
    const height = cardH + (buttons.length ? 100 : 0);

    const children = [];
    if (hasImg) {
      children.push({
        type: 'image', src: source, x: 20, y: 20, w: 320, h: cardH - 40, radius: 16, fit: 'cover',
      });
    }
    children.push({
      type: 'text', x: tx, y: 26, w: tw, text: v.title || 'Home Assistant',
      size: 30, bold: true, color: '#73bfff', ellipsis: true,
    });
    children.push({
      type: 'text', name: 'message', x: tx, y: 86, w: tw, h: cardH - 86 - 36,
      text: v.message || '', size: 36, color: '#ffffff',
      multiline: true, ellipsis: true, markup: v.markup,
    });
    if (duration > 0 && !buttons.length) {
      children.push({
        type: 'progress', x: tx, y: cardH - 26, w: tw, h: 8, radius: 4,
        bg: '#ffffff22', color: '#73bfff',
      });
    }
    const count = buttons.length;
    if (count) {
      const bw = Math.floor((width - 80 - 20 * (count - 1)) / count);
      buttons.forEach((button, index) => {
        const label = String(button.label || '');
        const buttonId = String(button.id || label.toLowerCase().replace(/ /g, '_'));
        children.push({
          type: 'box', action: buttonId, x: 40 + index * (bw + 20), y: cardH, w: bw, h: 70,
          radius: 35, bg: '#2a2a33', focus: { bg: '#2f7fd6', scale: 1.06 },
          children: [{
            type: 'text', x: 0, y: 0, w: bw, h: 70, text: label, size: 28,
            color: '#ffffff', align: 'center', valign: 'center',
          }],
        });
      });
    }

    const request = {
      duration,
      w: width,
      h: height,
      anchor: v.anchor,
      level: v.level,
      root: {
        type: 'box',
        bg: '#0d0d12f0',
        radius: 28,
        shadow: { blur: 30, y: 8, color: '#000000c0' },
        children,
      },
    };
    return request;
  }

  _simpleServiceData() {
    const v = this._simpleValues();
    const data = {
      title: v.title,
      message: v.message,
      duration: v.duration,
      anchor: v.anchor,
      w: v.width,
      level: v.level,
      markup: v.markup,
      ensure: v.ensure,
    };
    if (v.image) data.image = v.image;
    if (v.buttons.some((b) => String(b.label || '').trim())) {
      data.buttons = v.buttons
        .filter((b) => String(b.label || '').trim())
        .map((b) => ({ id: b.id || String(b.label).toLowerCase().replace(/ /g, '_'), label: b.label }));
    }
    if (v.soundMode === 'file' && v.soundFile) {
      data.sound = v.soundFile;
      data.volume = clamp(v.volume, 0, 1);
    } else if (v.soundMode === 'tts' && v.ttsText) {
      data.tts = v.ttsText;
      if (v.ttsEngine) data.tts_engine = v.ttsEngine;
      if (v.ttsLanguage) data.tts_language = v.ttsLanguage;
      data.volume = clamp(v.volume, 0, 1);
    }
    return data;
  }

  _onSimpleChange() {
    if (this._mode !== 'simple') return;
    const payload = this._buildSimplePayload();
    this._payloadEl.textContent = JSON.stringify(payload, null, 2);
    this.shadowRoot.getElementById('preview-note').textContent =
      `durée ${payload.duration > 0 ? payload.duration + ' s' : 'sans limite'} · ${payload.w}×${payload.h}`;
    this._renderPreviewTemplates(payload);
  }

  _renderJson() {
    this._payloadEl.textContent = this._jsonEl.value;
    let payload;
    try {
      payload = JSON.parse(this._jsonEl.value);
    } catch (err) {
      this._jsonError.textContent = `JSON invalide : ${err.message}`;
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      this._jsonError.textContent = 'Le JSON doit être un objet /notify.';
      return;
    }
    if (!payload.root || typeof payload.root !== 'object') {
      this._jsonError.textContent = 'Champ "root" manquant.';
      return;
    }
    this._jsonError.textContent = '';
    const w = clamp(num(payload.w, 900), 10, SCREEN_W);
    const h = clamp(num(payload.h, 200), 10, SCREEN_H);
    this.shadowRoot.getElementById('preview-note').textContent =
      `durée ${num(payload.duration, 10) > 0 ? payload.duration + ' s' : 'sans limite'} · ${w}×${h}`;
    this._renderPreviewTemplates(payload);
  }

  // ---- templates -----------------------------------------------------------

  async _renderTemplateText(text) {
    if (typeof text !== 'string' || !(text.includes('{{') || text.includes('{%'))) return text;
    if (!this._hass || !this._hass.callService) return text;
    try {
      const res = await this._hass.callService('tizen_notifier', 'render', { template: text }, undefined, false, true);
      return res && res.text !== undefined ? String(res.text) : text;
    } catch (err) {
      const msg = (err && err.body && err.body.message) || (err && err.message) || String(err);
      return `⚠ ${msg}`;
    }
  }

  async _renderTemplateValue(value) {
    if (typeof value === 'string') return this._renderTemplateText(value);
    if (Array.isArray(value)) {
      const out = [];
      for (const item of value) out.push(await this._renderTemplateValue(item));
      return out;
    }
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, item] of Object.entries(value)) out[key] = await this._renderTemplateValue(item);
      return out;
    }
    return value;
  }

  async _renderPreviewTemplates(payload) {
    const seq = (this._tplSeq = (this._tplSeq || 0) + 1);
    let rendered = payload;
    try {
      rendered = await this._renderTemplateValue(payload);
    } catch (err) {
      rendered = payload;
    }
    if (seq !== this._tplSeq) return;
    this._renderPreview(rendered);
  }

  // ---- preview rendering ---------------------------------------------------

  _fit() {
    if (!this._wrap || !this._stage) return;
    const scale = this._wrap.clientWidth / SCREEN_W;
    this._stage.style.transform = `scale(${scale})`;
  }

  _cleanupAnimations() {
    for (const anim of this._renderAnimations) {
      try { anim.cancel(); } catch (err) { /* ignore */ }
    }
    this._renderAnimations = [];
    for (const lottie of this._renderLotties) {
      try { lottie.destroy(); } catch (err) { /* ignore */ }
    }
    this._renderLotties = [];
  }

  _renderPreview(payload) {
    if (!this._screen) return;
    this._cleanupAnimations();
    this._screen.innerHTML = '';

    const winW = clamp(num(payload.w, 900), 10, SCREEN_W);
    const winH = clamp(num(payload.h, 200), 10, SCREEN_H);
    const marginRaw = payload.margin !== undefined ? payload.margin : 60;
    const mx = Array.isArray(marginRaw) ? num(marginRaw[0], 60) : num(marginRaw, 60);
    const my = Array.isArray(marginRaw) ? num(marginRaw[1], 60) : num(marginRaw, 60);
    const anchor = String(payload.anchor || 'top-right');

    let left;
    if (anchor.endsWith('left')) left = mx;
    else if (anchor.endsWith('right')) left = SCREEN_W - mx - winW;
    else left = (SCREEN_W - winW) / 2;

    let top;
    if (anchor.startsWith('top')) top = my;
    else if (anchor.startsWith('bottom')) top = SCREEN_H - my - winH;
    else top = (SCREEN_H - winH) / 2;

    if (payload.x !== undefined && payload.x !== null) left = num(payload.x, left);
    if (payload.y !== undefined && payload.y !== null) top = num(payload.y, top);

    const levels = { base: 0, medium: 10, high: 20, top: 30 };
    const win = document.createElement('div');
    win.className = 'message-window';
    win.style.left = `${left}px`;
    win.style.top = `${top}px`;
    win.style.width = `${winW}px`;
    win.style.height = `${winH}px`;
    win.style.zIndex = String(levels[String(payload.level || 'base')] ?? 0);

    const ctx = { animations: [], lotties: [], buttons: [], progress: [] };
    this._renderAnimations = ctx.animations;
    this._renderLotties = ctx.lotties;

    const msg = { id: 'preview', request: payload, shownAt: Date.now() };
    if (payload.root && typeof payload.root === 'object') {
      const rootEl = buildNode(payload.root, msg, winW, winH, ctx);
      if (rootEl) win.appendChild(rootEl);
    }
    this._screen.appendChild(win);

    this._previewButtons = ctx.buttons;
    if (ctx.buttons.length === 0) this._selected = -1;
    else if (this._selected < 0 || this._selected >= ctx.buttons.length) this._selected = 0;
    this._applyFocus();

    for (const { fill, ms, reverse } of ctx.progress) {
      if (typeof fill.animate === 'function' && ms > 0) {
        fill.animate(
          [{ width: reverse ? '0%' : '100%' }, { width: reverse ? '100%' : '0%' }],
          { duration: ms, easing: 'linear', fill: 'forwards' },
        );
      }
    }
  }

  _applyFocus() {
    this._previewButtons.forEach((entry, index) => {
      const el = entry.el;
      const base = entry.base;
      el.style.backgroundColor = base.backgroundColor;
      el.style.backgroundImage = base.backgroundImage;
      el.style.borderRadius = base.borderRadius;
      el.style.transform = base.transform;
      el.style.opacity = base.opacity;
      el.style.color = base.color;
      el.style.left = base.left;
      el.style.top = base.top;
      el.style.width = base.width;
      el.style.height = base.height;
      el.classList.toggle('selected', index === this._selected);
      if (index !== this._selected) return;

      const focus = entry.focus;
      if (!focus || typeof focus !== 'object') {
        el.style.transform = 'scale(1.08)';
        return;
      }
      if (focus.bg !== undefined) el.style.backgroundColor = parseColor(focus.bg, 'transparent');
      const focusGradient = gradientCss(focus.gradient);
      if (focusGradient) el.style.backgroundImage = focusGradient;
      if (focus.radius !== undefined) el.style.borderRadius = `${num(focus.radius, 0)}px`;
      if (focus.opacity !== undefined) el.style.opacity = String(clamp(num(focus.opacity, 1), 0, 1));
      if (focus.scale !== undefined) {
        const sc = scaleFrom(focus);
        el.style.transform = `scale(${sc[0]}, ${sc[1]})`;
      }
      if (focus.color !== undefined) el.style.color = parseColor(focus.color, '#ffffff');
      if (focus.x !== undefined) el.style.left = `${num(focus.x, 0)}px`;
      if (focus.y !== undefined) el.style.top = `${num(focus.y, 0)}px`;
      if (focus.w !== undefined) el.style.width = `${Math.max(1, num(focus.w, 1))}px`;
      if (focus.h !== undefined) el.style.height = `${Math.max(1, num(focus.h, 1))}px`;
    });
  }

  // ---- send ----------------------------------------------------------------

  async _send() {
    if (!this._hass) return;
    const tv = this._tvs.find((t) => t.entity_id === this._tvId);
    if (!tv) {
      this._statusEl.textContent = 'Aucune TV configurée';
      return;
    }
    const ensure = this.shadowRoot.getElementById('ensure').checked;
    let data;
    if (this._mode === 'json') {
      let payload;
      try {
        payload = JSON.parse(this._jsonEl.value);
      } catch (err) {
        this._statusEl.textContent = `JSON invalide : ${err.message}`;
        return;
      }
      if (!payload || typeof payload !== 'object' || !payload.root) {
        this._statusEl.textContent = 'Champ "root" manquant';
        return;
      }
      data = { payload, ensure };
    } else {
      data = this._simpleServiceData();
      data.ensure = ensure;
    }
    this._statusEl.textContent = 'Envoi…';
    try {
      await this._hass.callService('tizen_notifier', 'notify', data, { entity_id: tv.entity_id });
      this._statusEl.textContent = `Envoyé à ${tv.name}`;
    } catch (err) {
      this._statusEl.textContent = `Erreur : ${(err && err.message) || err}`;
    }
  }
}

if (!customElements.get('tizen-notifier-panel')) {
  customElements.define('tizen-notifier-panel', TizenNotifierPanel);
}
