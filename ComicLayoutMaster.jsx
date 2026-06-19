import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { SplitSquareHorizontal, SplitSquareVertical, Trash2, Image as ImageIcon, Download, Upload, ZoomIn, ZoomOut, Maximize, Search, ChevronRight, Lock, Unlock, Palette, RotateCcw, X, Hexagon, Move } from 'lucide-react';

// --- UTILIDADES GEOMÉTRICAS Y MATEMÁTICAS ---
const lerp = (pA, pB, t) => ({
  x: pA.x + (pB.x - pA.x) * t,
  y: pA.y + (pB.y - pA.y) * t
});

const getCentroid = (poly) => {
  const sum = poly.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / poly.length, y: sum.y / poly.length };
};

const projectToSegment = (p, a, b) => {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (l2 === 0) return 0;
  const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  return Math.max(0, Math.min(1, t));
};

// Bug 11 fix: module-level constant — not recreated on every render
const ROOT_POLY = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];

// Bug 8 fix: calcLayout moved to module level (pure function, no component state)
const calcLayout = (node, poly) => {
  if (node.split === 'none') {
    return {
      panels: [{
        id: node.id, poly,
        image: node.image, imgX: node.imgX, imgY: node.imgY,
        imgScale: node.imgScale || 1,
        ccTemp: node.ccTemp || 0, ccTint: node.ccTint || 0, ccExp: node.ccExp || 0,
        origW: node.origW, origH: node.origH
      }],
      lines: []
    };
  }

  const [tl, tr, br, bl] = poly;
  let pt1, pt2, poly1, poly2, edge1, edge2;

  if (node.split === 'v') {
    pt1 = lerp(tl, tr, node.p1 / 100);
    pt2 = lerp(bl, br, node.p2 / 100);
    poly1 = [tl, pt1, pt2, bl];
    poly2 = [pt1, tr, br, pt2];
    edge1 = { a: tl, b: tr };
    edge2 = { a: bl, b: br };
  } else {
    pt1 = lerp(tl, bl, node.p1 / 100);
    pt2 = lerp(tr, br, node.p2 / 100);
    poly1 = [tl, tr, pt2, pt1];
    poly2 = [pt1, pt2, br, bl];
    edge1 = { a: tl, b: bl };
    edge2 = { a: tr, b: br };
  }

  const res1 = calcLayout(node.c1, poly1);
  const res2 = calcLayout(node.c2, poly2);

  return {
    panels: [...res1.panels, ...res2.panels],
    lines: [...res1.lines, ...res2.lines, { id: node.id, dir: node.split, p1: node.p1, p2: node.p2, pt1, pt2, edge1, edge2 }]
  };
};

// Pure tree traversal — module level so effects can capture it without stale closures
const updateProp = (node, id, props) => {
  if (node.id === id) return { ...node, ...props };
  if (node.split === 'none') return node;
  return { ...node, c1: updateProp(node.c1, id, props), c2: updateProp(node.c2, id, props) };
};

const getPolygonPoints = (cx, cy, size, sides, aspect) => {
  const points = [];
  const angleOffset = -Math.PI / 2;
  for (let i = 0; i < sides; i++) {
    const theta = angleOffset + (i * 2 * Math.PI) / sides;
    points.push({ x: cx + size * Math.cos(theta), y: cy + (size * aspect) * Math.sin(theta) });
  }
  return points;
};

const getFilterCSS = (tint = 0, exp = 0) => {
  const filters = [];
  if (exp !== 0) filters.push(`brightness(${100 + exp}%)`);
  if (tint !== 0) filters.push(`hue-rotate(${tint}deg)`);
  return filters.length > 0 ? filters.join(' ') : 'none';
};

// Bug 1 + Bug 3 fix: safe DOM download helper — appends to body, revokes Blob URL
const triggerDownload = (href, filename) => {
  const link = document.createElement('a');
  link.download = filename;
  link.href = href;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(href), 100);
};

// --- CONTROLADOR DE RESOLUCIÓN ---
const ResolutionNode = ({ resolution, setResolution }) => {
  const nodeRef = useRef(null);
  const dragOffset = useRef({ x: 0, y: 0 });
  const dragMode = useRef('free');
  const startAspect = useRef(1);
  const locks = useRef({ w: false, h: false });
  const [isDragging, setIsDragging] = useState(false);
  const [lockedW, setLockedW] = useState(false);
  const [lockedH, setLockedH] = useState(false);

  // Bug 10 fix: local string state so typing doesn't snap to 1 mid-entry
  const [inputW, setInputW] = useState(String(resolution.w));
  const [inputH, setInputH] = useState(String(resolution.h));
  useEffect(() => { setInputW(String(resolution.w)); }, [resolution.w]);
  useEffect(() => { setInputH(String(resolution.h)); }, [resolution.h]);

  // Bug 5 fix: sync lock refs via useEffect instead of manual assignment in onClick
  useEffect(() => { locks.current.w = lockedW; }, [lockedW]);
  useEffect(() => { locks.current.h = lockedH; }, [lockedH]);

  const maxRes = 5000;
  const visualSize = 200;

  const handlePointerDown = (e, mode) => {
    e.preventDefault(); e.stopPropagation(); e.target.setPointerCapture(e.pointerId);
    const rect = e.target.getBoundingClientRect();
    dragOffset.current = { x: e.clientX - (rect.left + rect.width / 2), y: e.clientY - (rect.top + rect.height / 2) };
    dragMode.current = mode;
    startAspect.current = resolution.w / resolution.h;
    setIsDragging(true);
  };

  const handlePointerMove = useCallback((e) => {
    if (!isDragging || !nodeRef.current) return;
    const rect = nodeRef.current.getBoundingClientRect();
    let x = Math.max(20, Math.min((e.clientX - dragOffset.current.x) - rect.left, visualSize));
    let y = Math.max(20, Math.min((e.clientY - dragOffset.current.y) - rect.top, visualSize));
    let newW = Math.round((x / visualSize) * maxRes);
    let newH = Math.round((y / visualSize) * maxRes);
    if (dragMode.current === 'scale') newH = Math.round(newW / startAspect.current);
    setResolution(prev => ({
      w: locks.current.w ? prev.w : newW,
      h: locks.current.h ? prev.h : newH
    }));
  }, [isDragging, setResolution]);

  // Bug 13 fix: same handler reused for onPointerCancel to stop stuck drags
  const handlePointerUp = useCallback((e) => {
    setIsDragging(false);
    if (e.target.hasPointerCapture(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
  }, []);

  return (
    <div className="bg-[#1e1e1e] border border-[#2d2d2d] rounded-lg p-4 w-full select-none shadow-xl z-50">
      <div className="flex justify-between items-center mb-4">
        <span className="text-xs font-bold text-[#8a8a8a] flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-blue-500"></span> master_resolution
        </span>
        <div className="text-right text-xs font-mono flex flex-col gap-1">
          <div className="flex items-center justify-end gap-1">
            {/* Bug 10 fix: commit on blur, not every keystroke */}
            <input
              type="number"
              value={inputW}
              onChange={(e) => setInputW(e.target.value)}
              onBlur={() => {
                const val = parseInt(inputW);
                if (val >= 1) setResolution(prev => ({ ...prev, w: val }));
                else setInputW(String(resolution.w));
              }}
              className="bg-[#0a0a0a] text-[#6495ED] w-14 text-right border border-[#333] rounded px-1 outline-none focus:border-blue-500"
            />
            {/* Bug 5 fix: onClick only updates state; useEffect syncs the ref */}
            <button onClick={() => setLockedW(v => !v)} className="text-neutral-500 hover:text-white transition-colors" title="Lock Width">
              {lockedW ? <Lock size={12} /> : <Unlock size={12} />}
            </button>
          </div>
          <div className="flex items-center justify-end gap-1">
            <input
              type="number"
              value={inputH}
              onChange={(e) => setInputH(e.target.value)}
              onBlur={() => {
                const val = parseInt(inputH);
                if (val >= 1) setResolution(prev => ({ ...prev, h: val }));
                else setInputH(String(resolution.h));
              }}
              className="bg-[#0a0a0a] text-[#F08080] w-14 text-right border border-[#333] rounded px-1 outline-none focus:border-red-500"
            />
            <button onClick={() => setLockedH(v => !v)} className="text-neutral-500 hover:text-white transition-colors" title="Lock Height">
              {lockedH ? <Lock size={12} /> : <Unlock size={12} />}
            </button>
          </div>
        </div>
      </div>
      <div className="flex justify-center mb-4">
        <div ref={nodeRef} className="relative bg-[#111111] rounded-md border border-[#222]" style={{ width: visualSize, height: visualSize, backgroundImage: 'radial-gradient(#333 1px, transparent 1px)', backgroundSize: '10px 10px' }}>
          <div className="absolute top-0 left-0 border border-[#6495ED] bg-[#6495ED]/10 pointer-events-none" style={{ width: (resolution.w / maxRes) * visualSize, height: (resolution.h / maxRes) * visualSize }}>
            <div className="absolute top-0 left-1/2 w-3 h-3 bg-[#F08080] rounded-full transform -translate-x-1/2 -translate-y-1/2 border-2 border-[#111]"></div>
          </div>
          {/* Bug 13 fix: onPointerCancel prevents stuck drags on window blur */}
          <div
            className="absolute w-8 h-8 bg-transparent cursor-ne-resize transform -translate-x-1/2 -translate-y-1/2 flex items-center justify-center touch-none z-10"
            style={{ left: (resolution.w / maxRes) * visualSize, top: 0 }}
            onPointerDown={(e) => handlePointerDown(e, 'scale')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <div className="w-4 h-4 bg-white rounded-full border-2 border-[#111] pointer-events-none shadow-lg shadow-white/50"></div>
          </div>
          <div
            className="absolute w-8 h-8 bg-transparent cursor-se-resize transform -translate-x-1/2 -translate-y-1/2 flex items-center justify-center touch-none z-10"
            style={{ left: (resolution.w / maxRes) * visualSize, top: (resolution.h / maxRes) * visualSize }}
            onPointerDown={(e) => handlePointerDown(e, 'free')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <div className="w-4 h-4 bg-[#6495ED] rounded-full border-2 border-[#111] pointer-events-none shadow-lg shadow-blue-500/50"></div>
          </div>
        </div>
      </div>
      <div className="text-center text-[#8a8a8a] text-[10px] font-mono">{resolution.w} × {resolution.h}</div>
    </div>
  );
};

// --- APP PRINCIPAL ---
export default function ComicGeometryMaster() {
  const [resolution, setResolution] = useState({ w: 872, h: 977 });
  const containerRef = useRef(null);
  const fileInputRef = useRef(null);

  const [tree, setTree] = useState({ id: 'root', split: 'none' });
  const [hoverNode, setHoverNode] = useState(null);
  const [dragState, setDragState] = useState(null);
  const [imgDragState, setImgDragState] = useState(null);
  const [insertDragState, setInsertDragState] = useState(null);

  const [ccPanelId, setCcPanelId] = useState(null);
  const [styleOpts, setStyleOpts] = useState({ color: '#000000', width: 6, bg: '#ffffff', outerBorder: true });
  const [versionName, setVersionName] = useState('Comic_v1');
  const [copiedPanel, setCopiedPanel] = useState(null);
  const [watermark, setWatermark] = useState({ src: null, scale: 20, opacity: 80 });
  const watermarkInputRef = useRef(null);
  const [floatingInsert, setFloatingInsert] = useState(null);

  // --- HISTORIAL (UNDO / REDO) ---
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const currentStateRef = useRef({ tree, floatingInsert });

  useEffect(() => { currentStateRef.current = { tree, floatingInsert }; }, [tree, floatingInsert]);

  const pushHistory = useCallback(() => {
    setPast(prev => [...prev, JSON.parse(JSON.stringify(currentStateRef.current))].slice(-30));
    setFuture([]);
  }, []);

  const handleUndo = useCallback(() => {
    setPast(prev => {
      if (prev.length === 0) return prev;
      const newPast = [...prev];
      const lastState = newPast.pop();
      setFuture(f => [JSON.parse(JSON.stringify(currentStateRef.current)), ...f]);
      setTree(lastState.tree);
      setFloatingInsert(lastState.floatingInsert);
      return newPast;
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture(prev => {
      if (prev.length === 0) return prev;
      const newFuture = [...prev];
      const nextState = newFuture.shift();
      setPast(p => [...p, JSON.parse(JSON.stringify(currentStateRef.current))]);
      setTree(nextState.tree);
      setFloatingInsert(nextState.floatingInsert);
      return newFuture;
    });
  }, []);

  // Bug 4 fix: refs mirror volatile state so global listeners don't need them in deps
  const treeRef = useRef(tree);
  const floatingInsertRef = useRef(floatingInsert);
  const hoverNodeRef = useRef(hoverNode);
  useEffect(() => { treeRef.current = tree; }, [tree]);
  useEffect(() => { floatingInsertRef.current = floatingInsert; }, [floatingInsert]);
  useEffect(() => { hoverNodeRef.current = hoverNode; }, [hoverNode]);

  const [fitScale, setFitScale] = useState(1);
  const [zoom, setZoom] = useState({ mode: 'fit', val: 1 });
  const [isZoomBarOpen, setIsZoomBarOpen] = useState(true);

  const handleImageUpload = useCallback((id, file) => {
    if (!file || !file.type.startsWith('image/')) return;
    pushHistory();
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const payload = { image: e.target.result, imgX: 0, imgY: 0, imgScale: 1, ccTemp: 0, ccTint: 0, ccExp: 0, origW: img.width, origH: img.height };
        if (id === 'floating_insert') setFloatingInsert(prev => ({ ...prev, ...payload }));
        else setTree(prev => updateProp(prev, id, payload));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }, [pushHistory]);

  // Portapapeles Nativo — uses hoverNodeRef so hoverNode not in deps
  useEffect(() => {
    const handlePaste = (e) => {
      const id = hoverNodeRef.current;
      if (id && e.clipboardData.files.length > 0) {
        e.preventDefault();
        handleImageUpload(id, e.clipboardData.files[0]);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleImageUpload]);

  // Bug 4 fix: keydown handler reads volatile state via refs; deps only include stable values
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo(); else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault(); handleRedo(); return;
      }

      const id = hoverNodeRef.current;

      if ((e.key === 'Delete' || e.key === 'Backspace') && id) {
        e.preventDefault();
        pushHistory();
        if (id === 'floating_insert') setFloatingInsert(prev => prev ? { ...prev, image: null } : null);
        else setTree(prev => updateProp(prev, id, { image: null }));
        return;
      }

      const findNode = (node, targetId) => {
        if (targetId === 'floating_insert') return floatingInsertRef.current;
        if (node.id === targetId) return node;
        if (node.split === 'none') return null;
        return findNode(node.c1, targetId) || findNode(node.c2, targetId);
      };

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && id) {
        e.preventDefault();
        const node = findNode(treeRef.current, id);
        if (node && node.image) setCopiedPanel({ image: node.image, imgX: node.imgX, imgY: node.imgY, imgScale: node.imgScale, origW: node.origW, origH: node.origH });
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && id && copiedPanel) {
        e.preventDefault();
        pushHistory();
        if (id === 'floating_insert') setFloatingInsert(prev => ({ ...prev, ...copiedPanel }));
        else setTree(prev => updateProp(prev, id, { ...copiedPanel }));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [copiedPanel, handleUndo, handleRedo, pushHistory]); // tree, floatingInsert, hoverNode removed — via refs

  // ZOOM Y RESIZE
  useEffect(() => {
    const handleResize = () => {
      const isMobile = window.innerWidth < 768;
      const availableW = window.innerWidth - (isMobile ? 32 : 360) - 64;
      const availableH = window.innerHeight - (isMobile ? 120 : 64) - 64;
      setFitScale(Math.min(1, availableW / resolution.w, availableH / resolution.h));
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [resolution.w, resolution.h]);

  const displayScale = zoom.mode === 'fit' ? fitScale : zoom.val;
  const handleZoomIn = () => setZoom({ mode: 'custom', val: Math.min(5, displayScale + 0.1) });
  const handleZoomOut = () => setZoom({ mode: 'custom', val: Math.max(0.1, displayScale - 0.1) });
  const handleZoomFit = () => setZoom({ mode: 'fit', val: 1 });
  const handleZoom100 = () => setZoom({ mode: 'custom', val: 1 });

  // Bug 6 fix: non-passive wheel listener — preventDefault works reliably
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e) => {
      const id = hoverNodeRef.current;
      if (!id) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.05 : 0.05;
      if (id === 'floating_insert') {
        setFloatingInsert(prev => {
          if (!prev?.image) return prev;
          return { ...prev, imgScale: Math.max(0.1, (prev.imgScale || 1) + delta) };
        });
      } else {
        setTree(prev => {
          const find = (n, nid) => { if (n.id === nid) return n; if (n.split === 'none') return null; return find(n.c1, nid) || find(n.c2, nid); };
          const node = find(prev, id);
          if (!node?.image) return prev;
          return updateProp(prev, id, { imgScale: Math.max(0.1, (node.imgScale || 1) + delta) });
        });
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []); // empty — all volatile values accessed via refs or functional setters

  // Bug 8 fix: useMemo so calcLayout only runs when the tree changes
  const layout = useMemo(() => calcLayout(tree, ROOT_POLY), [tree]);

  // Modificadores del árbol
  const splitNode = (id, dir) => {
    pushHistory();
    const targetPanel = layout.panels.find(p => p.id === id);
    let newP1 = 50, newP2 = 50;
    if (targetPanel) {
      const poly = targetPanel.poly;
      const C = getCentroid(poly);
      const [tl, tr, br, bl] = poly;
      const safeT = (target, a, b) => Math.abs(b - a) < 0.0001 ? 0.5 : Math.max(0, Math.min(1, (target - a) / (b - a)));
      if (dir === 'h') { newP1 = safeT(C.y, tl.y, bl.y) * 100; newP2 = safeT(C.y, tr.y, br.y) * 100; }
      else { newP1 = safeT(C.x, tl.x, tr.x) * 100; newP2 = safeT(C.x, bl.x, br.x) * 100; }
    }
    const update = (node) => {
      if (node.id === id) return {
        ...node, split: dir, p1: newP1, p2: newP2, image: null,
        // Bug 9 fix: substr → substring
        c1: { id: Math.random().toString(36).substring(2, 11), split: 'none', image: node.image, imgX: node.imgX, imgY: node.imgY, imgScale: node.imgScale || 1, ccTemp: node.ccTemp || 0, ccTint: node.ccTint || 0, ccExp: node.ccExp || 0, origW: node.origW, origH: node.origH },
        c2: { id: Math.random().toString(36).substring(2, 11), split: 'none' }
      };
      if (node.split === 'none') return node;
      return { ...node, c1: update(node.c1), c2: update(node.c2) };
    };
    setTree(update(tree));
    setHoverNode(null); setCcPanelId(null);
  };

  const deleteNode = (idToRemove) => {
    pushHistory();
    const del = (node) => {
      if (node.id === idToRemove) return null;
      if (node.split === 'none') return node;
      if (node.c1.id === idToRemove) return node.c2;
      if (node.c2.id === idToRemove) return node.c1;
      return { ...node, c1: del(node.c1), c2: del(node.c2) };
    };
    setTree(del(tree) || { id: 'root', split: 'none' });
    setHoverNode(null); setCcPanelId(null);
  };

  // --- EXPORTAR E IMPORTAR ---
  const exportJSON = () => {
    const data = { version: versionName, resolution, styleOpts, tree, watermark, floatingInsert };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    // Bug 1 + Bug 3 fix: triggerDownload appends to DOM and revokes Blob URL
    triggerDownload(url, `${versionName || 'comic_layout'}_${resolution.w}x${resolution.h}.json`);
  };

  const importJSON = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (data.resolution) setResolution(data.resolution);
        if (data.styleOpts) setStyleOpts(data.styleOpts);
        if (data.tree) setTree(data.tree);
        if (data.version) setVersionName(data.version);
        if (data.watermark) setWatermark({ opacity: 80, ...data.watermark });
        if (data.floatingInsert !== undefined) setFloatingInsert(data.floatingInsert);
      } catch (err) { alert('Archivo JSON inválido.'); }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const exportComic = async (format) => {
    const canvas = document.createElement('canvas');
    canvas.width = resolution.w; canvas.height = resolution.h;
    const ctx = canvas.getContext('2d');
    const pxX = (val) => (val / 100) * canvas.width;
    const pxY = (val) => (val / 100) * canvas.height;

    ctx.fillStyle = styleOpts.color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const drawPanelToCanvas = async (panel, isInsert = false) => {
      ctx.save();
      ctx.beginPath();
      const polyToDraw = isInsert
        ? getPolygonPoints(panel.x, panel.y, panel.size, panel.sides, resolution.w / resolution.h)
        : panel.poly;
      polyToDraw.forEach((p, i) => { if (i === 0) ctx.moveTo(pxX(p.x), pxY(p.y)); else ctx.lineTo(pxX(p.x), pxY(p.y)); });
      ctx.closePath();
      ctx.clip();
      ctx.fillStyle = styleOpts.bg;
      ctx.fill();

      if (panel.image) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const xs = polyToDraw.map(p => p.x), ys = polyToDraw.map(p => p.y);
            const minX = Math.min(...xs), minY = Math.min(...ys);
            const boxW = Math.max(...xs) - minX, boxH = Math.max(...ys) - minY;
            const boxW_px = (boxW / 100) * canvas.width, boxH_px = (boxH / 100) * canvas.height;
            const coverScale = Math.max(boxW_px / img.width, boxH_px / img.height);
            const finalW_px = img.width * coverScale * (panel.imgScale || 1);
            const finalH_px = img.height * coverScale * (panel.imgScale || 1);
            const cx_px = (minX + boxW / 2) / 100 * canvas.width;
            const cy_px = (minY + boxH / 2) / 100 * canvas.height;
            const drawX = cx_px + (panel.imgX || 0) - finalW_px / 2;
            const drawY = cy_px + (panel.imgY || 0) - finalH_px / 2;

            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (panel.ccTint || panel.ccExp) ctx.filter = getFilterCSS(panel.ccTint, panel.ccExp);
            ctx.drawImage(img, drawX, drawY, finalW_px, finalH_px);
            ctx.filter = 'none';

            if (panel.ccTemp) {
              ctx.globalCompositeOperation = 'color';
              ctx.fillStyle = panel.ccTemp > 0 ? '#ff8c00' : '#008cff';
              ctx.globalAlpha = Math.abs(panel.ccTemp) * 0.006;
              // Bug 12 fix: fill the full canvas — ctx.clip() already contains it to the panel
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.globalAlpha = 1.0;
              ctx.globalCompositeOperation = 'source-over';
            }
            resolve();
          };
          img.src = panel.image;
        });
      }
      if (isInsert) {
        ctx.strokeStyle = styleOpts.color; ctx.lineWidth = styleOpts.width;
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      }
      ctx.restore();
    };

    for (const panel of layout.panels) await drawPanelToCanvas(panel, false);

    ctx.strokeStyle = styleOpts.color; ctx.lineWidth = styleOpts.width; ctx.lineCap = 'round';
    for (const line of layout.lines) {
      ctx.beginPath();
      ctx.moveTo(pxX(line.pt1.x), pxY(line.pt1.y));
      ctx.lineTo(pxX(line.pt2.x), pxY(line.pt2.y));
      ctx.stroke();
    }

    if (floatingInsert) await drawPanelToCanvas(floatingInsert, true);

    if (styleOpts.outerBorder) {
      ctx.strokeStyle = styleOpts.color; ctx.lineWidth = styleOpts.width;
      const halfW = styleOpts.width / 2;
      ctx.strokeRect(halfW, halfW, canvas.width - styleOpts.width, canvas.height - styleOpts.width);
    }

    if (watermark.src) {
      await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const wmWidth = (watermark.scale / 100) * canvas.width;
          const wmHeight = (img.height / img.width) * wmWidth;
          ctx.globalAlpha = watermark.opacity / 100;
          ctx.drawImage(img, canvas.width - wmWidth - canvas.width * 0.04, canvas.height - wmHeight - canvas.height * 0.04, wmWidth, wmHeight);
          ctx.globalAlpha = 1.0; resolve();
        };
        img.src = watermark.src;
      });
    }

    // Bug 1 + Bug 3 + Bug 7 fix: triggerDownload; exportJSON() call removed to avoid blocked second download
    triggerDownload(
      canvas.toDataURL(`image/${format}`, 1.0),
      `${versionName || 'comic_layout'}_${resolution.w}x${resolution.h}.${format}`
    );
  };

  // LÓGICA DE EVENTOS VECTORIALES
  const handlePointerMove = useCallback((e) => {
    if (dragState && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const mouseX = ((e.clientX - rect.left) / rect.width) * 100;
      const mouseY = ((e.clientY - rect.top) / rect.height) * 100;
      const mouseP = { x: mouseX, y: mouseY };
      let newProps = {};
      if (dragState.prop === 'p1') newProps.p1 = projectToSegment(mouseP, dragState.edge1.a, dragState.edge1.b) * 100;
      else if (dragState.prop === 'p2') newProps.p2 = projectToSegment(mouseP, dragState.edge2.a, dragState.edge2.b) * 100;
      else if (dragState.prop === 'both') {
        const dx = mouseX - dragState.startMouse.x, dy = mouseY - dragState.startMouse.y;
        newProps.p1 = projectToSegment({ x: dragState.startPt1.x + dx, y: dragState.startPt1.y + dy }, dragState.edge1.a, dragState.edge1.b) * 100;
        newProps.p2 = projectToSegment({ x: dragState.startPt2.x + dx, y: dragState.startPt2.y + dy }, dragState.edge2.a, dragState.edge2.b) * 100;
      }
      setTree(prev => updateProp(prev, dragState.id, newProps));
    } else if (insertDragState && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const dx = ((e.clientX - insertDragState.startMouseX) / rect.width) * 100;
      const dy = ((e.clientY - insertDragState.startMouseY) / rect.height) * 100;
      setFloatingInsert(prev => ({
        ...prev,
        x: Math.max(0, Math.min(100, insertDragState.initX + dx)),
        y: Math.max(0, Math.min(100, insertDragState.initY + dy))
      }));
    } else if (imgDragState) {
      const dx = (e.clientX - imgDragState.startMouseX) / displayScale;
      const dy = (e.clientY - imgDragState.startMouseY) / displayScale;
      if (imgDragState.id === 'floating_insert') setFloatingInsert(prev => ({ ...prev, imgX: imgDragState.initX + dx, imgY: imgDragState.initY + dy }));
      else setTree(prev => updateProp(prev, imgDragState.id, { imgX: imgDragState.initX + dx, imgY: imgDragState.initY + dy }));
    }
  }, [dragState, imgDragState, insertDragState, displayScale]);

  const handlePointerUp = useCallback(() => { setDragState(null); setImgDragState(null); setInsertDragState(null); }, []);

  useEffect(() => {
    if (dragState || imgDragState || insertDragState) {
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
    }
    return () => { window.removeEventListener('pointermove', handlePointerMove); window.removeEventListener('pointerup', handlePointerUp); };
  }, [dragState, imgDragState, insertDragState, handlePointerMove, handlePointerUp]);

  return (
    <div className="flex flex-col md:flex-row h-screen bg-[#111111] text-white font-sans overflow-hidden">

      {/* SIDEBAR */}
      <div className="w-full md:w-[320px] bg-[#1a1a1a] border-b md:border-r border-[#2d2d2d] p-4 flex flex-col gap-4 z-20 shadow-2xl shrink-0 overflow-y-auto custom-scroll relative pb-20">
        <div className="flex justify-between items-center mb-1">
          <h2 className="text-sm font-bold text-neutral-400 tracking-widest uppercase">📐 Resolución</h2>
          <div className="flex gap-2">
            <button onClick={handleUndo} disabled={past.length === 0} className="p-2 bg-[#2d2d2d] hover:bg-[#3d3d3d] disabled:opacity-50 text-neutral-300 rounded-md text-xs font-bold transition-colors" title="Deshacer (Ctrl+Z)">Undo</button>
            <button onClick={handleRedo} disabled={future.length === 0} className="p-2 bg-[#2d2d2d] hover:bg-[#3d3d3d] disabled:opacity-50 text-neutral-300 rounded-md text-xs font-bold transition-colors" title="Rehacer (Ctrl+Y)">Redo</button>
            <button onClick={() => { pushHistory(); setTree({ id: 'root', split: 'none' }); }} className="p-2 bg-red-900/30 active:bg-red-900 text-red-400 rounded-md text-xs font-bold transition-colors">Reset</button>
          </div>
        </div>
        <ResolutionNode resolution={resolution} setResolution={setResolution} />

        {/* EXPORTACIÓN Y VERSIONADO */}
        <div className="mt-2 border border-green-500/40 bg-[#16221b] p-4 rounded-lg shadow-lg">
          <h2 className="text-xs font-bold text-green-400 tracking-widest uppercase mb-4 flex items-center gap-2">💾 Versiones & Exportar</h2>
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-1">
              <span className="text-[#a0a0a0]">Nombre de la Versión</span>
              <input type="text" value={versionName} onChange={e => setVersionName(e.target.value)} className="bg-[#0a0a0a] border border-[#333] rounded px-2 py-1.5 text-white outline-none focus:border-green-500 transition-colors" placeholder="ej. Comic_Pagina_1" />
            </div>
            <div className="grid grid-cols-2 gap-2 mt-2">
              <button onClick={() => exportComic('png')} className="flex items-center justify-center gap-1 bg-blue-600 hover:bg-blue-500 text-white py-1.5 rounded transition-colors"><Download size={14} /> PNG</button>
              <button onClick={() => exportComic('jpeg')} className="flex items-center justify-center gap-1 bg-purple-600 hover:bg-purple-500 text-white py-1.5 rounded transition-colors"><Download size={14} /> JPG</button>
            </div>
            <div className="border-t border-[#2d2d2d] mt-1 pt-3 flex flex-col gap-2">
              <button onClick={exportJSON} className="w-full flex items-center justify-center gap-2 bg-green-700/50 hover:bg-green-700 text-white py-1.5 rounded transition-colors"><Download size={14} /> Guardar JSON</button>
              <input type="file" accept=".json" ref={fileInputRef} onChange={importJSON} className="hidden" />
              <button onClick={() => fileInputRef.current?.click()} className="w-full flex items-center justify-center gap-2 bg-[#2d2d2d] hover:bg-[#3d3d3d] text-white py-1.5 rounded transition-colors"><Upload size={14} /> Importar JSON</button>
            </div>
          </div>
        </div>

        {/* INSERT FLOTANTE */}
        <div className="mt-2 border border-orange-500/40 bg-[#221a16] p-4 rounded-lg shadow-lg">
          <h2 className="text-xs font-bold text-orange-400 tracking-widest uppercase mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2"><Hexagon size={14} /> Insert Flotante</div>
            {!floatingInsert && (
              <button onClick={() => { pushHistory(); setFloatingInsert({ id: 'floating_insert', sides: 3, size: 25, x: 50, y: 50, image: null, imgX: 0, imgY: 0, imgScale: 1, ccTemp: 0, ccTint: 0, ccExp: 0 }); }} className="bg-orange-600 hover:bg-orange-500 text-white px-2 py-1 rounded text-[10px] transition-colors">Añadir</button>
            )}
          </h2>
          {floatingInsert ? (
            <div className="flex flex-col gap-3 text-xs font-medium">
              <div className="flex justify-between items-center">
                <span className="text-[#a0a0a0]">Forma (Lados: {floatingInsert.sides})</span>
                {/* Bug 2 fix: pushHistory on pointerDown (once per drag), not onChange (every frame) */}
                <input type="range" min="3" max="12" value={floatingInsert.sides}
                  onPointerDown={pushHistory}
                  onChange={(e) => setFloatingInsert(prev => ({ ...prev, sides: parseInt(e.target.value) }))}
                  className="w-24 accent-orange-500 cursor-pointer" />
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[#a0a0a0]">Escala ({floatingInsert.size}%)</span>
                <input type="range" min="10" max="80" value={floatingInsert.size}
                  onPointerDown={pushHistory}
                  onChange={(e) => setFloatingInsert(prev => ({ ...prev, size: parseInt(e.target.value) }))}
                  className="w-24 accent-orange-500 cursor-pointer" />
              </div>
            </div>
          ) : (
            <p className="text-[10px] text-neutral-500">Agrega un panel flotante que no afecta el grid.</p>
          )}
        </div>

        {/* ESTILOS DE LÍNEA */}
        <div className="mt-2 border border-blue-500/40 bg-[#161b22] p-4 rounded-lg shadow-lg">
          <h2 className="text-xs font-bold text-blue-400 tracking-widest uppercase mb-4 flex items-center gap-2">🎨 Estilos de Línea</h2>
          <div className="flex flex-col gap-4 text-xs font-medium">
            <div className="flex justify-between items-center">
              <span className="text-[#a0a0a0]">Color</span>
              <div className="flex gap-1 bg-[#0a0a0a] p-1 rounded border border-[#333]">
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, color: '#000000' }); }} className={`px-3 py-1 rounded transition-colors ${styleOpts.color === '#000000' ? 'bg-[#2d2d2d] text-white shadow' : 'text-[#8a8a8a] hover:text-white'}`}>Negro</button>
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, color: '#ffffff' }); }} className={`px-3 py-1 rounded transition-colors ${styleOpts.color === '#ffffff' ? 'bg-[#2d2d2d] text-white shadow' : 'text-[#8a8a8a] hover:text-white'}`}>Blanco</button>
              </div>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#a0a0a0]">Grosor ({styleOpts.width}px)</span>
              {/* Bug 2 fix: pushHistory on pointerDown */}
              <input type="range" min="0" max="48" value={styleOpts.width}
                onPointerDown={pushHistory}
                onChange={(e) => setStyleOpts({ ...styleOpts, width: +e.target.value })}
                className="w-24 accent-blue-500 cursor-pointer" />
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#a0a0a0]">Borde Exterior</span>
              <div className="flex gap-1 bg-[#0a0a0a] p-1 rounded border border-[#333]">
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, outerBorder: true }); }} className={`px-3 py-1 rounded transition-colors ${styleOpts.outerBorder ? 'bg-blue-600 text-white shadow' : 'text-[#8a8a8a] hover:text-white'}`}>On</button>
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, outerBorder: false }); }} className={`px-3 py-1 rounded transition-colors ${!styleOpts.outerBorder ? 'bg-red-900/50 text-red-400 shadow' : 'text-[#8a8a8a] hover:text-white'}`}>Off</button>
              </div>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#a0a0a0]">Fondo Vacío</span>
              <div className="flex gap-1 bg-[#0a0a0a] p-1 rounded border border-[#333]">
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, bg: '#ffffff' }); }} className={`px-3 py-1 rounded transition-colors ${styleOpts.bg === '#ffffff' ? 'bg-[#2d2d2d] text-white shadow' : 'text-[#8a8a8a] hover:text-white'}`}>Claro</button>
                <button onClick={() => { pushHistory(); setStyleOpts({ ...styleOpts, bg: '#000000' }); }} className={`px-3 py-1 rounded transition-colors ${styleOpts.bg === '#000000' ? 'bg-[#2d2d2d] text-white shadow' : 'text-[#8a8a8a] hover:text-white'}`}>Oscuro</button>
              </div>
            </div>
          </div>
        </div>

        {/* MARCA DE AGUA */}
        <div className="mt-2 border border-purple-500/40 bg-[#161622] p-4 rounded-lg shadow-lg mb-8">
          <h2 className="text-xs font-bold text-purple-400 tracking-widest uppercase mb-4 flex items-center gap-2">✨ Marca de Agua</h2>
          <div className="flex flex-col gap-3 text-xs font-medium">
            <div
              className="border-2 border-dashed border-[#333] rounded-lg p-3 text-center cursor-pointer hover:border-purple-500 transition-colors"
              onClick={() => watermarkInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files[0];
                if (file && file.type.startsWith('image/')) {
                  pushHistory();
                  const reader = new FileReader();
                  reader.onload = (ev) => setWatermark(prev => ({ ...prev, src: ev.target.result }));
                  reader.readAsDataURL(file);
                }
              }}
            >
              <input type="file" accept="image/*" ref={watermarkInputRef} className="hidden" onChange={(e) => {
                const file = e.target.files[0];
                if (file) {
                  pushHistory();
                  const reader = new FileReader();
                  reader.onload = (ev) => setWatermark(prev => ({ ...prev, src: ev.target.result }));
                  reader.readAsDataURL(file);
                }
                e.target.value = '';
              }} />
              {watermark.src ? <img src={watermark.src} alt="Watermark" className="max-h-10 mx-auto object-contain" /> : <span className="text-[#a0a0a0]">Click o arrastra tu logo aquí</span>}
            </div>
            {watermark.src && (
              <>
                <div className="flex justify-between items-center">
                  <span className="text-[#a0a0a0]">Tamaño ({watermark.scale}%)</span>
                  {/* Bug 2 fix */}
                  <input type="range" min="5" max="100" value={watermark.scale}
                    onPointerDown={pushHistory}
                    onChange={(e) => setWatermark(prev => ({ ...prev, scale: +e.target.value }))}
                    className="w-24 accent-purple-500 cursor-pointer" />
                </div>
                <div className="flex justify-between items-center mt-1">
                  <span className="text-[#a0a0a0]">Opacidad ({watermark.opacity}%)</span>
                  <input type="range" min="0" max="100" value={watermark.opacity}
                    onPointerDown={pushHistory}
                    onChange={(e) => setWatermark(prev => ({ ...prev, opacity: +e.target.value }))}
                    className="w-24 accent-purple-500 cursor-pointer" />
                </div>
                <button onClick={() => { pushHistory(); setWatermark({ src: null, scale: 20, opacity: 80 }); }} className="text-red-400 hover:text-red-300 text-right mt-2 w-full text-xs transition-colors">Quitar Logo</button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ÁREA DE TRABAJO */}
      <div className="flex-1 relative overflow-auto custom-scroll" onMouseLeave={() => { setHoverNode(null); setCcPanelId(null); }} style={{ backgroundImage: 'radial-gradient(#222 1px, transparent 1px)', backgroundSize: '30px 30px' }}>
        <div className="min-w-full min-h-full flex items-center justify-center p-8">
          <div style={{ width: resolution.w * displayScale, height: resolution.h * displayScale, position: 'relative' }}>
            <div
              ref={containerRef}
              className="shadow-[0_0_50px_rgba(0,0,0,0.8)] transition-all duration-200 overflow-hidden absolute top-0 left-0"
              style={{ width: `${resolution.w}px`, height: `${resolution.h}px`, transform: `scale(${displayScale})`, transformOrigin: 'top left', backgroundColor: styleOpts.color, border: styleOpts.outerBorder ? `${styleOpts.width}px solid ${styleOpts.color}` : 'none', boxSizing: 'border-box' }}
            >
              {/* PANELES DEL LAYOUT */}
              {layout.panels.map(panel => {
                const clipPath = `polygon(${panel.poly.map(p => `${p.x}% ${p.y}%`).join(', ')})`;
                const centroid = getCentroid(panel.poly);
                const isHover = hoverNode === panel.id;
                const xs = panel.poly.map(p => p.x), ys = panel.poly.map(p => p.y);
                const minX = Math.min(...xs), minY = Math.min(...ys);
                const boxW = Math.max(...xs) - minX, boxH = Math.max(...ys) - minY;
                const origW = panel.origW || 1000, origH = panel.origH || 1000;
                const boxW_px = (boxW / 100) * resolution.w, boxH_px = (boxH / 100) * resolution.h;
                const coverScale = Math.max(boxW_px / origW, boxH_px / origH);
                const finalW_px = origW * coverScale * (panel.imgScale || 1);
                const finalH_px = origH * coverScale * (panel.imgScale || 1);
                const cx_px = (minX + boxW / 2) / 100 * resolution.w;
                const cy_px = (minY + boxH / 2) / 100 * resolution.h;
                const centerX_px = cx_px + (panel.imgX || 0);
                const centerY_px = cy_px + (panel.imgY || 0);
                const left_pct = ((centerX_px - finalW_px / 2) / resolution.w) * 100;
                const top_pct = ((centerY_px - finalH_px / 2) / resolution.h) * 100;
                const width_pct = (finalW_px / resolution.w) * 100;
                const height_pct = (finalH_px / resolution.h) * 100;

                return (
                  <div key={panel.id} className="absolute inset-0 z-0 pointer-events-none">
                    {/* Bug 6 fix: onWheel removed — handled by non-passive containerRef listener */}
                    <div
                      className={`absolute inset-0 transition-all cursor-pointer pointer-events-auto ${isHover && !panel.image ? 'opacity-80' : ''}`}
                      style={{ clipPath, backgroundColor: panel.image ? 'transparent' : styleOpts.bg }}
                      onMouseEnter={() => setHoverNode(panel.id)}
                      onDragOver={(e) => { e.preventDefault(); setHoverNode(panel.id); }}
                      onDrop={(e) => { e.preventDefault(); handleImageUpload(panel.id, e.dataTransfer.files[0]); }}
                    >
                      {panel.image ? (
                        <>
                          <img
                            src={panel.image} alt="panel"
                            className="absolute select-none pointer-events-auto max-w-none"
                            style={{ position: 'absolute', left: `${left_pct}%`, top: `${top_pct}%`, width: `${width_pct}%`, height: `${height_pct}%`, cursor: imgDragState?.id === panel.id ? 'grabbing' : 'grab', filter: getFilterCSS(panel.ccTint, panel.ccExp) }}
                            draggable="false"
                            onPointerDown={(e) => {
                              e.preventDefault(); e.stopPropagation();
                              pushHistory();
                              setImgDragState({ id: panel.id, startMouseX: e.clientX, startMouseY: e.clientY, initX: panel.imgX || 0, initY: panel.imgY || 0 });
                            }}
                          />
                          {panel.ccTemp !== 0 && panel.ccTemp !== undefined && (
                            <div className="absolute pointer-events-none mix-blend-color" style={{ left: `${left_pct}%`, top: `${top_pct}%`, width: `${width_pct}%`, height: `${height_pct}%`, backgroundColor: panel.ccTemp > 0 ? '#ff8c00' : '#008cff', opacity: Math.abs(panel.ccTemp) * 0.006 }} />
                          )}
                        </>
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center text-neutral-300"><ImageIcon size={48} className="opacity-30" /></div>
                      )}
                    </div>

                    {/* MENÚ FLOTANTE */}
                    <div
                      className={`absolute transform -translate-x-1/2 -translate-y-1/2 flex gap-2 bg-black/95 backdrop-blur-md p-2 rounded-2xl transition-all duration-200 shadow-2xl border border-neutral-800 z-50 pointer-events-auto ${isHover || ccPanelId === panel.id ? 'opacity-100 scale-100' : 'opacity-0 scale-90 pointer-events-none'}`}
                      style={{ left: `${centroid.x}%`, top: `${centroid.y}%` }}
                      onMouseEnter={() => setHoverNode(panel.id)}
                    >
                      {ccPanelId === panel.id ? (
                        <div className="flex flex-col gap-2 p-2 w-48">
                          <div className="flex justify-between items-center border-b border-neutral-800 pb-1 mb-1">
                            <span className="text-[10px] text-blue-400 font-bold tracking-widest">COLOR NODE</span>
                            <div className="flex gap-2">
                              <button onClick={(e) => { e.stopPropagation(); pushHistory(); setTree(prev => updateProp(prev, panel.id, { ccTemp: 0, ccTint: 0, ccExp: 0 })); }} className="text-neutral-400 hover:text-white transition-colors" title="Reset All"><RotateCcw size={12} /></button>
                              <button onClick={(e) => { e.stopPropagation(); setCcPanelId(null); }} className="text-red-400 hover:text-red-300 transition-colors" title="Cerrar"><X size={12} /></button>
                            </div>
                          </div>
                          {/* Bug 2 fix: CC sliders push history on pointerDown */}
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">TMP</span>
                            <input type="range" min="-50" max="50" value={panel.ccTemp || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setTree(prev => updateProp(prev, panel.id, { ccTemp: parseInt(e.target.value) }))}
                              className="flex-1 accent-blue-400 cursor-pointer" />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">TNT</span>
                            <input type="range" min="-50" max="50" value={panel.ccTint || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setTree(prev => updateProp(prev, panel.id, { ccTint: parseInt(e.target.value) }))}
                              className="flex-1 accent-purple-400 cursor-pointer" />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">EXP</span>
                            <input type="range" min="-50" max="50" value={panel.ccExp || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setTree(prev => updateProp(prev, panel.id, { ccExp: parseInt(e.target.value) }))}
                              className="flex-1 accent-yellow-400 cursor-pointer" />
                          </div>
                        </div>
                      ) : (
                        <>
                          {panel.image && (
                            <>
                              <button onClick={(e) => { e.stopPropagation(); setCcPanelId(panel.id); }} className="p-3 hover:bg-neutral-800 rounded-xl text-blue-400 hover:text-blue-300 transition-colors" title="Color Correction"><Palette size={20} /></button>
                              <button onClick={(e) => { e.stopPropagation(); pushHistory(); setTree(prev => updateProp(prev, panel.id, { imgScale: 1 / coverScale, imgX: 0, imgY: 0 })); }} className="p-3 hover:bg-neutral-800 rounded-xl text-white font-bold text-xs flex items-center justify-center transition-colors" title="1:1 (Resolución Real)">1:1</button>
                              <div className="w-[1px] bg-neutral-700 mx-1 h-6 self-center"></div>
                            </>
                          )}
                          <button onClick={(e) => { e.stopPropagation(); splitNode(panel.id, 'h'); }} className="p-3 hover:bg-neutral-800 rounded-xl text-white" title="Cortar Horizontal"><SplitSquareVertical size={20} /></button>
                          <button onClick={(e) => { e.stopPropagation(); splitNode(panel.id, 'v'); }} className="p-3 hover:bg-neutral-800 rounded-xl text-white" title="Cortar Vertical"><SplitSquareHorizontal size={20} /></button>
                          <div className="w-[1px] bg-neutral-700 mx-1 h-6 self-center"></div>
                          <button onClick={(e) => { e.stopPropagation(); deleteNode(panel.id); }} className="p-3 hover:bg-red-900/50 text-red-400 rounded-xl" title="Eliminar Panel"><Trash2 size={20} /></button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* LÍNEAS Y PUNTOS DEL LAYOUT */}
              <svg className="absolute inset-0 w-full h-full pointer-events-none z-20 overflow-visible">
                {layout.lines.map(line => {
                  const startDrag = (prop, e) => {
                    e.preventDefault(); e.stopPropagation();
                    pushHistory();
                    const rect = containerRef.current.getBoundingClientRect();
                    const mouseX = ((e.clientX - rect.left) / rect.width) * 100;
                    const mouseY = ((e.clientY - rect.top) / rect.height) * 100;
                    setDragState({ id: line.id, dir: line.dir, prop, startP1: line.p1, startP2: line.p2, startMouse: { x: mouseX, y: mouseY }, startPt1: line.pt1, startPt2: line.pt2, edge1: line.edge1, edge2: line.edge2 });
                  };
                  return (
                    <g key={line.id} className="group">
                      <line x1={`${line.pt1.x}%`} y1={`${line.pt1.y}%`} x2={`${line.pt2.x}%`} y2={`${line.pt2.y}%`} stroke={styleOpts.color} strokeWidth={styleOpts.width} strokeLinecap="round" className="transition-colors duration-200 group-hover:stroke-blue-400" />
                      <line x1={`${line.pt1.x}%`} y1={`${line.pt1.y}%`} x2={`${line.pt2.x}%`} y2={`${line.pt2.y}%`} stroke="transparent" strokeWidth={Math.max(16, styleOpts.width + 8)} className="pointer-events-auto cursor-move" onPointerDown={(e) => startDrag('both', e)} />
                      <circle cx={`${line.pt1.x}%`} cy={`${line.pt1.y}%`} r="32" fill="transparent" className="pointer-events-auto cursor-crosshair" onPointerDown={(e) => startDrag('p1', e)} />
                      <circle cx={`${line.pt1.x}%`} cy={`${line.pt1.y}%`} r="6" className="fill-white stroke-black stroke-2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
                      <circle cx={`${line.pt2.x}%`} cy={`${line.pt2.y}%`} r="32" fill="transparent" className="pointer-events-auto cursor-crosshair" onPointerDown={(e) => startDrag('p2', e)} />
                      <circle cx={`${line.pt2.x}%`} cy={`${line.pt2.y}%`} r="6" className="fill-white stroke-black stroke-2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
                    </g>
                  );
                })}
              </svg>

              {/* INSERT FLOTANTE */}
              {floatingInsert && (() => {
                const isHover = hoverNode === 'floating_insert';
                const poly = getPolygonPoints(floatingInsert.x, floatingInsert.y, floatingInsert.size, floatingInsert.sides, resolution.w / resolution.h);
                const clipPath = `polygon(${poly.map(p => `${p.x}% ${p.y}%`).join(', ')})`;
                const xs = poly.map(p => p.x), ys = poly.map(p => p.y);
                const minX = Math.min(...xs), minY = Math.min(...ys);
                const boxW = Math.max(...xs) - minX, boxH = Math.max(...ys) - minY;
                const origW = floatingInsert.origW || 1000, origH = floatingInsert.origH || 1000;
                const boxW_px = (boxW / 100) * resolution.w, boxH_px = (boxH / 100) * resolution.h;
                const coverScale = Math.max(boxW_px / origW, boxH_px / origH);
                const finalW_px = origW * coverScale * (floatingInsert.imgScale || 1);
                const finalH_px = origH * coverScale * (floatingInsert.imgScale || 1);
                const cx_px = (minX + boxW / 2) / 100 * resolution.w;
                const cy_px = (minY + boxH / 2) / 100 * resolution.h;
                const centerX_px = cx_px + (floatingInsert.imgX || 0);
                const centerY_px = cy_px + (floatingInsert.imgY || 0);
                const left_pct = ((centerX_px - finalW_px / 2) / resolution.w) * 100;
                const top_pct = ((centerY_px - finalH_px / 2) / resolution.h) * 100;
                const width_pct = (finalW_px / resolution.w) * 100;
                const height_pct = (finalH_px / resolution.h) * 100;

                return (
                  <div className="absolute inset-0 z-25 pointer-events-none">
                    {/* Bug 6 fix: onWheel removed */}
                    <div
                      className={`absolute inset-0 transition-all cursor-pointer pointer-events-auto ${isHover && !floatingInsert.image ? 'opacity-80' : ''}`}
                      style={{ clipPath, backgroundColor: floatingInsert.image ? 'transparent' : styleOpts.bg }}
                      onMouseEnter={() => setHoverNode('floating_insert')}
                      onDragOver={(e) => { e.preventDefault(); setHoverNode('floating_insert'); }}
                      onDrop={(e) => { e.preventDefault(); handleImageUpload('floating_insert', e.dataTransfer.files[0]); }}
                    >
                      {floatingInsert.image ? (
                        <>
                          <img
                            src={floatingInsert.image} alt="insert"
                            className="absolute select-none pointer-events-auto max-w-none"
                            style={{ position: 'absolute', left: `${left_pct}%`, top: `${top_pct}%`, width: `${width_pct}%`, height: `${height_pct}%`, cursor: imgDragState?.id === 'floating_insert' ? 'grabbing' : 'grab', filter: getFilterCSS(floatingInsert.ccTint, floatingInsert.ccExp) }}
                            draggable="false"
                            onPointerDown={(e) => {
                              e.preventDefault(); e.stopPropagation();
                              pushHistory();
                              setImgDragState({ id: 'floating_insert', startMouseX: e.clientX, startMouseY: e.clientY, initX: floatingInsert.imgX || 0, initY: floatingInsert.imgY || 0 });
                            }}
                          />
                          {floatingInsert.ccTemp !== 0 && floatingInsert.ccTemp !== undefined && (
                            <div className="absolute pointer-events-none mix-blend-color" style={{ left: `${left_pct}%`, top: `${top_pct}%`, width: `${width_pct}%`, height: `${height_pct}%`, backgroundColor: floatingInsert.ccTemp > 0 ? '#ff8c00' : '#008cff', opacity: Math.abs(floatingInsert.ccTemp) * 0.006 }} />
                          )}
                        </>
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center text-neutral-300"><Hexagon size={48} className="opacity-30" /></div>
                      )}
                    </div>

                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none z-30 overflow-visible">
                      <polygon points={poly.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={styleOpts.color} strokeWidth={styleOpts.width} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    </svg>

                    {/* MENÚ INSERT */}
                    <div
                      className={`absolute transform -translate-x-1/2 -translate-y-1/2 flex gap-2 bg-black/95 backdrop-blur-md p-2 rounded-2xl transition-all duration-200 shadow-2xl border border-orange-500/50 z-50 pointer-events-auto ${isHover || ccPanelId === 'floating_insert' ? 'opacity-100 scale-100' : 'opacity-0 scale-90 pointer-events-none'}`}
                      style={{ left: `${floatingInsert.x}%`, top: `${floatingInsert.y}%` }}
                      onMouseEnter={() => setHoverNode('floating_insert')}
                    >
                      {ccPanelId === 'floating_insert' ? (
                        <div className="flex flex-col gap-2 p-2 w-48">
                          <div className="flex justify-between items-center border-b border-neutral-800 pb-1 mb-1">
                            <span className="text-[10px] text-orange-400 font-bold tracking-widest">COLOR INSERT</span>
                            <div className="flex gap-2">
                              <button onClick={(e) => { e.stopPropagation(); pushHistory(); setFloatingInsert(prev => ({ ...prev, ccTemp: 0, ccTint: 0, ccExp: 0 })); }} className="text-neutral-400 hover:text-white transition-colors" title="Reset All"><RotateCcw size={12} /></button>
                              <button onClick={(e) => { e.stopPropagation(); setCcPanelId(null); }} className="text-red-400 hover:text-red-300 transition-colors" title="Cerrar"><X size={12} /></button>
                            </div>
                          </div>
                          {/* Bug 2 fix: pushHistory on pointerDown */}
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">TMP</span>
                            <input type="range" min="-50" max="50" value={floatingInsert.ccTemp || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setFloatingInsert(prev => ({ ...prev, ccTemp: parseInt(e.target.value) }))}
                              className="flex-1 accent-blue-400 cursor-pointer" />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">TNT</span>
                            <input type="range" min="-50" max="50" value={floatingInsert.ccTint || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setFloatingInsert(prev => ({ ...prev, ccTint: parseInt(e.target.value) }))}
                              className="flex-1 accent-purple-400 cursor-pointer" />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[9px] text-neutral-400 w-6 font-mono">EXP</span>
                            <input type="range" min="-50" max="50" value={floatingInsert.ccExp || 0}
                              onPointerDown={pushHistory}
                              onChange={(e) => setFloatingInsert(prev => ({ ...prev, ccExp: parseInt(e.target.value) }))}
                              className="flex-1 accent-yellow-400 cursor-pointer" />
                          </div>
                        </div>
                      ) : (
                        <>
                          <button
                            onPointerDown={(e) => {
                              e.preventDefault(); e.stopPropagation();
                              pushHistory();
                              setInsertDragState({ startMouseX: e.clientX, startMouseY: e.clientY, initX: floatingInsert.x, initY: floatingInsert.y });
                            }}
                            className="p-3 hover:bg-neutral-800 rounded-xl text-orange-400 cursor-move transition-colors" title="Mover Shape Entero"
                          ><Move size={20} /></button>
                          {floatingInsert.image && (
                            <>
                              <button onClick={(e) => { e.stopPropagation(); setCcPanelId('floating_insert'); }} className="p-3 hover:bg-neutral-800 rounded-xl text-blue-400 hover:text-blue-300 transition-colors" title="Color Correction"><Palette size={20} /></button>
                              <button onClick={(e) => { e.stopPropagation(); pushHistory(); setFloatingInsert(prev => ({ ...prev, imgScale: 1 / coverScale, imgX: 0, imgY: 0 })); }} className="p-3 hover:bg-neutral-800 rounded-xl text-white font-bold text-xs flex items-center justify-center transition-colors" title="1:1 (Resolución Real)">1:1</button>
                            </>
                          )}
                          <div className="w-[1px] bg-neutral-700 mx-1 h-6 self-center"></div>
                          <button onClick={(e) => { e.stopPropagation(); pushHistory(); setFloatingInsert(null); setCcPanelId(null); }} className="p-3 hover:bg-red-900/50 text-red-400 rounded-xl transition-colors" title="Eliminar Insert"><Trash2 size={20} /></button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* MARCA DE AGUA OVERLAY */}
              {watermark.src && (
                <img src={watermark.src} alt="watermark overlay" className="absolute z-30 pointer-events-none select-none" style={{ width: `${watermark.scale}%`, bottom: '4%', right: '4%', objectFit: 'contain', opacity: watermark.opacity / 100 }} />
              )}
            </div>
          </div>
        </div>

        {/* ZOOM CONTROLS */}
        <div className="fixed bottom-6 right-6 z-50 flex items-center justify-end">
          {isZoomBarOpen ? (
            <div className="bg-[#1a1a1a] border border-[#333] shadow-2xl rounded-lg p-2 flex items-center gap-2">
              <button onClick={() => setIsZoomBarOpen(false)} className="p-1 hover:bg-[#2d2d2d] rounded text-neutral-500 hover:text-white transition-colors" title="Minimizar"><ChevronRight size={16} /></button>
              <div className="w-[1px] bg-[#333] h-6"></div>
              <button onClick={handleZoomOut} className="p-2 hover:bg-[#2d2d2d] rounded text-neutral-400 hover:text-white transition-colors" title="Zoom Out"><ZoomOut size={16} /></button>
              <div className="w-16 text-center text-xs font-mono font-bold text-white select-none">{Math.round(displayScale * 100)}%</div>
              <button onClick={handleZoomIn} className="p-2 hover:bg-[#2d2d2d] rounded text-neutral-400 hover:text-white transition-colors" title="Zoom In"><ZoomIn size={16} /></button>
              <div className="w-[1px] bg-[#333] h-6 mx-1"></div>
              <button onClick={handleZoom100} className={`px-3 py-1.5 rounded text-xs font-bold transition-colors ${zoom.mode === 'custom' && zoom.val === 1 ? 'bg-blue-600 text-white' : 'hover:bg-[#2d2d2d] text-neutral-400'}`}>100%</button>
              <button onClick={handleZoomFit} className={`px-3 py-1.5 rounded text-xs font-bold transition-colors flex items-center gap-1 ${zoom.mode === 'fit' ? 'bg-blue-600 text-white' : 'hover:bg-[#2d2d2d] text-neutral-400'}`}><Maximize size={12} /> Fit</button>
            </div>
          ) : (
            <button onClick={() => setIsZoomBarOpen(true)} className="bg-[#1a1a1a] border border-[#333] shadow-2xl rounded-full p-3 hover:bg-[#2d2d2d] text-neutral-400 hover:text-white transition-all" title="Abrir Controles"><Search size={20} /></button>
          )}
        </div>
      </div>
    </div>
  );
}
