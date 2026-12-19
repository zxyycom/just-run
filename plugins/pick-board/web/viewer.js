import { pointAt, rectangle } from "./annotations.js";

// 只发送偏离默认值的选择。纯明选时默认开，不等于已确认揭晓未来的盲题。
export function displayQuery(board, flags = board) {
  if (!board) return "";
  const defaultOn = board.groups.every(group => group.mode === "open");
  const params = new URLSearchParams();
  for (const key of ["source", "ai"]) {
    if (flags[key] !== defaultOn) params.set(key, flags[key] ? "1" : "0");
  }
  return params.size ? "?" + params : "";
}

export function imagesChanged(group, next) {
  return group.items.some((item, i) => item.images.some((image, j) =>
    image.url !== next.items[i].images[j].url));
}

export function imageURL(image) {
  if (image.status === "missing" || !image.url.startsWith("./image/")) return null;
  const url = new URL(image.url, location.href);
  return url.origin === location.origin && url.pathname.startsWith(location.pathname + "image/") ? url.href : null;
}

function place(element, { x, y, w, h }) {
  element.style.left = x * 100 + "%";
  element.style.top = y * 100 + "%";
  if (w !== undefined) {
    element.style.width = w * 100 + "%";
    element.style.height = h * 100 + "%";
  }
}

// 所有标记都挂在实际图像矩形上，不把适应窗口时的留白算进坐标。
export function picture({ item, index, camera, tool, changePage, synchronize, annotate }) {
  const root = document.getElementById("picture").content.firstElementChild.cloneNode(true);
  const frame = root.querySelector(".frame");
  const plane = root.querySelector(".plane");
  const img = plane.querySelector("img");
  const status = root.querySelector(".image-status");
  const pages = root.querySelector(".pages");
  const zoom = root.querySelector(".zoom");
  const [minus, percent, plus] = zoom.children;
  const image = item.images[index];
  const src = imageURL(image);
  let drag;
  pages.hidden = item.images.length < 2;
  pages.children[1].textContent = (index + 1) + " / " + item.images.length;
  pages.firstElementChild.disabled = index === 0;
  pages.lastElementChild.disabled = index === item.images.length - 1;
  pages.firstElementChild.onclick = () => changePage(index - 1);
  pages.lastElementChild.onclick = () => changePage(index + 1);

  function paint() {
    if (plane.hidden || !frame.clientWidth || !frame.clientHeight) return;
    const { clientWidth: width, clientHeight: height } = frame;
    const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight) * camera.zoom;
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    // 中心按图宽高归一，方便不同宽高比的图片同步移动。
    function origin(view, length, center) {
      return length <= view ? (view - length) / 2 : Math.max(view - length, Math.min(0, view / 2 - length * center));
    }
    plane.style.width = w + "px";
    plane.style.height = h + "px";
    plane.style.left = origin(width, w, camera.x) + "px";
    plane.style.top = origin(height, h, camera.y) + "px";
    frame.toggleAttribute("data-zoomed", camera.zoom > 1);
    percent.textContent = Math.round(camera.zoom * 100) + "%";
    minus.disabled = camera.zoom <= 1;
    plus.disabled = camera.zoom >= 8;
  }

  function move(zoom, x, y) {
    Object.assign(camera, { zoom, x: zoom === 1 ? .5 : x, y: zoom === 1 ? .5 : y });
    paint();
    synchronize(camera);
  }

  function scale(factor, event) {
    if (plane.hidden) return;
    const viewport = frame.getBoundingClientRect();
    const rect = plane.getBoundingClientRect();
    const cx = viewport.left + viewport.width / 2, cy = viewport.top + viewport.height / 2;
    const target = pointAt(rect, event?.clientX ?? cx, event?.clientY ?? cy);
    const next = Math.min(8, Math.max(1, camera.zoom * factor));
    const ratio = camera.zoom / next;
    move(next, target.x + (cx - (event?.clientX ?? cx)) * ratio / rect.width,
      target.y + (cy - (event?.clientY ?? cy)) * ratio / rect.height);
  }

  plus.onclick = () => scale(1.4);
  minus.onclick = () => scale(1 / 1.4);
  percent.onclick = () => move(1, .5, .5);
  frame.ondblclick = event => {
    if (!tool() && !event.target.closest("button")) scale(camera.zoom > 1 ? 0 : 2, event);
  };
  frame.onwheel = event => {
    if (plane.hidden || event.ctrlKey || drag) return;
    if (camera.zoom === 1 && frame.closest('[data-layout="grid"], [data-layout="list"]')) return;
    event.preventDefault();
    scale(event.deltaY > 0 ? 1 / 1.18 : 1.18, event);
  };

  function box(area) {
    const outline = document.createElement("span");
    outline.className = "box";
    place(outline, area);
    plane.append(outline);
    return outline;
  }

  frame.onpointerdown = event => {
    if (event.button || drag || plane.hidden || event.target.closest("button")) return;
    const kind = tool();
    if (kind ? !plane.contains(event.target) : camera.zoom === 1) return;
    const rect = plane.getBoundingClientRect();
    const start = pointAt(rect, event.clientX, event.clientY);
    const viewport = frame.getBoundingClientRect();
    const center = pointAt(rect, viewport.left + viewport.width / 2, viewport.top + viewport.height / 2);
    drag = { pointer: event.pointerId, kind, rect, start, center, preview: kind === "rect" ? box(rectangle(start, start)) : null };
    frame.setPointerCapture(event.pointerId);
  };
  frame.onpointermove = event => {
    if (event.pointerId !== drag?.pointer) return;
    const { kind, rect, start, center, preview } = drag;
    const end = pointAt(rect, event.clientX, event.clientY);
    if (preview) place(preview, rectangle(start, end));
    if (!kind) move(camera.zoom, center.x + start.x - end.x, center.y + start.y - end.y);
  };
  frame.onpointerup = event => {
    if (event.pointerId !== drag?.pointer) return;
    const { kind, start, rect } = drag;
    const area = rectangle(start, pointAt(rect, event.clientX, event.clientY));
    if (kind === "point") annotate({ type: kind, image: index, ...start }, event);
    if (kind === "rect" && area.w * rect.width >= 3 && area.h * rect.height >= 3) {
      annotate({ type: kind, image: index, ...area }, event);
    }
  };
  frame.onlostpointercapture = () => {
    drag?.preview?.remove();
    drag = null;
  };

  item.annotations.forEach((entry, i) => {
    if (entry.image !== index) return;
    if (entry.type === "rect") box(entry);
    const pin = document.createElement("button");
    pin.className = "pin";
    pin.textContent = i + 1;
    pin.title = entry.note;
    pin.setAttribute("aria-label", "编辑批注 " + (i + 1));
    place(pin, { x: entry.x, y: entry.y });
    pin.onclick = event => annotate(entry, event);
    plane.append(pin);
  });

  zoom.hidden = true;
  status.textContent = item.id + (src ? " · 加载中…" : " · 缺图，请核对原件");
  img.alt = item.id + " · 图 " + (index + 1);
  img.onload = () => {
    plane.hidden = zoom.hidden = false;
    status.textContent = image.status === "changed" ? item.id + " · 原图已变，请核对批注" : "";
    paint();
  };
  img.onerror = () => { status.textContent = item.id + " · 图片加载失败，请核对原件"; };
  const visible = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      visible.disconnect();
      if (src) img.src = src;
    }
  });
  visible.observe(frame);
  const resize = new ResizeObserver(paint);
  resize.observe(frame);
  return { root, camera, paint, disconnect() { visible.disconnect(); resize.disconnect(); } };
}
