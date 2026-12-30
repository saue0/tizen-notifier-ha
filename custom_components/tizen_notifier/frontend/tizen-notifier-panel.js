/* Tizen Notifier panel: message generator, JSON payload editor and TV preview. */
const PANEL_STATIC = '/tizen_notifier_static';
const PANEL_STORE_KEY = 'tizen-notifier-panel-v1';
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
  return html.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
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

// ---- node editor definitions ----------------------------------------------

// Each entry: label, default values (make(width)) and form fields.
// Field types: text, number, textarea, select, checkbox, json. `local` fields are
// only used to build another property (gradient, nui class, props).
const NODE_TYPES = {
  text: {
    label: 'Texte',
    make: (width) => ({
      x: 40, w: Math.max(200, width - 80), text: 'Nouveau texte', size: 28, color: '#ffffff',
    }),
    fields: [
      { k: 'text', label: 'Texte', type: 'textarea', wide: true, main: true },
      { k: 'size', label: 'Taille (pt)', type: 'number', placeholder: '28' },
      { k: 'color', label: 'Couleur', type: 'text', placeholder: '#ffffff' },
      { k: 'align', label: 'Alignement', type: 'select', options: [['', 'Défaut'], ['left', 'Gauche'], ['center', 'Centre'], ['right', 'Droite']] },
      { k: 'valign', label: 'Alignement vertical', type: 'select', options: [['', 'Défaut'], ['top', 'Haut'], ['center', 'Centre'], ['bottom', 'Bas']] },
      { k: 'line_spacing', label: 'Interligne (px)', type: 'number' },
      { k: 'font', label: 'Police', type: 'text', placeholder: 'Roboto' },
      { k: 'bold', label: 'Gras', type: 'checkbox' },
      { k: 'multiline', label: 'Retour à la ligne', type: 'checkbox' },
      { k: 'ellipsis', label: 'Ellipse (…)', type: 'checkbox' },
      { k: 'markup', label: 'Balisage <color>', type: 'checkbox' },
      { k: 'bg', label: 'Fond', type: 'text', placeholder: '#2a2a33' },
      { k: 'radius', label: 'Arrondi (px)', type: 'number' },
      { k: 'action', label: 'Action bouton (id du callback)', type: 'text', placeholder: 'unlock' },
      { k: 'focus', label: 'Focus (JSON)', type: 'json', wide: true, placeholder: '{"bg": "#73bfff", "color": "#0d0d12", "scale": 1.08}' },
      { k: 'outline_color', label: 'Contour : couleur', type: 'text', placeholder: '#000000', local: true },
      { k: 'outline_width', label: 'Contour : épaisseur (px)', type: 'number', placeholder: '0', local: true },
      { k: 'ts_color', label: 'Ombre texte : couleur', type: 'text', placeholder: '#000000', local: true },
      { k: 'ts_x', label: 'Ombre texte : x', type: 'number', local: true },
      { k: 'ts_y', label: 'Ombre texte : y', type: 'number', local: true },
      { k: 'ts_blur', label: 'Ombre texte : flou', type: 'number', local: true },
      { k: 'animate', label: 'Animations (JSON)', type: 'json', wide: true, placeholder: '[{"prop": "opacity", "from": 0, "to": 1, "ms": 300}]' },
    ],
  },
  box: {
    label: 'Boîte',
    container: true,
    make: (width) => ({
      x: 40, w: Math.max(200, width - 80), h: 140, bg: '#1b1e25f0', radius: 16, children: [],
    }),
    fields: [
      { k: 'bg', label: 'Fond', type: 'text', placeholder: '#1b1e25f0' },
      { k: 'radius', label: 'Arrondi (px)', type: 'number' },
      { k: 'opacity', label: 'Opacité (0–1)', type: 'number', step: 0.05 },
      { k: 'grad1', label: 'Dégradé : couleur 1', type: 'text', placeholder: '#1b3a6bf5', local: true },
      { k: 'grad2', label: 'Dégradé : couleur 2', type: 'text', placeholder: '#0d0d12f5', local: true },
      { k: 'grad_angle', label: 'Dégradé : angle', type: 'number', placeholder: '90', local: true },
      { k: 'shadow_blur', label: 'Ombre : flou', type: 'number', placeholder: '30', local: true },
      { k: 'shadow_x', label: 'Ombre : x', type: 'number', placeholder: '0', local: true },
      { k: 'shadow_y', label: 'Ombre : y', type: 'number', placeholder: '8', local: true },
      { k: 'shadow_spread', label: 'Ombre : étalement', type: 'number', placeholder: '0', local: true },
      { k: 'shadow_color', label: 'Ombre : couleur', type: 'text', placeholder: '#000000c0', local: true },
      { k: 'border_width', label: 'Bordure : épaisseur (px)', type: 'number', placeholder: '0', local: true },
      { k: 'border_color', label: 'Bordure : couleur', type: 'text', placeholder: '#ffffff33', local: true },
      { k: 'animate', label: 'Animations (JSON)', type: 'json', wide: true },
    ],
  },
  image: {
    label: 'Image',
    make: () => ({ x: 40, w: 320, h: 180, src: '', fit: 'cover', radius: 16 }),
    fields: [
      { k: 'src', label: 'Source (caméra, /local/…, URL, data:)', type: 'text', placeholder: 'camera.portail', wide: true },
      { k: 'fit', label: 'Ajustement', type: 'select', options: [['', 'Défaut (contain)'], ['contain', 'contain'], ['cover', 'cover'], ['fill', 'fill'], ['width', 'width'], ['height', 'height']] },
      { k: 'radius', label: 'Arrondi (px)', type: 'number' },
      { k: 'bg', label: 'Fond', type: 'text', placeholder: '#ffffff10' },
      { k: 'refresh_ms', label: 'Rafraîchissement (ms)', type: 'number', placeholder: '0' },
    ],
  },
  gif: {
    label: 'GIF',
    make: () => ({ x: 40, w: 120, h: 120, src: '' }),
    fields: [
      { k: 'src', label: 'Source (URL ou data:image/gif)', type: 'text', wide: true },
    ],
  },
  lottie: {
    label: 'Lottie',
    make: () => ({ x: 40, w: 160, h: 160, src: '', loop: -1 }),
    fields: [
      { k: 'src', label: 'Source (URL .json ou data:application/json)', type: 'text', wide: true },
      { k: 'loop', label: 'Boucles (-1 = toujours)', type: 'number', placeholder: '-1' },
    ],
  },
  progress: {
    label: 'Progression',
    make: (width) => ({
      x: 40, w: Math.max(200, width - 80), h: 8, radius: 4, bg: '#ffffff22', color: '#73bfff',
    }),
    fields: [
      { k: 'bg', label: 'Fond', type: 'text', placeholder: '#ffffff22' },
      { k: 'color', label: 'Barre', type: 'text', placeholder: '#73bfff' },
      { k: 'radius', label: 'Arrondi (px)', type: 'number' },
      { k: 'ms', label: 'Durée (ms)', type: 'number', placeholder: 'durée du message' },
      { k: 'reverse', label: 'Remplir au lieu de vider', type: 'checkbox' },
    ],
  },
  video: {
    label: 'Vidéo',
    make: () => ({ x: 40, w: 640, h: 360, src: '', start: 0, volume: 1 }),
    fields: [
      { k: 'src', label: 'Source (relais, URL ou rtsp)', type: 'text', wide: true },
      { k: 'start', label: 'Début (s)', type: 'number', placeholder: '0' },
      { k: 'volume', label: 'Volume (0–1)', type: 'number', step: 0.05, placeholder: '1' },
      { k: 'quality', label: 'Qualité JPEG (10–100)', type: 'number', placeholder: '80' },
      { k: 'mute', label: 'Muet', type: 'checkbox' },
    ],
  },
  mjpeg: {
    label: 'MJPEG',
    make: () => ({ x: 40, w: 640, h: 268, src: '', volume: 1 }),
    fields: [
      { k: 'src', label: 'Source (flux MJPEG autorisé)', type: 'text', wide: true },
      { k: 'volume', label: 'Volume (0–1)', type: 'number', step: 0.05, placeholder: '1' },
      { k: 'sync_trim_ms', label: 'Décalage image/son (ms)', type: 'number' },
      { k: 'stats', label: 'Journaliser les statistiques', type: 'checkbox' },
    ],
  },
  button: {
    label: 'Bouton',
    make: () => ({
      x: 40, w: 250, h: 70, label: 'Bouton', action: 'action', size: 28, color: '#ffffff',
      bg: '#2a2a33', radius: 35, focus_bg: '#2f7fd6', focus_scale: 1.06,
    }),
    fields: [
      { k: 'label', label: 'Libellé', type: 'text', placeholder: 'Bouton', local: true, main: true },
      { k: 'action', label: 'Action (id du callback)', type: 'text', placeholder: 'unlock', local: true },
      { k: 'size', label: 'Taille du texte (pt)', type: 'number', placeholder: '28', local: true },
      { k: 'color', label: 'Couleur du texte', type: 'text', placeholder: '#ffffff', local: true },
      { k: 'bg', label: 'Fond', type: 'text', placeholder: '#2a2a33', local: true },
      { k: 'radius', label: 'Arrondi (px)', type: 'number', placeholder: 'h/2', local: true },
      { k: 'focus_bg', label: 'Fond sélectionné', type: 'text', placeholder: '#2f7fd6', local: true },
      { k: 'focus_scale', label: 'Agrandissement sélection', type: 'number', step: 0.01, placeholder: '1.06', local: true },
      { k: 'btn_grad1', label: 'Dégradé fond : couleur 1', type: 'text', local: true },
      { k: 'btn_grad2', label: 'Dégradé fond : couleur 2', type: 'text', local: true },
      { k: 'btn_grad_angle', label: 'Dégradé fond : angle', type: 'number', local: true },
      { k: 'focus_radius', label: 'Arrondi sélection (px)', type: 'number', local: true },
      { k: 'focus_grad1', label: 'Dégradé sélection : couleur 1', type: 'text', local: true },
      { k: 'focus_grad2', label: 'Dégradé sélection : couleur 2', type: 'text', local: true },
      { k: 'focus_grad_angle', label: 'Dégradé sélection : angle', type: 'number', local: true },
      { k: 'animate', label: 'Animations (JSON)', type: 'json', wide: true },
    ],
  },
  nui: {
    label: 'NUI brut',
    make: (width) => ({
      x: 40, w: Math.max(200, width - 80), h: 60, nui_class: 'TextLabel',
      props: '{\n  "Text": "Texte",\n  "PointSize": 24,\n  "TextColor": "#ffffff"\n}',
    }),
    fields: [
      { k: 'nui_class', label: 'Classe Tizen.NUI', type: 'text', placeholder: 'TextLabel', local: true },
      { k: 'props', label: 'props (JSON)', type: 'json', wide: true },
    ],
  },
};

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
    this._nodes = this._defaultNodes();
    this._renderAnimations = [];
    this._renderLotties = [];
    this._previewButtons = [];
    this._selected = 0;
    this._jsonMeta = null;
    this._jsonTimer = null;
    this._saveTimer = null;
    this._built = false;
  }

  connectedCallback() {
    if (this._built) return;
    this.shadowRoot.innerHTML = `${this._styles()}${this._template()}`;
    this._bind();
    this._restore();
    this._renderNodes();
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
      .node-add { display:flex; gap:8px; margin-bottom:12px; flex-wrap:wrap; }
      .node-picker-wrap { display:flex; flex-direction:column; align-items:flex-start; gap:6px; }
      .node-picker { display:flex; flex-wrap:wrap; gap:6px; }
      .node-picker.hidden { display:none; }
      .node-picker .picker-item { padding:5px 10px; font-size:12px; }
      .node-children-wrap { margin-top:10px; border-top:1px solid #2c313c; padding-top:10px; }
      .node-children-head { font-size:12px; color:#98a0b0; margin-bottom:8px; }
      .node-children-rows { margin-bottom:8px; }
      .node-children-rows:empty { display:none; }
      .node-child { background:#11141a; border-left:2px solid #2c4a73; }
      .node-child-empty { color:#98a0b0; font-size:12px; margin:0 0 8px; }
      .node-card { background:#15181e; border:1px solid #2c313c; border-radius:10px; padding:10px 12px 12px; margin-bottom:10px; }
      .node-card:last-child { margin-bottom:0; }
      .node-head { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
      .node-type { font-size:11px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color:#93c5fd; background:#1c2a3f; border:1px solid #2c4a73; border-radius:999px; padding:3px 9px; }
      .node-head .spacer { flex:1; }
      .node-head label.field { flex:1; margin-bottom:0; min-width:0; }
      .node-head .btn.icon { padding:3px 8px; font-size:12px; line-height:1.2; }
      .node-head .btn.icon:disabled { opacity:.35; cursor:default; }
      .node-main { margin-bottom:8px; }
      .node-main label.field { margin-bottom:0; }
      .node-attrs { border-top:1px solid #2c313c; margin-top:8px; padding-top:8px; }
      .node-attrs > summary { cursor:pointer; font-size:12px; color:#98a0b0; user-select:none; list-style:none; display:flex; align-items:center; gap:6px; }
      .node-attrs > summary::-webkit-details-marker { display:none; }
      .node-attrs > summary::before { content:'▸'; font-size:11px; }
      .node-attrs[open] > summary::before { content:'▾'; }
      .node-attrs .node-grid { margin-top:8px; }
      .node-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px 10px; }
      .node-grid .wide { grid-column:1 / -1; }
      .node-grid label.field { margin-bottom:0; }
      .node-grid textarea { min-height:44px; }
      .node-checks { display:flex; flex-wrap:wrap; gap:6px 12px; grid-column:1 / -1; padding-top:2px; }
      .node-check { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:#c7cfdd; cursor:pointer; user-select:none; }
      .node-check input { accent-color:#3b82f6; width:15px; height:15px; margin:0; cursor:pointer; }
      .pos-grid { display:grid; grid-template-columns:repeat(4, 1fr); gap:8px 10px; margin-top:8px; }
      .pos-grid label.field { margin-bottom:0; }
      .node-empty { color:#98a0b0; font-size:12px; margin:0 0 8px; }
      .tabs { display:flex; gap:6px; margin-bottom:12px; }
      .tab { flex:1; text-align:center; padding:8px 6px; border-radius:8px; border:1px solid #2c313c; background:#15181e; color:#98a0b0; cursor:pointer; font-size:13px; user-select:none; }
      .tab.active { background:#223554; border-color:#3b6cb5; color:#dbeafe; }
      .tab-panel { display:none; }
      .tab-panel.active { display:block; }
      .switch { display:inline-flex; align-items:center; gap:7px; color:#c7cfdd; font-size:13px; padding:7px 10px; border:1px solid #2c313c; border-radius:8px; background:#1b1e25; cursor:pointer; user-select:none; }
      .switch:hover { border-color:#3b6cb5; }
      .switch input { accent-color:#3b82f6; width:16px; height:16px; margin:0; cursor:pointer; }
      .error { color:#fca5a5; font-size:12px; margin-top:8px; white-space:pre-wrap; }
      .save-note { color:#98a0b0; font-size:12px; margin-top:8px; min-height:16px; }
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
            <h2>Carte principale</h2>
            <div class="row">
              <label class="field">Largeur de la carte (px)
                <input id="card-w" type="number" min="1" placeholder="auto">
              </label>
              <label class="field">Hauteur de la carte (px)
                <input id="card-h" type="number" min="1" placeholder="auto">
              </label>
            </div>
            <div class="row">
              <label class="field">Ombre : flou
                <input id="card-shadow-blur" type="number" value="30">
              </label>
              <label class="field">Ombre : x
                <input id="card-shadow-x" type="number" value="0">
              </label>
              <label class="field">Ombre : y
                <input id="card-shadow-y" type="number" value="8">
              </label>
            </div>
            <div class="row">
              <label class="field">Ombre : étalement
                <input id="card-shadow-spread" type="number" placeholder="0">
              </label>
              <label class="field">Ombre : couleur
                <input id="card-shadow-color" type="text" value="#000000c0">
              </label>
            </div>
          </section>
          <section class="card">
            <h2>Contenu</h2>
            <div class="node-add">
              <div class="node-picker-wrap">
                <button class="btn small" id="add-node" type="button">+ Ajouter le nœud</button>
                <div class="node-picker hidden" id="root-picker"></div>
              </div>
            </div>
            <p class="node-empty" id="node-empty">Aucun nœud. Ajoutez-en un pour remplir le message.</p>
            <div id="node-rows"></div>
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
              <button class="btn small" id="from-json" type="button" title="Remplit le formulaire et le Contenu avec ce JSON">Charger dans le formulaire</button>
              <button class="btn small ghost" id="format-json" type="button">Formater</button>
            </div>
            <div class="error" id="json-error"></div>
          </section>
        </div>
        <div class="actions">
          <button class="btn primary" type="button" id="send">Envoyer sur la TV</button>
          <button class="btn ghost" type="button" id="reset" title="Efface la sauvegarde et remet le formulaire par défaut">Réinitialiser au défaut</button>
          <label class="switch" title="Si l'application Tizen Notifier est fermée sur la TV, la lancer avant d'envoyer le message.">
            <input type="checkbox" id="ensure" checked>
            <span>Lancer l'app si elle est fermée</span>
          </label>
          <span class="status" id="status"></span>
        </div>
        <div class="save-note" id="save-note"></div>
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

    const simpleIds = ['anchor', 'duration', 'width', 'level',
      'volume', 'tts-text', 'tts-engine', 'tts-language', 'sound-file'];
    simpleIds.forEach((id) => {
      $(id).addEventListener('input', () => this._onSimpleChange());
      $(id).addEventListener('change', () => this._onSimpleChange());
    });
    $('ensure').addEventListener('change', () => this._onSimpleChange());

    const rootPicker = root.getElementById('root-picker');
    rootPicker.innerHTML = this._pickerItems('');
    root.getElementById('add-node').addEventListener('click', () => {
      rootPicker.classList.toggle('hidden');
    });
    rootPicker.addEventListener('click', (event) => {
      const pick = event.target.closest('[data-pick]');
      if (!pick) return;
      this._addNode(pick.dataset.pick, pick.dataset.target || '');
    });

    root.getElementById('node-rows').addEventListener('click', (event) => {
      const pick = event.target.closest('[data-pick]');
      if (pick) {
        this._addNode(pick.dataset.pick, pick.dataset.target || '');
        return;
      }
      const btn = event.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'toggle-picker') {
        const wrap = btn.closest('.node-picker-wrap');
        const picker = wrap && wrap.querySelector('.node-picker');
        if (picker) picker.classList.toggle('hidden');
        return;
      }
      const loc = this._listFor(btn.dataset.path);
      if (!loc) return;
      const i = loc.idx;
      if (btn.dataset.act === 'up' && i > 0) {
        const [moved] = loc.list.splice(i, 1);
        loc.list.splice(i - 1, 0, moved);
      } else if (btn.dataset.act === 'down' && i < loc.list.length - 1) {
        const [moved] = loc.list.splice(i, 1);
        loc.list.splice(i + 1, 0, moved);
      } else if (btn.dataset.act === 'remove') {
        loc.list.splice(i, 1);
      } else {
        return;
      }
      this._renderNodes();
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

    $('from-json').addEventListener('click', () => this._applyJsonToForm());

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

  // ---- save (localStorage) and reset --------------------------------------

  _setSaveNote(text) {
    const note = this.shadowRoot && this.shadowRoot.getElementById('save-note');
    if (note) note.textContent = text;
  }

  _defaultFields() {
    return {
      anchor: 'top-right',
      duration: '20',
      width: '900',
      level: 'base',
      'card-w': '',
      'card-h': '',
      'card-shadow-blur': '30',
      'card-shadow-x': '0',
      'card-shadow-y': '8',
      'card-shadow-spread': '',
      'card-shadow-color': '#000000c0',
      'sound-file': '',
      'tts-text': "Quelqu'un sonne à la porte d'entrée.",
      'tts-engine': '',
      'tts-language': 'fr_FR',
      volume: '0.35',
      ensure: true,
    };
  }

  _applyFields(fields) {
    const root = this.shadowRoot;
    for (const [id, value] of Object.entries(fields || {})) {
      const el = root.getElementById(id);
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = Boolean(value);
      else el.value = value ?? '';
    }
  }

  _scheduleSave() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this._saveState(), 300);
  }

  _saveState() {
    if (!this._built) return;
    const root = this.shadowRoot;
    const $ = (id) => root.getElementById(id);
    const state = {
      nodes: this._nodes,
      fields: {
        anchor: $('anchor').value,
        duration: $('duration').value,
        width: $('width').value,
        level: $('level').value,
        'card-w': $('card-w').value,
        'card-h': $('card-h').value,
        'card-shadow-blur': $('card-shadow-blur').value,
        'card-shadow-x': $('card-shadow-x').value,
        'card-shadow-y': $('card-shadow-y').value,
        'card-shadow-spread': $('card-shadow-spread').value,
        'card-shadow-color': $('card-shadow-color').value,
        'sound-file': $('sound-file').value,
        'tts-text': $('tts-text').value,
        'tts-engine': $('tts-engine').value,
        'tts-language': $('tts-language').value,
        volume: $('volume').value,
        ensure: $('ensure').checked,
      },
      soundMode: this._soundMode,
      mode: this._mode,
      json: this._jsonEl.value,
      jsonMeta: this._jsonMeta,
    };
    try {
      localStorage.setItem(PANEL_STORE_KEY, JSON.stringify(state));
    } catch (err) { /* stockage indisponible ou plein */ }
    this._setSaveNote('Modifications enregistrées.');
  }

  _restore() {
    let state = null;
    try {
      state = JSON.parse(localStorage.getItem(PANEL_STORE_KEY) || 'null');
    } catch (err) {
      state = null;
    }
    if (!state || typeof state !== 'object') return;
    const root = this.shadowRoot;
    if (Array.isArray(state.nodes)) this._nodes = state.nodes;
    this._applyFields({ ...this._defaultFields(), ...(state.fields || {}) });
    const oldRoot = state.jsonMeta && state.jsonMeta.root && typeof state.jsonMeta.root === 'object' ? state.jsonMeta.root : null;
    if (oldRoot && state.fields && state.fields['card-w'] === undefined && oldRoot.w !== undefined) root.getElementById('card-w').value = oldRoot.w;
    if (oldRoot && state.fields && state.fields['card-h'] === undefined && oldRoot.h !== undefined) root.getElementById('card-h').value = oldRoot.h;
    if (state.soundMode) {
      this._soundMode = String(state.soundMode);
      root.querySelectorAll('#sound-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === this._soundMode));
      root.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === this._soundMode));
    }
    if (typeof state.json === 'string') this._jsonEl.value = state.json;
    if (state.jsonMeta && typeof state.jsonMeta === 'object') this._jsonMeta = state.jsonMeta;
    if (state.mode === 'json') {
      this._mode = 'json';
      root.querySelectorAll('#mode-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === 'json'));
      root.getElementById('simple-panel').classList.remove('active');
      root.getElementById('json-panel').classList.add('active');
      this._renderJson();
    } else {
      this._onSimpleChange();
    }
    this._setSaveNote('Chargé depuis la sauvegarde.');
  }

  _reset() {
    const root = this.shadowRoot;
    const $ = (id) => root.getElementById(id);
    this._applyFields(this._defaultFields());
    $('root-picker').classList.add('hidden');
    this._soundMode = 'none';
    this._nodes = this._defaultNodes();
    this._jsonMeta = null;
    this._mode = 'simple';
    $('json').value = '';
    $('json-error').textContent = '';
    root.querySelectorAll('#mode-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === 'simple'));
    $('simple-panel').classList.add('active');
    $('json-panel').classList.remove('active');
    root.querySelectorAll('#sound-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'none'));
    root.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === 'none'));
    this._renderNodes();
    try {
      localStorage.removeItem(PANEL_STORE_KEY);
    } catch (err) { /* ignore */ }
    this._onSimpleChange();
    this._setSaveNote('Remis au défaut.');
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
      anchor: $('anchor').value,
      duration: Number($('duration').value || 0),
      width: clamp(Math.round(Number($('width').value || 900)), 200, 1920),
      level: $('level').value,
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

  _defaultNodes() {
    const width = 900;
    return [
      { type: 'text', text: "Porte d'entrée", x: 40, y: 26, w: width - 80, size: 30, color: '#73bfff', bold: true },
      { type: 'text', name: 'message', text: "Quelqu'un sonne à la porte.", x: 40, y: 86, w: width - 80, h: 114, size: 36, color: '#ffffff', multiline: true, ellipsis: true },
      { type: 'button', label: 'Déverrouiller', action: 'unlock', x: 40, y: 210, w: 250, h: 70, size: 28, color: '#ffffff', bg: '#2a2a33', radius: 35, focus_bg: '#2f7fd6', focus_scale: 1.06 },
      { type: 'button', label: 'Ignorer', action: 'ignore', x: 310, y: 210, w: 250, h: 70, size: 28, color: '#ffffff', bg: '#2a2a33', radius: 35, focus_bg: '#2f7fd6', focus_scale: 1.06 },
    ];
  }

  // ---- node editor ---------------------------------------------------------

  _extrasFor(src, typeKey) {
    const managed = new Set(['type', 'x', 'y', 'w', 'h', 'name', 'children']);
    const spec = NODE_TYPES[typeKey] || NODE_TYPES.text;
    for (const f of spec.fields) if (!f.local) managed.add(f.k);
    if (typeKey === 'text') for (const k of ['outline', 'text_shadow', 'action', 'focus', 'animate']) managed.add(k);
    if (typeKey === 'box') for (const k of ['shadow', 'props', 'animate', 'gradient', 'bg', 'radius', 'opacity']) managed.add(k);
    if (typeKey === 'image') managed.add('bg');
    if (typeKey === 'button') for (const k of ['action', 'gradient', 'focus', 'bg', 'radius']) managed.add(k);
    const extra = {};
    for (const [k, v] of Object.entries(src)) if (!managed.has(k)) extra[k] = v;
    return Object.keys(extra).length ? extra : null;
  }

  _payloadToNode(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const typeStr = String(src.type || 'box');
    const out = {};
    if (typeStr.startsWith('nui:')) {
      out.type = 'nui';
      out.nui_class = typeStr.slice(4) || 'TextLabel';
      out.props = JSON.stringify(src.props || {}, null, 2);
      const extra = this._extrasFor(src, 'nui');
      if (extra) out._extra = extra;
    } else if (typeStr === 'box' && src.action !== undefined && src.action !== null && String(src.action).length > 0) {
      out.type = 'button';
      const kids = Array.isArray(src.children) ? src.children : [];
      const txt = kids.find((c) => c && c.type === 'text') || {};
      out.label = txt.text ?? 'Bouton';
      out.action = String(src.action);
      out.size = txt.size ?? '';
      out.color = txt.color ?? '';
      out.bg = src.bg ?? '';
      out.radius = src.radius ?? '';
      const g = src.gradient;
      if (g && typeof g === 'object' && Array.isArray(g.colors)) {
        out.btn_grad1 = g.colors[0] ?? '';
        out.btn_grad2 = g.colors[1] ?? '';
        if (g.angle !== undefined) out.btn_grad_angle = g.angle;
      }
      const focus = src.focus && typeof src.focus === 'object' ? src.focus : {};
      out.focus_bg = focus.bg ?? '';
      out.focus_scale = focus.scale ?? '';
      out.focus_radius = focus.radius ?? '';
      const fg = focus.gradient;
      if (fg && typeof fg === 'object' && Array.isArray(fg.colors)) {
        out.focus_grad1 = fg.colors[0] ?? '';
        out.focus_grad2 = fg.colors[1] ?? '';
        if (fg.angle !== undefined) out.focus_grad_angle = fg.angle;
      }
      const extra = this._extrasFor(src, 'button');
      if (extra) out._extra = extra;
    } else {
      const key = NODE_TYPES[typeStr] ? typeStr : 'box';
      out.type = key;
      for (const f of NODE_TYPES[key].fields) {
        if (f.local || f.type === 'checkbox') continue;
        if (src[f.k] === undefined || src[f.k] === null) continue;
        if (f.type === 'json') {
          out[f.k] = typeof src[f.k] === 'object' ? JSON.stringify(src[f.k], null, 2) : String(src[f.k]);
        } else {
          out[f.k] = src[f.k];
        }
      }
      if (key === 'box') {
        if (src.gradient && typeof src.gradient === 'object' && Array.isArray(src.gradient.colors)) {
          out.grad1 = src.gradient.colors[0] ?? '';
          out.grad2 = src.gradient.colors[1] ?? '';
          if (src.gradient.angle !== undefined) out.grad_angle = src.gradient.angle;
        }
        if (src.shadow && typeof src.shadow === 'object') {
          const s = src.shadow;
          if (s.blur !== undefined) out.shadow_blur = s.blur;
          if (s.x !== undefined) out.shadow_x = s.x;
          if (s.y !== undefined) out.shadow_y = s.y;
          if (s.spread !== undefined) out.shadow_spread = s.spread;
          if (s.color !== undefined) out.shadow_color = s.color;
        }
        if (src.props && typeof src.props === 'object') {
          if (src.props.BorderlineWidth !== undefined) out.border_width = src.props.BorderlineWidth;
          if (src.props.BorderlineColor !== undefined) out.border_color = src.props.BorderlineColor;
          const rest = { ...src.props };
          delete rest.BorderlineWidth;
          delete rest.BorderlineColor;
          if (Object.keys(rest).length) out._propsExtra = rest;
        }
        const kids = Array.isArray(src.children) ? src.children : [];
        out.children = kids.map((child) => this._payloadToNode(child));
      }
      if (key === 'text') {
        if (src.outline && typeof src.outline === 'object') {
          if (src.outline.color !== undefined) out.outline_color = src.outline.color;
          if (src.outline.width !== undefined) out.outline_width = src.outline.width;
        }
        if (src.text_shadow && typeof src.text_shadow === 'object') {
          if (src.text_shadow.color !== undefined) out.ts_color = src.text_shadow.color;
          if (src.text_shadow.x !== undefined) out.ts_x = src.text_shadow.x;
          if (src.text_shadow.y !== undefined) out.ts_y = src.text_shadow.y;
          if (src.text_shadow.blur !== undefined) out.ts_blur = src.text_shadow.blur;
        }
      }
      const extra = this._extrasFor(src, key);
      if (extra) out._extra = extra;
    }
    for (const f of (NODE_TYPES[out.type] || NODE_TYPES.text).fields) {
      if (f.type === 'checkbox' && src[f.k]) out[f.k] = true;
    }
    for (const k of ['x', 'y', 'w', 'h']) {
      if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
    }
    if (src.name !== undefined && src.name !== null) out.name = src.name;
    return out;
  }

  _applyJsonToForm() {
    let data;
    try {
      data = JSON.parse(this._jsonEl.value);
    } catch (err) {
      this._jsonError.textContent = `JSON invalide : ${err.message}`;
      return;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.root || typeof data.root !== 'object') {
      this._jsonError.textContent = 'Le JSON doit être un objet /notify avec un champ "root".';
      return;
    }
    this._jsonError.textContent = '';
    const root = this.shadowRoot;
    const setSelect = (id, value) => {
      const el = root.getElementById(id);
      if (!el || value === undefined || value === null) return;
      const val = String(value);
      if (Array.from(el.options).some((o) => o.value === val)) el.value = val;
    };
    const setNum = (id, value) => {
      const el = root.getElementById(id);
      if (!el || value === undefined || value === null) return;
      el.value = value;
    };
    setSelect('anchor', data.anchor);
    setSelect('level', data.level);
    setNum('duration', data.duration);
    setNum('width', data.w);
    const rootExtra = {};
    for (const [k, v] of Object.entries(data.root)) {
      if (k === 'type' || k === 'children') continue;
      if (['w', 'h', 'shadow'].includes(k)) continue;
      rootExtra[k] = v;
    }
    const sh = data.root.shadow && typeof data.root.shadow === 'object' ? data.root.shadow : {};
    const setCard = (id, value) => {
      const el = root.getElementById(id);
      if (el) el.value = value === undefined || value === null ? '' : value;
    };
    setCard('card-w', data.root.w);
    setCard('card-h', data.root.h);
    setCard('card-shadow-blur', sh.blur);
    setCard('card-shadow-x', sh.x);
    setCard('card-shadow-y', sh.y);
    setCard('card-shadow-spread', sh.spread);
    setCard('card-shadow-color', sh.color);
    const extra = {};
    for (const [k, v] of Object.entries(data)) {
      if (['duration', 'w', 'h', 'anchor', 'level', 'root'].includes(k)) continue;
      extra[k] = v;
    }
    this._jsonMeta = {
      height: data.h !== undefined && data.h !== null ? data.h : null,
      root: rootExtra,
      extra,
    };
    const kids = Array.isArray(data.root.children) ? data.root.children : [];
    this._nodes = kids.map((child) => this._payloadToNode(child));
    this._mode = 'simple';
    root.querySelectorAll('#mode-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === 'simple'));
    root.getElementById('simple-panel').classList.add('active');
    root.getElementById('json-panel').classList.remove('active');
    this._renderNodes();
    this._onSimpleChange();
  }

  _nodeAt(path) {
    const parts = String(path || '').split('.');
    let list = this._nodes;
    let node = null;
    for (const seg of parts) {
      if (seg === 'children') {
        if (!node) return null;
        list = Array.isArray(node.children) ? node.children : null;
        continue;
      }
      if (!list) return null;
      node = list[Number(seg)] || null;
      if (!node) return null;
    }
    return node;
  }

  _listFor(path) {
    const parts = String(path || '').split('.');
    const idx = Number(parts.pop());
    let list = this._nodes;
    for (const seg of parts) {
      if (seg === 'children') continue;
      const node = list[Number(seg)];
      if (!node) return null;
      if (!Array.isArray(node.children)) node.children = [];
      list = node.children;
    }
    return { list, idx };
  }

  _pickerItems(target) {
    return Object.entries(NODE_TYPES).map(([key, spec]) =>
      `<button type="button" class="btn small ghost picker-item" data-pick="${key}" data-target="${target}">${escapeHtml(spec.label)}</button>`).join('');
  }

  _pickerHtml(target) {
    return `<div class="node-picker hidden">${this._pickerItems(target)}</div>`;
  }

  _addNode(type, target) {
    const key = NODE_TYPES[type] ? type : 'text';
    const node = NODE_TYPES[key].make(this._simpleValues().width);
    node.type = key;
    if (target) {
      const parent = this._nodeAt(target);
      if (!parent) return;
      if (!Array.isArray(parent.children)) parent.children = [];
      node.y = this._nextChildY(parent);
      parent.children.push(node);
    } else {
      node.y = this._nextNodeY();
      this._nodes.push(node);
    }
    this._renderNodes();
    this._onSimpleChange();
  }

  _nextChildY(parent) {
    let bottom = 8;
    const kids = Array.isArray(parent.children) ? parent.children : [];
    for (const raw of kids) {
      const payloadNode = this._nodeToPayload(raw);
      bottom = Math.max(bottom, num(payloadNode.y, 0) + this._estimateHeight(payloadNode));
    }
    return Math.round(bottom + 12);
  }

  _fieldHtml(node, path, f) {
    const id = `n${String(path).replace(/\./g, '-')}-${f.k}`;
    const value = node[f.k];
    const label = escapeHtml(f.label);
    if (f.type === 'checkbox') {
      return `<label class="node-check" for="${id}"><input type="checkbox" id="${id}" data-path="${path}" data-k="${f.k}"${value ? ' checked' : ''}><span>${label}</span></label>`;
    }
    if (f.type === 'select') {
      const opts = (f.options || []).map(([v, text]) => {
        const val = escapeHtml(v);
        return `<option value="${val}"${String(value ?? '') === v ? ' selected' : ''}>${escapeHtml(text)}</option>`;
      }).join('');
      return `<label class="field" for="${id}">${label}<select id="${id}" data-path="${path}" data-k="${f.k}">${opts}</select></label>`;
    }
    if (f.type === 'textarea' || f.type === 'json') {
      const ph = f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : '';
      return `<label class="field wide" for="${id}">${label}<textarea id="${id}" data-path="${path}" data-k="${f.k}" rows="2" spellcheck="false"${ph}>${escapeHtml(value ?? '')}</textarea></label>`;
    }
    const type = f.type === 'number' ? 'number' : 'text';
    const step = f.step ? ` step="${f.step}"` : '';
    const ph = f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : '';
    return `<label class="field" for="${id}">${label}<input id="${id}" type="${type}"${step} data-path="${path}" data-k="${f.k}" value="${escapeHtml(value ?? '')}"${ph}></label>`;
  }

  _renderNodeCard(node, path, depth, index, count) {
    const spec = NODE_TYPES[node.type] || NODE_TYPES.text;
    const card = document.createElement('div');
    card.className = 'node-card';
    if (depth > 0) card.classList.add('node-child');
    const checks = [];
    const mainFields = [];
    const fields = [];
    for (const f of spec.fields) {
      const html = this._fieldHtml(node, path, f);
      if (f.type === 'checkbox') checks.push(html);
      else if (f.main) mainFields.push(html);
      else fields.push(html);
    }
    const nameField = this._fieldHtml(node, path, { k: 'name', label: '', type: 'text', placeholder: 'Nom (/update)' });
    const pos = [
      { k: 'x', label: 'x', type: 'number', placeholder: '0' },
      { k: 'y', label: 'y', type: 'number', placeholder: '0' },
      { k: 'w', label: 'w', type: 'number', placeholder: 'auto' },
      { k: 'h', label: 'h', type: 'number', placeholder: 'auto' },
    ].map((f) => this._fieldHtml(node, path, f)).join('');
    const kids = spec.container && Array.isArray(node.children) ? node.children : [];
    const childrenHtml = spec.container ? `
        <div class="node-children-wrap">
          <div class="node-children-head">Enfants (${kids.length})${kids.length ? '' : ' — aucun'}</div>
          <div class="node-children-rows"></div>
          <div class="node-picker-wrap">
            <button class="btn small" type="button" data-act="toggle-picker">+ Ajouter un enfant</button>
            ${this._pickerHtml(path)}
          </div>
        </div>` : '';
    card.innerHTML = `
        <div class="node-head">
          <span class="node-type">${escapeHtml(spec.label)}</span>
          ${nameField}
          <button class="btn icon ghost" type="button" data-act="up" data-path="${path}" title="Monter"${index === 0 ? ' disabled' : ''}>↑</button>
          <button class="btn icon ghost" type="button" data-act="down" data-path="${path}" title="Descendre"${index === count - 1 ? ' disabled' : ''}>↓</button>
          <button class="btn icon danger ghost" type="button" data-act="remove" data-path="${path}" title="Supprimer">✕</button>
        </div>
        ${mainFields.length ? `<div class="node-main">${mainFields.join('')}</div>` : ''}
        <details class="node-attrs">
          <summary>Attributs du type</summary>
          <div class="pos-grid">${pos}</div>
          ${fields.length || checks.length ? `<div class="node-grid">
            ${fields.join('')}
            ${checks.length ? `<div class="node-checks">${checks.join('')}</div>` : ''}
          </div>` : ''}
        </details>
        ${childrenHtml}`;
    if (spec.container) {
      const rows = card.querySelector('.node-children-rows');
      const kidsNow = Array.isArray(node.children) ? node.children : [];
      kidsNow.forEach((kid, kidIdx) => {
        rows.appendChild(this._renderNodeCard(kid, `${path}.children.${kidIdx}`, depth + 1, kidIdx, kidsNow.length));
      });
    }
    return card;
  }

  _renderNodes() {
    const container = this.shadowRoot && this.shadowRoot.getElementById('node-rows');
    if (!container) return;
    const empty = this.shadowRoot.getElementById('node-empty');
    if (empty) empty.style.display = this._nodes.length ? 'none' : '';
    container.innerHTML = '';
    this._nodes.forEach((node, index) => {
      container.appendChild(this._renderNodeCard(node, String(index), 0, index, this._nodes.length));
    });
    container.querySelectorAll('[data-k]').forEach((input) => {
      const handler = () => {
        const node = this._nodeAt(input.dataset.path);
        if (!node) return;
        node[input.dataset.k] = input.type === 'checkbox' ? input.checked : input.value;
        if (input.dataset.k === 'props') {
          try {
            JSON.parse(input.value || '{}');
            input.style.borderColor = '';
          } catch (err) {
            input.style.borderColor = '#b91c1c';
          }
        }
        this._onSimpleChange();
      };
      input.addEventListener('input', handler);
      input.addEventListener('change', handler);
    });
  }

  // Mirror of usage.md: turn the node editor state into a /notify node.
  _nodeToPayload(node) {
    const spec = NODE_TYPES[node.type] || NODE_TYPES.text;
    const extra = node._extra && typeof node._extra === 'object' ? { ...node._extra } : {};
    const out = {};
    if (node.type === 'nui') {
      const cls = String(node.nui_class || '').trim() || 'TextLabel';
      out.type = `nui:${cls}`;
    } else {
      out.type = node.type || 'box';
    }
    const name = String(node.name ?? '').trim();
    if (name) out.name = name;
    if (node.type === 'button') {
      out.type = 'box';
      const label = String(node.label ?? '').trim() || 'Bouton';
      const action = String(node.action ?? '').trim() || label.toLowerCase().replace(/\s+/g, '_');
      const w = Math.max(1, num(node.w, 250));
      const h = Math.max(1, num(node.h, 70));
      out.action = action;
      out.x = num(node.x, 0);
      out.y = num(node.y, 0);
      out.w = w;
      out.h = h;
      const g1 = String(node.btn_grad1 ?? '').trim();
      const g2 = String(node.btn_grad2 ?? '').trim();
      if (g1 && g2) {
        const gradient = { colors: [g1, g2] };
        const angle = Number(node.btn_grad_angle);
        if (String(node.btn_grad_angle ?? '').trim() !== '' && Number.isFinite(angle)) gradient.angle = angle;
        out.gradient = gradient;
      } else {
        out.bg = String(node.bg ?? '').trim() || '#2a2a33';
      }
      const radiusText = String(node.radius ?? '').trim();
      out.radius = radiusText !== '' && Number.isFinite(Number(radiusText))
        ? Number(radiusText)
        : Math.round(h / 2);
      const focus = {};
      const fg1 = String(node.focus_grad1 ?? '').trim();
      const fg2 = String(node.focus_grad2 ?? '').trim();
      if (fg1 && fg2) {
        const grad = { colors: [fg1, fg2] };
        const angle = Number(node.focus_grad_angle);
        if (String(node.focus_grad_angle ?? '').trim() !== '' && Number.isFinite(angle)) grad.angle = angle;
        focus.gradient = grad;
      } else {
        focus.bg = String(node.focus_bg ?? '').trim() || '#2f7fd6';
      }
      const scaleText = String(node.focus_scale ?? '').trim();
      if (scaleText !== '' && Number.isFinite(Number(scaleText))) focus.scale = Number(scaleText);
      const frText = String(node.focus_radius ?? '').trim();
      if (frText !== '' && Number.isFinite(Number(frText))) focus.radius = Number(frText);
      out.focus = focus;
      out.children = [{
        type: 'text', x: 0, y: 0, w, h, text: label,
        size: num(node.size, 28), color: String(node.color ?? '').trim() || '#ffffff',
        align: 'center', valign: 'center',
      }];
      for (const [k, v] of Object.entries(extra)) if (!(k in out)) out[k] = v;
      if (extra.bg !== undefined && out.gradient) out.bg = extra.bg;
      return out;
    }
    for (const key of ['x', 'y', 'w', 'h']) {
      const raw = node[key];
      if (raw === '' || raw === null || raw === undefined) continue;
      const value = Number(raw);
      if (Number.isFinite(value)) out[key] = value;
    }
    for (const f of spec.fields) {
      if (f.local) continue;
      const raw = node[f.k];
      if (f.type === 'checkbox') {
        if (raw) out[f.k] = true;
        continue;
      }
      if (f.type === 'json') {
        const txt = String(raw ?? '').trim();
        if (!txt) continue;
        try {
          out[f.k] = JSON.parse(txt);
        } catch (err) { /* invalid JSON: skipped */ }
        continue;
      }
      const txt = raw === null || raw === undefined ? '' : String(raw).trim();
      if (!txt) continue;
      if (f.type === 'number') {
        const value = Number(txt);
        if (Number.isFinite(value)) out[f.k] = value;
      } else {
        out[f.k] = txt;
      }
    }
    if (node.type === 'box') {
      const c1 = String(node.grad1 ?? '').trim();
      const c2 = String(node.grad2 ?? '').trim();
      if (c1 && c2) {
        const gradient = { colors: [c1, c2] };
        const angle = Number(node.grad_angle);
        if (String(node.grad_angle ?? '').trim() !== '' && Number.isFinite(angle)) gradient.angle = angle;
        out.gradient = gradient;
        delete out.bg;
      }
      const shadow = {};
      const addNum = (dst, raw) => {
        const txt = String(raw ?? '').trim();
        if (txt !== '' && Number.isFinite(Number(txt))) shadow[dst] = Number(txt);
      };
      addNum('blur', node.shadow_blur);
      addNum('x', node.shadow_x);
      addNum('y', node.shadow_y);
      addNum('spread', node.shadow_spread);
      const sColor = String(node.shadow_color ?? '').trim();
      if (sColor) shadow.color = sColor;
      if (Object.keys(shadow).length) out.shadow = shadow;
      const props = node._propsExtra && typeof node._propsExtra === 'object' ? { ...node._propsExtra } : {};
      const bwTxt = String(node.border_width ?? '').trim();
      if (bwTxt !== '' && Number.isFinite(Number(bwTxt)) && Number(bwTxt) > 0) {
        props.BorderlineWidth = Number(bwTxt);
        const bc = String(node.border_color ?? '').trim();
        if (bc) props.BorderlineColor = bc;
      }
      if (Object.keys(props).length) out.props = props;
    }
    if (node.type === 'text') {
      const owTxt = String(node.outline_width ?? '').trim();
      if (owTxt !== '' && Number.isFinite(Number(owTxt))) {
        const outline = { width: Number(owTxt) };
        const oc = String(node.outline_color ?? '').trim();
        if (oc) outline.color = oc;
        out.outline = outline;
      }
      const ts = {};
      for (const [dst, k] of [['x', 'ts_x'], ['y', 'ts_y'], ['blur', 'ts_blur']]) {
        const txt = String(node[k] ?? '').trim();
        if (txt !== '' && Number.isFinite(Number(txt))) ts[dst] = Number(txt);
      }
      const tsColor = String(node.ts_color ?? '').trim();
      if (tsColor) ts.color = tsColor;
      if (Object.keys(ts).length) out.text_shadow = ts;
    }
    if (node.type === 'image' && typeof out.src === 'string' && out.src) {
      out.src = this._imageUrlForPreview(out.src);
    }
    if (node.type === 'nui') {
      const txt = String(node.props ?? '').trim();
      if (txt) {
        try {
          out.props = JSON.parse(txt);
        } catch (err) { /* invalid JSON: skipped */ }
      }
    }
    if (Array.isArray(node.children) && node.children.length) {
      out.children = node.children.map((child) => this._nodeToPayload(child));
    }
    const merged = { ...extra };
    for (const [k, v] of Object.entries(out)) merged[k] = v;
    if (extra.props && typeof extra.props === 'object' && out.props && typeof out.props === 'object') {
      merged.props = { ...extra.props, ...out.props };
    }
    return merged;
  }

  _estimateHeight(node) {
    if (node.h !== undefined && node.h !== null) return num(node.h, 0);
    if (node.type !== 'text') return 0;
    const sizePx = node.pixel_size !== undefined ? num(node.pixel_size, 26) : num(node.size, 28) * 1.333;
    const w = num(node.w, 800);
    const charsPerLine = Math.max(4, Math.floor(w / Math.max(1, sizePx * 0.55)));
    let lines = 0;
    for (const line of String(node.text ?? '').split(/\r?\n/)) {
      lines += Math.max(1, Math.ceil(line.length / charsPerLine));
    }
    return Math.ceil(lines * sizePx * 1.3);
  }

  _nextNodeY() {
    let bottom = 12;
    for (const node of this._nodes) {
      const payloadNode = this._nodeToPayload(node);
      bottom = Math.max(bottom, num(payloadNode.y, 0) + this._estimateHeight(payloadNode));
    }
    return Math.round(bottom + 20);
  }

  // Build the full /notify request from the form. Sent as `payload`.
  _buildSimplePayload() {
    const v = this._simpleValues();
    const width = v.width;
    const children = [];
    let contentBottom = 0;
    for (const raw of this._nodes) {
      const node = this._nodeToPayload(raw);
      children.push(node);
      contentBottom = Math.max(contentBottom, num(node.y, 0) + this._estimateHeight(node));
    }
    const meta = this._jsonMeta;
    const height = meta && meta.height !== null && meta.height !== undefined
      ? Math.max(140, Math.ceil(num(meta.height, 200)))
      : Math.max(140, Math.ceil(contentBottom + 24));
    const root = {
      type: 'box',
      bg: '#0d0d12f0',
      radius: 28,
    };
    if (meta && meta.root && typeof meta.root === 'object') Object.assign(root, meta.root);
    const formEl = this.shadowRoot;
    const cardNum = (id) => {
      const txt = String(formEl.getElementById(id).value ?? '').trim();
      return txt !== '' && Number.isFinite(Number(txt)) ? Number(txt) : null;
    };
    const cw = cardNum('card-w');
    const ch = cardNum('card-h');
    if (cw !== null) root.w = Math.max(1, cw);
    else delete root.w;
    if (ch !== null) root.h = Math.max(1, ch);
    else delete root.h;
    const shadow = {};
    const sBlur = cardNum('card-shadow-blur');
    const sX = cardNum('card-shadow-x');
    const sY = cardNum('card-shadow-y');
    const sSpread = cardNum('card-shadow-spread');
    if (sBlur !== null) shadow.blur = sBlur;
    if (sX !== null) shadow.x = sX;
    if (sY !== null) shadow.y = sY;
    if (sSpread !== null) shadow.spread = sSpread;
    const sColor = String(formEl.getElementById('card-shadow-color').value ?? '').trim();
    if (sColor) shadow.color = sColor;
    if (Object.keys(shadow).length) root.shadow = shadow;
    else delete root.shadow;
    root.children = children;
    const payload = {
      duration: v.duration,
      w: width,
      h: height,
      anchor: v.anchor,
      level: v.level,
    };
    if (meta && meta.extra && typeof meta.extra === 'object') Object.assign(payload, meta.extra);
    payload.root = root;
    return payload;
  }

  _simpleServiceData() {
    const v = this._simpleValues();
    const data = { payload: this._buildSimplePayload(), ensure: v.ensure };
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
    this._scheduleSave();
  }

  _renderJson() {
    this._payloadEl.textContent = this._jsonEl.value;
    this._scheduleSave();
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
    this._scheduleSave();
  }

  // ---- templates -----------------------------------------------------------

  async _renderTemplateText(text) {
    if (typeof text !== 'string' || !(text.includes('{{') || text.includes('{%'))) return text;
    if (!this._hass) return text;
    try {
      if (this._hass.callWS) {
        const res = await this._hass.callWS({
          type: 'call_service',
          domain: 'tizen_notifier',
          service: 'render',
          service_data: { template: text },
          return_response: true,
        });
        const body = res && res.response !== undefined ? res.response : res;
        return body && body.text !== undefined ? String(body.text) : text;
      }
      if (this._hass.callService) {
        const res = await this._hass.callService('tizen_notifier', 'render', { template: text }, undefined, false, true);
        return res && res.text !== undefined ? String(res.text) : text;
      }
      return text;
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
