"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { TYPE_LABEL, hostOf, iconOf, isInternal, safeUrl } from "@/lib/format";
import type { Item, Topic } from "@/lib/types";
import { Icon } from "./icons/Icon";
import { IconView } from "./IconView";

type Row =
  | { kind: "item"; key: string; item: Item }
  | { kind: "topic"; key: string; topic: Topic }
  | { kind: "all"; key: string; q: string };

const MAX_ITEMS = 8;
const MAX_TOPICS = 3;

/**
 * Tìm nhanh: gõ tới đâu hiện kết quả tới đó (item + topic), ↑/↓ chọn, Enter mở thẳng,
 * Enter khi chưa chọn (hoặc dòng "Xem tất cả") = lọc cả trang. "/" hoặc Ctrl+K để mở. Ô trống: hiện mục mở gần đây.
 */
export function QuickSearch() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const urlQ = sp.get("q") ?? "";
  const id = useId();
  const [v, setV] = useState(urlQ);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(-1);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLFormElement>(null);
  const seq = useRef(0);
  const q = v.trim();

  useEffect(() => { setV(urlQ); }, [urlQ]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const slash = e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey;
      const ctrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
      if (!slash && !ctrlK) return;
      const t = e.target;
      if (slash && t instanceof Element && t.closest("input,textarea,select,[contenteditable=true],dialog")) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
      setOpen(true);
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []);

  // Bấm ra ngoài thì đóng danh sách.
  useEffect(() => {
    if (!open) return;
    const d = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", d);
    return () => document.removeEventListener("pointerdown", d);
  }, [open]);

  // Lấy kết quả (trễ 150 ms; bỏ kết quả của lần gõ cũ).
  useEffect(() => {
    if (!open) return;
    const my = ++seq.current;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        let next: Row[];
        if (!q) {
          const r = await api.items({ recent: true, status: "active", limit: MAX_ITEMS });
          next = r.items.map((item) => ({ kind: "item" as const, key: `i${item.id}`, item }));
        } else {
          const r = await api.search(q);
          next = [
            ...r.items.slice(0, MAX_ITEMS).map((item) => ({ kind: "item" as const, key: `i${item.id}`, item })),
            ...r.topics.slice(0, MAX_TOPICS).map((topic) => ({ kind: "topic" as const, key: `t${topic.id}`, topic })),
            { kind: "all" as const, key: "all", q },
          ];
        }
        if (my !== seq.current) return;
        setRows(next); setActive(-1); setFailed(false);
      } catch {
        if (my === seq.current) { setRows([]); setFailed(true); }
      } finally { if (my === seq.current) setBusy(false); }
    }, q ? 150 : 0);
    return () => clearTimeout(t);
  }, [q, open]);

  function filterPage() {
    const base = pathname === "/" || pathname.startsWith("/topic/") ? pathname : "/";
    const next = new URLSearchParams(base === pathname ? sp.toString() : "");
    if (q) next.set("q", q); else next.delete("q");
    const s = next.toString();
    setOpen(false);
    router.push(s ? `${base}?${s}` : base);
  }

  function openItem(item: Item) {
    setOpen(false);
    input.current?.blur();
    const url = safeUrl(item.url);
    const direct = (item.type === "tool" || item.type === "web" || item.type === "link") && url;
    const ping = api.openItem(item.id).catch(() => {});
    if (direct && !isInternal(url)) { window.open(url, "_blank", "noopener,noreferrer"); return; }
    if (direct) { void Promise.race([ping, new Promise((r) => setTimeout(r, 700))]).then(() => window.location.assign(url)); return; }
    router.push(item.type === "note" ? `/notes/${item.id}` : `/items/${item.id}`);
  }
  function choose(r: Row) {
    if (r.kind === "item") openItem(r.item);
    else if (r.kind === "topic") { setOpen(false); input.current?.blur(); router.push(`/topic/${r.topic.id}`); }
    else filterPage();
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      if (open) { setOpen(false); e.preventDefault(); } else { setV(""); input.current?.blur(); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      if (rows.length === 0) return;
      setActive((a) => (e.key === "ArrowDown" ? (a + 1) % rows.length : (a <= 0 ? rows.length - 1 : a - 1)));
    }
  }

  const listId = `${id}-list`;
  const showList = open && (rows.length > 0 || busy || failed || !!q);
  return (
    <form ref={box} className="search qs" role="search" onSubmit={(e) => {
      e.preventDefault();
      const r = rows[active];
      if (r) choose(r); else if (q) filterPage();
    }}>
      <Icon name="search" size="s" />
      <input ref={input} type="search" role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${id}-o${active}` : undefined}
        aria-label="Tìm nhanh" aria-keyshortcuts="/ Control+K" placeholder="Tìm nhanh tool, web, tài liệu" autoComplete="off"
        value={v} onChange={(e) => { setV(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      <kbd aria-hidden="true">Ctrl K</kbd>
      {showList && (
        <div className="qsl" id={listId} role="listbox" aria-label="Kết quả tìm nhanh">
          {!q && rows.length > 0 && <div className="qsh">Mở gần đây</div>}
          {rows.map((r, i) => (
            <div key={r.key} id={`${id}-o${i}`} role="option" aria-selected={i === active} className={`qso ${r.kind} ${i === active ? "on" : ""}`}
              onPointerDown={(e) => e.preventDefault()} onClick={() => choose(r)} onPointerMove={() => setActive(i)}>
              {r.kind === "item" && (<>
                <span className="ico sm"><IconView name={iconOf(r.item)} imageUrl={r.item.iconImageUrl} px={28} /></span>
                <span className="qt"><b>{r.item.title}</b>{r.item.description && <small>{r.item.description}</small>}</span>
                <span className="qm">{TYPE_LABEL[r.item.type]}{safeUrl(r.item.url) ? ` · ${hostOf(safeUrl(r.item.url)!)}` : ""}</span>
              </>)}
              {r.kind === "topic" && (<>
                <span className="ico sm"><Icon name="folder" size="s" /></span>
                <span className="qt"><b>{r.topic.name}</b></span><span className="qm">Topic</span>
              </>)}
              {r.kind === "all" && <span className="qt"><b>Xem tất cả kết quả cho “{r.q}”</b></span>}
            </div>
          ))}
          {busy && rows.length === 0 && <div className="qsh">Đang tìm…</div>}
          {!busy && failed && <div className="qsh">Không tìm được lúc này.</div>}
          {!busy && !failed && q && rows.filter((r) => r.kind !== "all").length === 0 && <div className="qsh">Không có kết quả cho “{q}”.</div>}
        </div>
      )}
    </form>
  );
}
