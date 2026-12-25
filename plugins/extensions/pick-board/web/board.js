import { quoteRange, renderText, selectedText } from "./annotations.js";
import { displayQuery, imagesChanged, imageURL, picture } from "./viewer.js";

const $ = id => document.getElementById(id);
const rail = $("rail"), deck = $("deck");
const answers = { unanswered: "未答", answered: "已作答", none: "已否决" };
const statuses = { draft: "评选中", completed: "已完成", modified: "完成后有修改" };
const modes = { one: "单选", multiple: "多选", mark: "标记", rank: "排序" };
const marks = { primary: "主选", shortlist: "备选", rejected: "淘汰", pending: "待评" };
const views = new Map();
const cameras = new Map(), pages = new Map(), tagInputs = new Map();
let board, group, view, tool = "";
let cards = new Map();

function el(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, action, css) {
  const node = el("button", css, label);
  node.onclick = action;
  return node;
}

function pressed(node, on) {
  node.setAttribute("aria-pressed", String(on));
}

function ask(title, body, label, action) {
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = body;
  $("confirm-ok").textContent = label;
  $("confirm-ok").onclick = () => {
    $("confirm").close();
    action();
  };
  $("confirm").showModal();
}

const itemById = id => group.items.find(item => item.id === id);
const current = () => itemById(view.active);
const page = item => pages.get(item.id) ?? 0;
const bodyOf = item => item.edit ?? item.body;
const titleOf = item => group.mode === "blind" && !board.source ? "" : item.title;
const labelOf = item => [item.id, titleOf(item), item.custom && "自填"].filter(Boolean).join(" · ");
const isTyping = () => document.activeElement.matches("input:not([type=checkbox]), textarea");
const modal = () => document.querySelector("dialog[open]");

// 读写都只接收本批链接下的完整合并态。不要在盲选页展示可能带有路径的服务诊断。
async function request(flags, changes) {
  const query = displayQuery(board, flags);
  const options = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) };
  if (changes) Object.assign(options, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: board.version, changes }),
  });
  const response = await fetch((changes ? "./save" : "./state") + query, options);
  if (!response.ok) throw response;
  const data = await response.json();
  if (!Number.isSafeInteger(data?.version) || !Object.hasOwn(statuses, data.status) ||
      typeof data.ai !== "boolean" || typeof data.source !== "boolean" ||
      !Array.isArray(data.groups) || !data.groups.length ||
      !data.groups.every(g => Object.hasOwn(modes, g.select) && Object.hasOwn(answers, g.answer) &&
        Array.isArray(g.items) && g.items.length && g.items.every(i => Array.isArray(i.images) &&
          Array.isArray(i.annotations) && Object.hasOwn(marks, i.mark)))) throw new TypeError();
  return data;
}

let epoch = 0, reading = false, writing = 0, timer, failure;
const pending = [];

function receipt() {
  const incomplete = pending.length > 0;
  const busy = incomplete && (failure || pending.some(c => !("note" in c || "edit" in c)));
  if (board) {
    const done = board.groups.filter(g => g.answer !== "unanswered").length;
    const status = failure ? "同步失败" : incomplete ? "保存中…" : "已保存";
    $("status").textContent = done + "/" + board.groups.length + " 题 · " + statuses[board.status] + " · " + status;
    $("messages").firstElementChild.textContent = "本题与整批留言" + (group.note || board.note ? " •" : "");
    $("edit-status").textContent = $("draft").validationMessage || status + (failure ? "，请关闭后核对" : "");
    $("ai").disabled = $("source").disabled = incomplete;
    for (const node of document.querySelectorAll(".write")) node.disabled = Boolean(busy);
    $("complete").disabled ||= board.status === "completed" && !incomplete;
    $("complete").textContent = board.status === "modified" ? "再次确认" : "完成评选";
  }
  $("error").hidden = !failure;
  $("recovery").hidden = !failure || !incomplete;
  if (!incomplete) $("backup").value = "";
  if (!failure) return;
  $("loading").hidden = true;
  if ($("work").classList.contains("expanded")) $("expand").click();
  $("message").textContent = ({
    404: "链接已失效，请用原映射重新打开。",
    409: "版本或批次已变化。请先复制未保存的修改，刷新核对后再操作。",
    413: "修改超过 1 MiB，请复制内容并分段精简后再提交。",
    400: "未能应用修改，请复制内容并核对格式。",
  })[failure.status] ?? "无法同步评选，请检查本机服务及映射后重试。";
  $("retry").hidden = failure.status === 409 || failure.status === 404;
  if (incomplete) $("backup").value = JSON.stringify({ version: board.version, changes: pending }, null, 2);
}

function editing() {
  return isTyping() || modal() || document.querySelector(".card:active");
}

async function load(flags = board, poll = false) {
  if (pending.length || (poll && (reading || editing() || failure || document.hidden))) return;
  const id = ++epoch;
  reading = true;
  try {
    const next = await request(flags);
    if (epoch !== id || (poll && editing())) return;
    if (poll && JSON.stringify(next) === JSON.stringify(board)) return;
    failure = null;
    show(next);
  } catch (error) {
    if (epoch === id) {
      failure = error;
      receipt();
    }
  } finally {
    if (epoch === id) reading = false;
  }
}

// 在途请求拥有队首的不可变快照；后续输入只合并未发送的同一字段。
// 失败时不挪动队首，也不通过轮询换掉旧版本后强写。
function save(change, typing = false) {
  epoch++;
  reading = false;
  clearTimeout(timer);
  const last = pending.at(-1);
  const field = "edit" in change ? "edit" : "note";
  if (typing && pending.length > writing && last.group === change.group && last.item === change.item && field in last) {
    pending.pop();
  }
  pending.push(change);
  receipt();
  if (typing) timer = setTimeout(flush, 320);
  else flush();
}

async function flush() {
  if (writing || failure || !pending.length) return;
  const complete = pending.findIndex(c => c.complete);
  writing = complete < 0 ? pending.length : complete || 1;
  const batch = pending.slice(0, writing);
  try {
    const next = await request(board, batch);
    pending.splice(0, writing);
    const nextGroup = next.groups.find(g => g.id === group.id);
    const added = batch.find(c => c.add);
    if (added && added.group === group.id) {
      view.active = nextGroup.items.at(-1).id;
      view.filter = "all";
      view.compare = null;
    }
    // 留言失焦时可能正按下取舍按钮。仅在图片也未变化时跳过重绘。
    if (batch.every(c => "note" in c) && !imagesChanged(group, nextGroup)) {
      board = next;
      group = nextGroup;
      receipt();
    } else show(next);
    if (added) scrollToActive();
  } catch (error) {
    failure = error;
    receipt();
  } finally {
    writing = 0;
  }
  if (!failure && pending.length) flush();
}

$("retry").onclick = () => {
  failure = null;
  receipt();
  if (pending.length) flush();
  else load();
};

function bindNote(node, target, value) {
  const change = pending.findLast(c => c.group === target.group && c.item === target.item && "note" in c);
  const text = change?.note ?? value;
  if (node.value !== text) node.value = text;
  node.oninput = () => save({ ...target, note: node.value }, true);
  node.onblur = flush;
}

function show(next) {
  board = next;
  $("loading").hidden = true;
  $("settings").hidden = document.querySelector("main").hidden = false;
  document.title = board.title + " · Pick Board";
  $("title").title = $("title").textContent = board.title;
  for (const key of ["ai", "source"]) $(key).setAttribute("aria-checked", String(board[key]));
  $("group").replaceChildren(...board.groups.map((g, i) =>
    new Option((board.groups.length > 1 ? (i + 1) + ". " : "") + (g.title || g.id) +
      (board.groups.length > 1 ? " · " + answers[g.answer] : ""), g.id)));
  $("next-group").hidden = board.groups.length === 1;
  openGroup(group?.id);
}

function openGroup(id) {
  group = board.groups.find(g => g.id === id) ?? board.groups[0];
  if (!views.has(group.id)) views.set(group.id, {
    active: group.items[0].id, checked: new Set(), layout: group.layout, filter: "all", compare: null,
  });
  view = views.get(group.id);
  $("group").value = group.id;
  $("preset").textContent = (group.mode === "blind" ? "盲选" : "明选") + " · " + modes[group.select];
  const count = group.items.filter(i => i.mark !== "pending").length;
  $("answer").textContent = board.groups.length === 1 ? answers[group.answer]
    : group.select === "mark" ? "已评 " + count + " / " + group.items.length : "";
  $("description").textContent = group.description;
  $("recommendation").textContent = board.ai && group.ai ? "AI 推荐 · " + group.ai : "";
  $("intro").hidden = !group.description && !$("recommendation").textContent;
  $("add").hidden = !group.custom;
  $("none").hidden = group.answer === "none";
  $("undo-none").hidden = !group.noneOf.length;
  $("rejected").textContent = group.noneOf.length ? "整题否决覆盖 " + group.noneOf.length + " / " + group.items.length + " 项" : "";
  bindNote($("batch-note"), {}, board.note);
  bindNote($("group-note"), { group: group.id }, group.note);
  renderRank();
  render();
}

function visible() {
  return group.items.filter(item => view.filter === "all" ||
    (view.filter === "checked" ? view.checked.has(item.id) : item.mark === view.filter));
}

function comparePool() {
  return view.checked.size ? group.items.filter(i => view.checked.has(i.id)) : visible();
}

function rotatePool() {
  if (!view.compare) return visible();
  return view.compare.ids.filter(id => id !== view.compare.base).map(itemById);
}

function scrollToActive() {
  // 窄屏图带在页面下方。只滚各自容器，不把正在操作的按钮推离视口。
  const options = { block: "nearest", inline: "nearest", container: "nearest" };
  rail.querySelector('[aria-current=true]')?.scrollIntoView(options);
  cards.get(view.active)?.root.scrollIntoView(options);
}

function activate(id) {
  if (id === view.active) return;
  view.active = id;
  for (const tile of rail.children) tile.firstChild.setAttribute("aria-current", String(tile.dataset.id === id));
  for (const [key, card] of cards) card.root.setAttribute("aria-current", String(key === id));
  controls();
  receipt();
}

function select(id) {
  if (!id) return;
  if (view.compare && id !== view.compare.base) view.compare.other = id;
  if (cards.has(id)) activate(id);
  else {
    view.active = id;
    render();
  }
  scrollToActive();
}

function step(direction) {
  const pool = rotatePool();
  const index = pool.findIndex(i => i.id === (view.compare?.other ?? view.active));
  select(pool[index + direction]?.id);
}

function tileFor(item) {
  const tile = el("div", "tile");
  tile.dataset.id = item.id;
  const thumb = button("", () => {
    select(item.id);
    if (matchMedia("(max-width: 880px)").matches) $("viewer").scrollIntoView({ block: "nearest" });
  }, "thumb");
  const checked = el("input");
  checked.type = "checkbox";
  checked.setAttribute("aria-label", "勾选 " + item.id + " 对比");
  checked.onchange = () => {
    if (checked.checked) view.checked.add(item.id);
    else view.checked.delete(item.id);
    render();
  };
  tile.append(thumb, checked);
  return tile;
}

function renderRail(items) {
  const old = new Map([...rail.children].map(n => [n.dataset.id, n]));
  const tiles = items.map(item => {
    const tile = old.get(item.id) ?? tileFor(item);
    const [thumb, check] = tile.children;
    const image = item.images[page(item)];
    const src = image && imageURL(image);
    let cover = thumb.firstElementChild;
    if (src) {
      if (cover?.src !== src) {
        cover = el("img");
        cover.alt = item.id;
        cover.loading = "lazy";
        cover.src = src;
      }
    } else {
      cover = el("span", "cover", image ? "缺图" : titleOf(item) || bodyOf(item));
    }
    const caption = el("span", "tile-caption");
    const rank = group.rank.indexOf(item.id);
    const badge = rank >= 0 ? "#" + (rank + 1) : item.mark === "pending" ? "" : marks[item.mark];
    caption.append(el("span", "ellipsis", item.id), el("b", "", badge));
    if (cover === thumb.firstElementChild) thumb.lastElementChild.replaceWith(caption);
    else thumb.replaceChildren(cover, caption);
    thumb.setAttribute("aria-current", String(view.active === item.id));
    thumb.title = labelOf(item) + " · " + marks[item.mark];
    check.checked = view.checked.has(item.id);
    check.hidden = Boolean(view.compare);
    return tile;
  });
  reconcile(rail, tiles);
  $("count").textContent = "候选 " + items.length + (items.length !== group.items.length ? "/" + group.items.length : "");
  $("filter").value = view.filter;
  $("filter").disabled = Boolean(view.compare);
  $("filter").querySelector('[value=shortlist]').hidden = group.select !== "mark";
  $("compare-actions").hidden = Boolean(view.compare);
  $("compare").disabled = comparePool().length < 2;
  $("compare").textContent = "并排对比" + (view.checked.size ? " · " + view.checked.size : "");
  $("clear").hidden = !view.checked.size;
}

// 留在原处的节点不移动，保留滚动、图片加载和选区。
function reconcile(root, nodes) {
  nodes.forEach((node, index) => {
    if (node !== root.children[index]) root.insertBefore(node, root.children[index] ?? null);
  });
  while (root.children.length > nodes.length) root.lastChild.remove();
}

function choice(item, mark) {
  if (group.select === "rank") {
    const ranked = group.rank.includes(item.id);
    const rank = ranked ? group.rank.filter(id => id !== item.id) : [...group.rank, item.id];
    const node = button(ranked ? "移出排序" : "加入排序", () => save({ group: group.id, rank }), "write");
    pressed(node, ranked);
    return node;
  }
  const selected = item.mark === mark;
  const label = group.select === "mark" ? marks[mark] : selected ? "已选" : "选用";
  const node = button(label, () => save({
    group: group.id, item: item.id, mark: selected ? "pending" : mark,
  }), "write");
  pressed(node, selected);
  node.dataset.mark = mark;
  node.title = labelOf(item) + " · " + (selected ? "再次点击撤销" : label);
  return node;
}

function syncCameras(camera) {
  if (!view.compare?.sync) return;
  for (const { media } of cards.values()) {
    if (media && media.camera !== camera) {
      Object.assign(media.camera, camera);
      media.paint();
    }
  }
}

function buildCard(item) {
  const id = item.id;
  const index = page(item);
  const root = el("article", "card");
  root.setAttribute("aria-label", labelOf(item));
  const head = el("div", "card-head row");
  root.append(head);
  let media;
  if (item.images.length) {
    const key = id + ":" + index;
    if (!cameras.has(key)) cameras.set(key, { zoom: 1, x: .5, y: .5 });
    media = picture({
      item, index, camera: cameras.get(key), tool: () => tool,
      synchronize: syncCameras,
      changePage: value => { pages.set(id, value); render(); },
      annotate: (entry, event) => openAnnotation(itemById(id), entry, event.clientX, event.clientY),
    });
    root.append(media.root);
  }
  const text = el("div", "text");
  const prose = el("div", "prose");
  if (bodyOf(item)) {
    renderText(prose, bodyOf(item));
    prose.onpointerup = () => requestAnimationFrame(() => annotateSelection(id, prose));
    text.append(prose);
  }
  if (item.edit !== null) text.append(el("small", "", "用户改稿"));
  if (board.ai && item.ai) text.append(el("p", "recommendation", "AI 评价 · " + item.ai));
  if (board.source) {
    const source = [item.source, item.images[index]?.file].filter(Boolean).join(" · ");
    if (source) text.append(el("p", "info", "真实信息 · " + source));
  }
  if (text.childElementCount) root.append(text);
  root.addEventListener("pointerdown", () => activate(id));
  root.addEventListener("focusin", () => activate(id));
  return { root, head, prose, text, media };
}

function renderDeck(items) {
  const layout = view.compare ? "compare" : view.layout;
  deck.dataset.layout = layout;
  const shown = view.compare ? [itemById(view.compare.base), itemById(view.compare.other)] :
    layout === "focus" && current() ? [current()] : items;
  const updated = new Map();
  const highlights = [];
  for (const item of shown) {
    const { id } = item;
    const old = cards.get(id);
    const key = JSON.stringify([page(item), item.images, item.annotations, item.body, item.edit, item.title, item.ai, item.source]);
    const card = old?.key === key ? old : buildCard(item);
    card.key = key;
    updated.set(id, card);
    const { head, root, prose } = card;
    root.setAttribute("aria-current", String(id === view.active));
    head.hidden = layout === "focus" && !titleOf(item) && !item.custom;
    const name = button(labelOf(item), () => select(id), "caption ellipsis");
    name.title = labelOf(item);
    head.replaceChildren(name);
    if (view.compare) {
      if (id === view.compare.base) head.append(el("small", "", "已固定"));
      else head.append(button("固定", () => {
        [view.compare.base, view.compare.other] = [view.compare.other, view.compare.base];
        render();
      }));
    }
    if (layout !== "focus") head.append(choice(item, "primary"));
    for (const entry of item.annotations) {
      if (entry.type !== "text") continue;
      const range = quoteRange(prose, entry);
      if (range) highlights.push(range);
    }
  }
  for (const [id, card] of cards) if (card !== updated.get(id)) card.media?.disconnect();
  cards = updated;
  reconcile(deck, shown.length ? [...cards.values()].map(c => c.root) : [el("p", "empty", "没有匹配项，请调整筛选。")]);
  if (CSS.highlights) CSS.highlights.set("quoted", new Highlight(...highlights));
  const base = cards.get(view.compare?.base)?.media;
  if (base) syncCameras(base.camera);
  $("tools").hidden = !shown.some(i => i.images.length);
  if ($("tools").hidden) setTool("");
}

function render() {
  const items = view.compare ? view.compare.ids.map(itemById) : visible();
  if (!items.some(i => i.id === view.active)) view.active = items[0]?.id;
  $("layouts").hidden = Boolean(view.compare);
  $("comparing").hidden = !view.compare;
  if (view.compare) pressed($("sync"), view.compare.sync);
  for (const node of $("layouts").children) pressed(node, node.dataset.layout === view.layout);
  renderRail(items);
  renderDeck(items);
  controls();
  receipt();
}

function renderRank() {
  $("ranking").hidden = group.select !== "rank" || !group.rank.length;
  $("rank").replaceChildren(...group.rank.map((id, index) => {
    const row = el("div", "row");
    row.append(button((index + 1) + ". " + labelOf(itemById(id)), () => {
      if (view.compare) leaveCompare();
      view.filter = "all";
      view.active = id;
      render();
      scrollToActive();
    }, "link-button ellipsis"));
    for (const offset of [-1, 1]) {
      const to = index + offset;
      if (!group.rank[to]) continue;
      const move = button(offset < 0 ? "↑" : "↓", () => {
        const rank = group.rank.slice();
        [rank[index], rank[to]] = [rank[to], rank[index]];
        save({ group: group.id, rank });
      }, "write");
      move.setAttribute("aria-label", id + (offset < 0 ? " 上移" : " 下移"));
      row.append(move);
    }
    return row;
  }));
}

function controls() {
  const item = current();
  $("current").hidden = !item;
  if (!item) return;
  const pool = rotatePool();
  const at = pool.findIndex(i => i.id === (view.compare?.other ?? item.id));
  $("prev").disabled = at <= 0;
  $("next").disabled = at >= pool.length - 1;
  $("position").textContent = (at + 1) + " / " + pool.length;
  $("active-id").textContent = item.id;
  $("name").textContent = titleOf(item);
  const options = group.select === "mark" ? ["primary", "shortlist", "rejected"] : ["primary"];
  $("choices").replaceChildren(...options.map(mark => choice(item, mark)));
  const target = { group: group.id, item: item.id };
  const tags = new Set([...group.tags, ...item.tags]);
  $("tags").replaceChildren(...Array.from(tags, tag => {
    const on = item.tags.includes(tag);
    const next = on ? item.tags.filter(value => value !== tag) : [...item.tags, tag];
    const node = button(tag, () => save({ ...target, tags: next }), "write");
    pressed(node, on);
    return node;
  }));
  const input = $("tag");
  const tagDraft = tagInputs.get(item.id) ?? "";
  if (input.value !== tagDraft) input.value = tagDraft;
  input.oninput = () => tagInputs.set(item.id, input.value);
  input.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || !input.value.trim()) return;
    const tag = input.value.trim();
    const latest = pending.findLast(c => c.item === item.id && c.tags)?.tags ?? item.tags;
    if (!latest.includes(tag)) save({ ...target, tags: [...latest, tag] });
    tagInputs.delete(item.id);
    input.value = "";
  };
  bindNote($("note"), target, item.note);
  $("edit").hidden = !item.editable;
  $("edit").textContent = item.edit === null ? "编辑方案" : "编辑改稿 · 查看原文";
  showAnnotations(item);
}

function showAnnotations(item) {
  const { prose } = cards.get(item.id);
  let uncertain = 0;
  const rows = item.annotations.map((entry, index) => {
    const row = el("div");
    const text = entry.type === "text";
    const caution = text ? !quoteRange(prose, entry) : item.images[entry.image]?.status !== "ok";
    if (caution) uncertain++;
    const title = text ? "「" + entry.quote + "」" : "图 " + (entry.image + 1) + (entry.type === "point" ? " · 点注" : " · 框选");
    const link = button((caution ? "待核对 · " : "") + title, () => {
      if (text) {
        const range = quoteRange(prose, entry);
        if (!range) return;
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const pane = cards.get(item.id).text;
        pane.scrollTop += range.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
      } else {
        pages.set(item.id, entry.image);
        render();
        const media = cards.get(item.id).media;
        if (media) {
          Object.assign(media.camera, { zoom: 1, x: .5, y: .5 });
          media.paint();
          syncCameras(media.camera);
        }
      }
      cards.get(item.id).root.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, "link-button ellipsis");
    link.title = title;
    const number = button(index + 1, event => openAnnotation(item, entry, event.clientX, event.clientY), "number");
    number.setAttribute("aria-label", "编辑第 " + (index + 1) + " 条批注");
    row.append(number, link, el("p", "", [entry.note, ...(entry.tags ?? [])].filter(Boolean).join(" · ")));
    return row;
  });
  $("notes").replaceChildren(...rows);
  $("annotation-count").textContent = "局部批注 · " + rows.length + (uncertain ? "（" + uncertain + " 条待核对）" : "");
  if (!rows.length) $("notes").append(el("small", "", "划选正文，或用上方工具在图中点注、框选。"));
}

function annotateSelection(id, prose) {
  const selection = getSelection();
  if (modal() || !prose.isConnected || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const anchor = selectedText(prose, range);
  if (!anchor) return;
  const rect = range.getBoundingClientRect();
  openAnnotation(itemById(id), anchor, rect.left, rect.bottom);
}

function openAnnotation(item, anchor, x, y) {
  setTool("");
  activate(item.id);
  const dialog = $("annotation");
  const comment = $("comment");
  $("annotation-title").textContent = item.id + " · " + ({ point: "点注", rect: "框选", text: "文字批注" })[anchor.type];
  $("excerpt").textContent = anchor.quote ?? "图 " + (anchor.image + 1);
  comment.value = anchor.note ?? "";
  $("labels").value = (anchor.tags ?? []).join("，");
  $("remove").hidden = !anchor.id;
  function commit(remove) {
    const tags = [...new Set($("labels").value.split(/[,，]/).map(v => v.trim()).filter(Boolean))];
    if (!remove && !comment.value.trim() && !tags.length) return comment.focus();
    const entry = { ...anchor, id: anchor.id ?? crypto.randomUUID(), note: comment.value, tags };
    // 两次快速批注之间，上一笔回执可能在本次弹窗打开后才到达。
    const annotations = itemById(item.id).annotations.slice();
    if (!anchor.id) annotations.push(entry);
    else {
      const index = annotations.findIndex(a => a.id === anchor.id);
      if (index < 0) return dialog.close();
      annotations.splice(index, 1, ...(remove ? [] : [entry]));
    }
    dialog.close();
    save({ group: group.id, item: item.id, annotations });
  }
  $("remove").onclick = () => commit(true);
  $("annotate").onclick = () => commit(false);
  dialog.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey && !event.target.matches("button")) {
      event.preventDefault();
      $("annotate").click();
    }
  };
  dialog.showModal();
  dialog.style.left = Math.max(5, Math.min(x + 10, innerWidth - dialog.offsetWidth - 6)) + "px";
  dialog.style.top = Math.max(5, y + dialog.offsetHeight + 12 > innerHeight ? y - dialog.offsetHeight - 10 : y + 8) + "px";
}

function edit(item) {
  const dialog = $("editor"), draft = $("draft");
  const adding = !item;
  $("editor-title").textContent = adding ? "自填方案" : item.id + " · 编辑方案";
  $("original").hidden = $("restore").hidden = $("edit-status").hidden = adding;
  $("submit").hidden = !adding;
  $("custom-title").hidden = !adding || group.mode === "blind";
  $("custom-title").value = "";
  $("original").open = false;
  $("original-body").textContent = item?.body ?? "";
  const unsaved = item && pending.findLast(c => c.item === item.id && "edit" in c);
  draft.value = adding ? "" : unsaved ? unsaved.edit ?? item.body : bodyOf(item);
  draft.setCustomValidity("");
  receipt();
  draft.oninput = adding ? null : () => {
    const needsBody = !item.images.length && (group.mode === "blind" || !item.title.trim());
    draft.setCustomValidity(needsBody && !draft.value.trim() ? "正文不能为空，空稿未保存" : "");
    if (!draft.validity.valid) return receipt();
    save({ group: group.id, item: item.id, edit: draft.value }, true);
  };
  draft.onblur = flush;
  $("restore").onclick = () => {
    draft.setCustomValidity("");
    draft.value = item.body;
    save({ group: group.id, item: item.id, edit: null });
  };
  $("submit").onclick = () => {
    const title = $("custom-title").value.trim();
    if (!title && !draft.value.trim()) return draft.focus();
    dialog.close();
    save({ group: group.id, add: { title, body: draft.value } });
  };
  dialog.showModal();
}

function setTool(next) {
  tool = next;
  deck.dataset.tool = next;
  for (const node of $("tools").children) pressed(node, node.dataset.tool === next);
}

function leaveCompare() {
  const { previous, top, left, railTop } = view.compare;
  view.active = previous;
  view.compare = null;
  render();
  deck.scrollTo(left, top);
  rail.scrollTop = railTop;
}

$("compare").onclick = () => {
  const ids = comparePool().map(i => i.id);
  const base = ids.includes(view.active) ? view.active : ids[0];
  const other = ids.find(id => id !== base);
  view.compare = { ids, base, other, sync: true, previous: view.active,
    top: deck.scrollTop, left: deck.scrollLeft, railTop: rail.scrollTop };
  view.active = other;
  render();
};
$("leave").onclick = leaveCompare;
$("sync").onclick = () => {
  view.compare.sync = !view.compare.sync;
  pressed($("sync"), view.compare.sync);
  const camera = cards.get(view.active)?.media?.camera;
  if (camera) syncCameras(camera);
};
$("clear").onclick = () => { view.checked.clear(); render(); };
$("filter").onchange = () => { view.filter = $("filter").value; render(); };
$("group").onchange = () => { setTool(""); openGroup($("group").value); scrollToActive(); };
$("next-group").onclick = () => {
  $("group").selectedIndex = ($("group").selectedIndex + 1) % board.groups.length;
  $("group").onchange();
};
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("expand").onclick = () => pressed($("expand"), $("work").classList.toggle("expanded"));
for (const node of $("layouts").children) node.onclick = () => {
  view.layout = node.dataset.layout;
  render();
  scrollToActive();
};
for (const node of $("tools").children) node.onclick = () => setTool(tool === node.dataset.tool ? "" : node.dataset.tool);
$("edit").onclick = () => edit(current());
$("add").onclick = () => edit(null);
$("none").onclick = () => ask("以上都不要？",
  "将否决本题全部 " + group.items.length + " 项（含筛选隐藏项），取代当前取舍与排序。短评和批注会保留。",
  "否决整题", () => save({ group: group.id, none: true }));
$("undo-none").onclick = () => save({ group: group.id, none: false });
$("complete").onclick = () => {
  const count = board.groups.filter(g => g.answer === "unanswered").length;
  ask("完成评选？", (count ? "还有 " + count + " 题未答，可直接跳过。" : "") +
    "确认当前已保存的选择和意见。后续仍可修改，这不代表正式定版。", "确认完成", () => save({ complete: true }));
};

$("ai").onclick = () => load({ source: board.source, ai: !board.ai });
$("source").onclick = () => {
  if (board.source) return load({ source: false, ai: board.ai });
  ask("揭晓整批真实信息？", "所有题目将显示候选来源与原图路径。关闭开关可再次隐藏，但无法恢复首次盲评。",
    "揭晓整批", () => load({ source: true, ai: board.ai }));
};
$("help").onclick = () => $("guide").showModal();
for (const node of document.querySelectorAll("[data-close]")) node.onclick = () => node.closest("dialog").close();

function theme(value) {
  document.documentElement.dataset.theme = value;
  for (const key of ["day", "night"]) pressed($(key), key === value);
}
try { theme(localStorage.getItem("pick-board:theme") === "night" ? "night" : "day"); }
catch { theme("day"); }
for (const key of ["day", "night"]) $(key).onclick = () => {
  theme(key);
  try { localStorage.setItem("pick-board:theme", key); } catch { /* 无持久化权限时仍可在本页切换。 */ }
};

document.addEventListener("keydown", event => {
  if (!board || modal() || event.defaultPrevented || event.isComposing || event.altKey ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.target.matches("textarea, input, select")) return;
  if (event.key === "Escape") {
    if (tool) setTool("");
    else if ($("work").classList.contains("expanded")) $("expand").click();
    else if (view.compare) leaveCompare();
  } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    const inRail = rail.contains(event.target);
    step(event.key === "ArrowLeft" ? -1 : 1);
    if (inRail) rail.querySelector('[aria-current=true]')?.focus();
  }
});

window.addEventListener("beforeunload", event => {
  if (pending.length || ($("annotation").open && ($("comment").value || $("labels").value)) ||
      ($("editor").open && !$("submit").hidden && ($("draft").value || $("custom-title").value))) {
    event.preventDefault();
    event.returnValue = true;
  }
});

if (location.protocol === "http:" || location.protocol === "https:") {
  $("loading").textContent = "正在读取评选…";
  load();
  setInterval(() => load(board, true), 2500);
}
