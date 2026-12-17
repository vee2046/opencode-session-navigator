/**
 * Desktop GUI part of opencode-session-navigator.
 *
 * Adds to OpenCode Desktop:
 * - a side panel tab "会话导航" listing the current session's user messages
 *   (click one to scroll the timeline to it via the app's `#message-<id>` hash)
 *   and the assets mentioned in the session (images, documents, links, files
 *   from attachments, message text and assistant tool calls),
 * - a palette command and a side-panel "+" menu entry to open the panel.
 *
 * Data comes from the desktop's own synced data store
 * (`session.server.data`), so the panel updates live as messages stream in.
 *
 * NOTE: the panel renders once and stays mounted across session switches.
 * Always read `props.session` inside memos/JSX (never destructure it at the
 * top), so switching sessions updates the panel in place.
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  usePlugin,
  type IconName,
  type MountedSession,
  type PanelTab,
} from "@opencode/plugin/gui"
import {
  extractAssets,
  extractUserMessages,
  isHttpUrl,
  resolveLocalPath,
  type AssetItem,
  type AssetKind,
  type UserMessageItem,
} from "./extract"

type View = "messages" | "assets"
type KindFilter = "all" | AssetKind

const KIND_META: Record<AssetKind, { label: string; icon: IconName }> = {
  link: { label: "链接", icon: "link" },
  image: { label: "图片", icon: "photo" },
  document: { label: "文档", icon: "file-document" },
  file: { label: "文件", icon: "file-tree" },
}

const KIND_ORDER: AssetKind[] = ["link", "image", "document", "file"]

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function formatClock(epochMs: number): string {
  const date = new Date(epochMs)
  const now = new Date()
  const time = date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })
  if (date.toDateString() === now.toDateString()) return time
  return `${date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })} ${time}`
}

/** Collapse whitespace so multi-line prompts fit a compact outline row. */
function previewText(message: UserMessageItem): string {
  const text = message.text.replace(/\s+/g, " ").trim()
  if (text) return text
  if (message.files > 0) return `（${message.files} 个附件）`
  return "（空消息）"
}

function isLocalPath(href: string): boolean {
  return !isHttpUrl(href) && !/^[a-z][a-z0-9+.-]*:/i.test(href)
}

function messageHash(id: string): string {
  return `#message-${id}`
}

function parseMessageHash(value: string): string | null {
  const prefix = "#message-"
  if (!value.startsWith(prefix)) return null
  const id = value.slice(prefix.length)
  return id || null
}

function findTimelineScroller(): HTMLElement | null {
  if (typeof document === "undefined") return null
  const isVisible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect()
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth
    )
  }
  const rows = Array.from(document.querySelectorAll("[data-message-id]"))
  const anchor = rows.find(isVisible) ?? null
  const candidates: (Element | null)[] = [anchor]
  if (!anchor) {
    candidates.push(
      ...Array.from(document.querySelectorAll("[data-session-title]")).filter(isVisible),
      ...rows.filter((row) => (row as HTMLElement).offsetParent !== null),
    )
  }
  for (const candidate of candidates) {
    let node: HTMLElement | null = candidate?.parentElement ?? null
    while (node) {
      const style = window.getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8) return node
      node = node.parentElement
    }
  }
  return null
}

function findTimelineMessage(id: string, scroller?: HTMLElement | null): HTMLElement | null {
  try {
    if (scroller) {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"')
      const byId = scroller.querySelector(`[id="message-${escaped}"]`) ?? scroller.querySelector(`[data-message-id="${escaped}"][data-timeline-row="UserMessage"]`)
      if (byId instanceof HTMLElement) return byId
    }
    const byId = document.getElementById(`message-${id}`)
    if (byId instanceof HTMLElement) return byId
    const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"')
    const row = document.querySelector(`[data-message-id="${escaped}"][data-timeline-row="UserMessage"]`)
    return row instanceof HTMLElement ? row : null
  } catch {
    return null
  }
}

function waitForFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function segmentStyle(): Record<string, string> {
  return {
    flex: "1",
    padding: "5px 8px",
    border: "none",
    "border-radius": "6px",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
    "font-family": "inherit",
    "font-size": "12.5px",
    "font-weight": "500",
    "line-height": "1.4",
    opacity: "0.72",
  }
}

function segmentActiveStyle(): Record<string, string> {
  return {
    background: "rgba(127,127,127,.22)",
    opacity: "1",
    "font-weight": "600",
  }
}

function chipStyle(active: boolean): Record<string, string> {
  return {
    padding: "3px 9px",
    "border-radius": "999px",
    border: active ? "1px solid rgba(59,130,246,.55)" : "1px solid rgba(127,127,127,.28)",
    background: active ? "rgba(59,130,246,.16)" : "transparent",
    color: "inherit",
    cursor: "pointer",
    "font-family": "inherit",
    "font-size": "11.5px",
    "line-height": "1.5",
    opacity: active ? "1" : "0.78",
    "white-space": "nowrap",
  }
}

function iconButtonStyle(): Record<string, string> {
  return {
    flex: "0 0 auto",
    width: "24px",
    height: "24px",
    display: "inline-flex",
    "align-items": "center",
    "justify-content": "center",
    border: "none",
    "border-radius": "6px",
    background: "transparent",
    color: "inherit",
    opacity: "0.62",
    cursor: "pointer",
    padding: "0",
  }
}

function Navigator(props: { session: MountedSession }) {
  const ctx = usePlugin()
  const [view, setView] = createSignal<View>("messages")
  const [kind, setKind] = createSignal<KindFilter>("all")
  const [query, setQuery] = createSignal("")
  const [hovered, setHovered] = createSignal<string | null>(null)
  const [moreLoading, setMoreLoading] = createSignal(false)
  const [copied, setCopied] = createSignal<string | null>(null)
  let copyTimer: number | undefined
  onCleanup(() => {
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
  })

  async function copyMessage(message: UserMessageItem): Promise<void> {
    try {
      await ctx.system.copy(message.text)
      setCopied(message.id)
      if (copyTimer !== undefined) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => {
        setCopied((current) => (current === message.id ? null : current))
      }, 1600)
    } catch (error) {
      ctx.toast.show({ title: "复制失败", description: errorMessage(error), variant: "error" })
    }
  }

  const [activeMessageID, setActiveMessageID] = createSignal<string | null>(
    typeof window !== "undefined" ? parseMessageHash(window.location.hash) : null,
  )
  if (typeof window !== "undefined") {
    const onHash = () => setActiveMessageID(parseMessageHash(window.location.hash))
    window.addEventListener("hashchange", onHash)
    window.addEventListener("popstate", onHash)
    onCleanup(() => {
      window.removeEventListener("hashchange", onHash)
      window.removeEventListener("popstate", onHash)
    })
  }

  let jumpToken = 0

  /**
   * Scroll the conversation timeline to a user message.
   *
   * The timeline is virtualized, so an off-screen row does not exist in the
   * DOM yet. Scroll the timeline's own scroller and binary-search the scroll
   * offset using the mounted rows' message ids until the target row renders,
   * then align it to the top of the viewport. The URL hash is kept as a state
   * marker without triggering the app's own hash handling (which only reacts
   * when its router observes a navigation).
   */
  async function jumpToMessage(id: string): Promise<void> {
    if (typeof window === "undefined") return
    const token = ++jumpToken
    setActiveMessageID(id)
    try {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}${messageHash(id)}`,
      )
    } catch {
      // history may be unavailable; scrolling still works
    }
    const scroller = findTimelineScroller()
    if (!scroller) return
    const settleScroll = (target: HTMLElement) => {
      target.scrollIntoView({ behavior: "smooth", block: "start" })
      window.setTimeout(() => {
        if (token !== jumpToken) return
        const row = findTimelineMessage(id, scroller)
        if (!row) return
        const rel = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        if (rel < 0 || rel > 120) row.scrollIntoView({ behavior: "auto", block: "start" })
      }, 480)
    }
    const mounted = findTimelineMessage(id, scroller)
    if (mounted) {
      settleScroll(mounted)
      return
    }
    const userOrder = new Map(userMessages().map((message, index) => [message.id, index]))
    const targetOrder = userOrder.get(id)
    const maxScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const settle = async () => {
      await waitForFrame()
      await waitForFrame()
      await wait(40)
    }
    let found: HTMLElement | null = null
    // Quick pass: jump to the offset estimated from the message's position in
    // the loaded history, then fall back to a binary search over scroll offsets.
    if (targetOrder !== undefined && userOrder.size > 1) {
      scroller.scrollTop = Math.round(maxScroll() * (targetOrder / (userOrder.size - 1)))
      await settle()
      if (token !== jumpToken) return
      found = findTimelineMessage(id, scroller)
    }
    if (!found) {
      let lo = 0
      let hi = maxScroll()
      for (let i = 0; i < 28 && lo <= hi; i++) {
        if (token !== jumpToken) return
        hi = Math.max(hi, maxScroll())
        const mid = Math.floor((lo + hi) / 2)
        scroller.scrollTop = mid
        await settle()
        if (token !== jumpToken) return
        found = findTimelineMessage(id, scroller)
        if (found) break
        const rows = Array.from(scroller.querySelectorAll("[data-message-id]"))
        let minIndex = Infinity
        let maxIndex = -Infinity
        let sameTurn = false
        for (const row of rows) {
          const rowId = row.getAttribute("data-message-id")
          if (!rowId) continue
          const index = userOrder.get(rowId)
          if (index === undefined) continue
          if (index < minIndex) minIndex = index
          if (index > maxIndex) maxIndex = index
          if (index === targetOrder) sameTurn = true
        }
        if (sameTurn) {
          // The target's turn is mounted but its user message row scrolled above.
          hi = mid - 1
          continue
        }
        if (targetOrder === undefined || maxIndex === -Infinity) {
          // Fall back to lexicographic message id order.
          let direction = 0
          for (const row of rows) {
            const rowId = row.getAttribute("data-message-id")
            if (!rowId) continue
            direction = rowId < id ? 1 : -1
          }
          if (direction === 0) break
          if (direction > 0) lo = mid + 1
          else hi = mid - 1
          continue
        }
        if (maxIndex < targetOrder) lo = mid + 1
        else if (minIndex > targetOrder) hi = mid - 1
        else {
          // Target order falls between mounted rows but its row is not rendered.
          lo = mid + 1
        }
      }
    }
    if (token !== jumpToken) return
    if (!found) {
      ctx.toast.show({
        title: "未找到该消息",
        description: "会话可能尚未加载到这条消息",
        variant: "error",
      })
      return
    }
    settleScroll(found)
  }

  // Keep the transcript synced for the routed session (initial load / switch).
  createEffect(() => {
    const session = props.session
    const data = session.server?.data
    if (!data) return
    void data.session.message.sync(session.id).catch(() => {})
  })

  // Reset filters when switching to another session.
  let lastSessionKey = ""
  createEffect(() => {
    const key = props.session.key
    if (key === lastSessionKey) return
    lastSessionKey = key
    setQuery("")
    setKind("all")
  })

  const rawMessages = createMemo(() => {
    const session = props.session
    try {
      return session.server?.data?.session.message.list(session.id) ?? []
    } catch {
      return []
    }
  })

  const userMessages = createMemo<UserMessageItem[]>(() => extractUserMessages(rawMessages()))

  const assets = createMemo<AssetItem[]>(() => {
    const session = props.session
    return extractAssets(rawMessages(), session.directory ?? "")
  })

  const kindCounts = createMemo<Record<KindFilter, number>>(() => {
    const counts: Record<KindFilter, number> = { all: 0, link: 0, image: 0, document: 0, file: 0 }
    counts.all = assets().length
    for (const item of assets()) counts[item.kind] += 1
    return counts
  })

  const visibleAssets = createMemo<AssetItem[]>(() => {
    const filter = kind()
    const q = query().trim().toLowerCase()
    return assets().filter((item) => {
      if (filter !== "all" && item.kind !== filter) return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.origin.toLowerCase().includes(q)
      )
    })
  })

  const canLoadMore = () => {
    const session = props.session
    try {
      return Boolean(session.server?.data?.session.message.more(session.id))
    } catch {
      return false
    }
  }

  async function loadMore(): Promise<void> {
    const session = props.session
    const data = session.server?.data
    if (!data || moreLoading()) return
    setMoreLoading(true)
    try {
      await data.session.message.loadMore(session.id)
    } catch (error) {
      ctx.toast.show({ title: "加载更早消息失败", description: errorMessage(error), variant: "error" })
    } finally {
      setMoreLoading(false)
    }
  }

  function previewInline(item: AssetItem): void {
    ctx.dialogs.open((dialog) => (
      <ctx.ui.Dialog
        title={item.title}
        description={item.mime || "内联附件"}
        size="x-large"
        footer={
          <ctx.ui.Button variant="neutral" onClick={dialog.close}>
            关闭
          </ctx.ui.Button>
        }
      >
        <Show
          when={item.dataUri}
          fallback={<div style={{ opacity: 0.75 }}>这是内联附件，没有保存为本地文件，无法直接预览。</div>}
        >
          <img
            src={item.dataUri}
            alt={item.title}
            style={{
              display: "block",
              "max-width": "100%",
              "max-height": "58vh",
              margin: "0 auto",
              "border-radius": "6px",
              "object-fit": "contain",
            }}
          />
        </Show>
      </ctx.ui.Dialog>
    ))
  }

  async function openAsset(item: AssetItem): Promise<void> {
    if (item.dataUri) {
      previewInline(item)
      return
    }
    const href = item.href
    if (!href) {
      previewInline(item)
      return
    }
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      ctx.system.openExternal(href)
      return
    }
    const session = props.session
    const absolute = resolveLocalPath(session.directory ?? "", href)

    // Workspace files open in the app's own file viewer when a handler matches.
    try {
      if (ctx.links.open({ href: absolute, session, exact: true })) return
    } catch {
      // fall through to the system default app
    }

    try {
      if (ctx.desktop) {
        await ctx.desktop.launch(absolute)
        return
      }
      ctx.system.openExternal(`file://${encodeURI(absolute)}`)
    } catch (error) {
      ctx.toast.show({ title: "无法打开素材", description: `${absolute}\n${errorMessage(error)}`, variant: "error" })
    }
  }

  async function revealAsset(item: AssetItem): Promise<void> {
    const href = item.href
    if (!href || item.dataUri) return
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      ctx.system.openExternal(href)
      return
    }
    const absolute = resolveLocalPath(props.session.directory ?? "", href)
    if (!ctx.desktop) {
      await openAsset(item)
      return
    }
    try {
      const ok = await ctx.desktop.reveal(absolute)
      if (!ok) {
        ctx.toast.show({ title: "无法在文件管理器中显示", description: absolute, variant: "error" })
      }
    } catch (error) {
      ctx.toast.show({ title: "无法在文件管理器中显示", description: errorMessage(error), variant: "error" })
    }
  }

  const filterOptions = createMemo<Array<{ value: KindFilter; label: string; count: number }>>(() => {
    const counts = kindCounts()
    return [
      { value: "all" as KindFilter, label: "全部", count: counts.all },
      ...KIND_ORDER.map((k) => ({ value: k as KindFilter, label: KIND_META[k].label, count: counts[k] })),
    ]
  })

  return (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        height: "100%",
        "box-sizing": "border-box",
        color: "inherit",
        "font-size": "13px",
        "line-height": "1.55",
      }}
    >
      {/* ------------------------------------------------------------- header */}
      <div
        style={{
          padding: "12px 12px 8px",
          display: "flex",
          "flex-direction": "column",
          gap: "8px",
          "flex-shrink": "0",
        }}
      >
        <div style={{ display: "flex", "align-items": "baseline", "justify-content": "space-between", gap: "8px" }}>
          <strong style={{ "font-size": "14px" }}>会话导航</strong>
          <span style={{ "font-size": "11px", opacity: "0.6", "white-space": "nowrap" }}>
            {userMessages().length} 条消息 · {assets().length} 个素材
          </span>
        </div>

        <div
          role="tablist"
          aria-label="会话导航视图"
          style={{
            display: "flex",
            padding: "2px",
            "border-radius": "8px",
            background: "rgba(127,127,127,.14)",
            gap: "2px",
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={view() === "messages"}
            style={{ ...segmentStyle(), ...(view() === "messages" ? segmentActiveStyle() : {}) }}
            onClick={() => setView("messages")}
          >
            用户消息 {userMessages().length}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view() === "assets"}
            style={{ ...segmentStyle(), ...(view() === "assets" ? segmentActiveStyle() : {}) }}
            onClick={() => setView("assets")}
          >
            素材 {assets().length}
          </button>
        </div>
      </div>

      {/* ------------------------------------------------------------- content */}
      <div style={{ flex: "1", "min-height": "0", "overflow-y": "auto", padding: "4px 8px 16px" }}>
        <Show
          when={view() === "messages"}
          fallback={
            <div>
              {/* asset filters */}
              <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", padding: "4px 4px 8px" }}>
                <For each={filterOptions()}>
                  {(option) => (
                    <button
                      type="button"
                      style={chipStyle(kind() === option.value)}
                      onClick={() => setKind(option.value)}
                    >
                      {option.label} {option.count}
                    </button>
                  )}
                </For>
              </div>

              <div style={{ padding: "0 4px 8px" }}>
                <input
                  type="search"
                  value={query()}
                  placeholder="筛选素材标题、地址或来源…"
                  aria-label="筛选素材"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  style={{
                    width: "100%",
                    "box-sizing": "border-box",
                    padding: "6px 9px",
                    "border-radius": "8px",
                    border: "1px solid rgba(127,127,127,.28)",
                    background: "rgba(127,127,127,.08)",
                    color: "inherit",
                    "font-family": "inherit",
                    "font-size": "12.5px",
                    outline: "none",
                  }}
                />
              </div>

              <Show
                when={visibleAssets().length > 0}
                fallback={
                  <div style={{ padding: "28px 12px", "text-align": "center", opacity: "0.62", "font-size": "12.5px" }}>
                    <Show
                      when={assets().length > 0}
                      fallback={
                        <>
                          <div>这个会话里还没有发现素材</div>
                          <div style={{ "margin-top": "6px", "font-size": "12px" }}>
                            图片、文档、链接，以及助手读取或写入的文件会出现在这里。
                          </div>
                        </>
                      }
                    >
                      没有符合条件的素材
                    </Show>
                  </div>
                }
              >
                <For each={visibleAssets()}>
                  {(item) => {
                    const isHovered = () => hovered() === item.key
                    const meta = KIND_META[item.kind]
                    const isLocal = () => Boolean(item.href && !item.dataUri && isLocalPath(item.href))
                    return (
                      <div
                        onMouseEnter={() => setHovered(item.key)}
                        onMouseLeave={() => {
                          if (hovered() === item.key) setHovered(null)
                        }}
                        style={{
                          display: "flex",
                          "align-items": "flex-start",
                          gap: "8px",
                          padding: "7px 8px",
                          "border-radius": "8px",
                          margin: "1px 0",
                          background: isHovered() ? "rgba(127,127,127,.13)" : "transparent",
                        }}
                      >
                        <Show
                          when={item.dataUri}
                          fallback={
                            <span
                              aria-hidden="true"
                              style={{
                                flex: "0 0 auto",
                                width: "22px",
                                height: "22px",
                                "margin-top": "1px",
                                display: "inline-flex",
                                "align-items": "center",
                                "justify-content": "center",
                                opacity: "0.72",
                              }}
                            >
                              <ctx.ui.Icon name={meta.icon} size="small" />
                            </span>
                          }
                        >
                          <img
                            src={item.dataUri}
                            alt=""
                            style={{
                              flex: "0 0 auto",
                              width: "30px",
                              height: "30px",
                              "object-fit": "cover",
                              "border-radius": "5px",
                              border: "1px solid rgba(127,127,127,.25)",
                            }}
                          />
                        </Show>

                        <button
                          type="button"
                          title={item.subtitle}
                          onClick={() => void openAsset(item)}
                          style={{
                            flex: "1",
                            "min-width": "0",
                            display: "block",
                            padding: "0",
                            border: "none",
                            background: "transparent",
                            color: "inherit",
                            cursor: "pointer",
                            "text-align": "left",
                            "font-family": "inherit",
                            "font-size": "13px",
                            "line-height": "1.5",
                          }}
                        >
                          <div
                            style={{
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                              "font-weight": "500",
                            }}
                          >
                            {item.title}
                          </div>
                          <div
                            style={{
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                              "font-size": "11.5px",
                              opacity: "0.62",
                            }}
                          >
                            {item.subtitle}
                          </div>
                          <div
                            style={{
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                              "font-size": "11px",
                              opacity: "0.5",
                            }}
                          >
                            {item.origin}
                            {item.count > 1 ? ` ×${item.count}` : ""}
                            {item.messageIndex ? ` · 消息 #${item.messageIndex}` : ""} · {formatClock(item.time)}
                          </div>
                        </button>

                        <Show when={item.messageID}>
                          <button
                            type="button"
                            title="定位到所在消息"
                            aria-label="定位到所在消息"
                            style={iconButtonStyle()}
                            onClick={() => {
                              if (item.messageID) jumpToMessage(item.messageID)
                            }}
                          >
                            <ctx.ui.Icon name="comment" size="small" />
                          </button>
                        </Show>

                        <Show when={isLocal() && ctx.desktop}>
                          <button
                            type="button"
                            title="在文件管理器中显示"
                            aria-label="在文件管理器中显示"
                            style={iconButtonStyle()}
                            onClick={() => void revealAsset(item)}
                          >
                            <ctx.ui.Icon name="folder" size="small" />
                          </button>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </div>
          }
        >
          {/* user message outline */}
          <Show when={canLoadMore()}>
            <div style={{ padding: "0 4px 8px" }}>
              <button
                type="button"
                disabled={moreLoading()}
                onClick={() => void loadMore()}
                style={{
                  width: "100%",
                  padding: "5px 8px",
                  "border-radius": "8px",
                  border: "1px dashed rgba(127,127,127,.32)",
                  background: "transparent",
                  color: "inherit",
                  opacity: moreLoading() ? "0.5" : "0.75",
                  cursor: moreLoading() ? "default" : "pointer",
                  "font-family": "inherit",
                  "font-size": "12px",
                }}
              >
                {moreLoading() ? "正在加载…" : "加载更早的消息"}
              </button>
            </div>
          </Show>

          <Show
            when={userMessages().length > 0}
            fallback={
              <div style={{ padding: "28px 12px", "text-align": "center", opacity: "0.62", "font-size": "12.5px" }}>
                <div>当前会话还没有用户消息</div>
                <div style={{ "margin-top": "6px", "font-size": "12px" }}>
                  发送一条消息后，这里会列出会话中的每条提问，点击即可跳转。
                </div>
              </div>
            }
          >
            <For each={userMessages()}>
              {(message) => {
                const active = () => activeMessageID() === message.id
                const isHovered = () => hovered() === message.id
                const isCopied = () => copied() === message.id
                return (
                  <div
                    onMouseEnter={() => setHovered(message.id)}
                    onMouseLeave={() => {
                      if (hovered() === message.id) setHovered(null)
                    }}
                    style={{
                      display: "flex",
                      "align-items": "flex-start",
                      gap: "2px",
                      width: "100%",
                      "box-sizing": "border-box",
                      padding: "8px 4px 8px 10px",
                      margin: "0 0 4px",
                      "border-radius": "8px",
                      border: active()
                        ? "1px solid rgba(59,130,246,.5)"
                        : "1px solid transparent",
                      background: active()
                        ? "rgba(59,130,246,.16)"
                        : isHovered()
                          ? "rgba(127,127,127,.13)"
                          : "transparent",
                      color: "inherit",
                      "font-family": "inherit",
                      "font-size": "13px",
                      "line-height": "1.55",
                    }}
                  >
                    <button
                      type="button"
                      title="点击跳转到这条消息"
                      onClick={() => jumpToMessage(message.id)}
                      style={{
                        flex: "1",
                        "min-width": "0",
                        display: "block",
                        padding: "0",
                        margin: "0",
                        border: "none",
                        background: "transparent",
                        color: "inherit",
                        "text-align": "left",
                        cursor: "pointer",
                        "font-family": "inherit",
                        "font-size": "inherit",
                        "line-height": "inherit",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          "align-items": "center",
                          gap: "6px",
                          "font-size": "11px",
                          opacity: "0.62",
                          "margin-bottom": "2px",
                          "line-height": "1.4",
                        }}
                      >
                        <span style={{ "font-weight": "600" }}>#{message.index}</span>
                        <span>{formatClock(message.time)}</span>
                        <Show when={message.files > 0}>
                          <span>· {message.files} 个附件</span>
                        </Show>
                      </div>
                      <div
                        style={{
                          display: "-webkit-box",
                          "-webkit-line-clamp": "3",
                          "-webkit-box-orient": "vertical",
                          overflow: "hidden",
                          "overflow-wrap": "anywhere",
                        }}
                      >
                        {previewText(message)}
                      </div>
                    </button>
                    <button
                      type="button"
                      title={isCopied() ? "已复制" : "复制这条消息"}
                      aria-label={isCopied() ? "已复制" : "复制这条消息"}
                      onClick={(event) => {
                        event.stopPropagation()
                        void copyMessage(message)
                      }}
                      style={{
                        ...iconButtonStyle(),
                        opacity: isCopied() ? "1" : "0.55",
                      }}
                    >
                      <ctx.ui.Icon name={isCopied() ? "check" : "copy"} size="small" />
                    </button>
                  </div>
                )
              }}
            </For>
          </Show>
        </Show>
      </div>
    </div>
  )
}

export default Plugin.define({
  setup(ctx) {
    const openPanel = (): void => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(`${ctx.id}:navigator`, session)
    }

    ctx.add(
      Command,
      (): Command => ({
        id: "navigator",
        title: "打开会话导航面板",
        description: "列出当前会话的用户消息与素材（图片、文档、链接、文件）",
        keywords: "session navigator outline messages assets sidebar 会话 导航 消息 素材 侧栏",
        run: openPanel,
      }),
    )

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      const opened = Boolean(session) && ctx.layout.state(`${ctx.id}:navigator`, session!) !== "closed"
      return {
        menu: "session.panel",
        id: "navigator",
        title: "会话导航",
        icon: "align-right",
        description: "用户消息与素材",
        opened,
        run: openPanel,
      }
    })

    const navigatorTab: PanelTab = {
      id: "navigator",
      title: "会话导航",
      closable: "hover",
    }

    ctx.add(Panel, {
      id: "navigator",
      region: "side",
      width: 360,
      mobile: {
        title: "会话导航",
        order: 60,
        kind: "menu",
        icon: "align-right",
      },
      list: (input) => (input.open.includes("navigator") ? [navigatorTab] : []),
      render: (props) => <Navigator session={props.session} />,
    })
  },
})
