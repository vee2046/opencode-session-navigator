/**
 * Desktop GUI part of opencode-session-navigator.
 *
 * Adds to OpenCode Desktop:
 * - a side panel tab "会话导航" listing the current session's user messages
 *   (click one to jump to it through the app router's `#message-<id>` timeline navigation)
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
  type PluginOptions,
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

interface TimelineTarget {
  row: HTMLElement
  scroller: HTMLElement
  titleHeight: number
}

/** Locate the mounted target row and its visible timeline scroller. */
function findTimelineTarget(id: string): TimelineTarget | null {
  if (typeof document === "undefined") return null
  const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"')
  const candidates = [document.getElementById(`message-${id}`), document.querySelector(`[data-message-id="${escaped}"][data-timeline-row="UserMessage"]`)]
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement)) continue
    const rect = candidate.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    let node = candidate.parentElement
    while (node) {
      const style = window.getComputedStyle(node)
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8) {
        const title = node.querySelector("[data-session-title]")
        return { row: candidate, scroller: node, titleHeight: title instanceof HTMLElement ? title.offsetHeight : 0 }
      }
      node = node.parentElement
    }
  }
  return null
}

/**
 * Default lift applied to the jumped message, in pixels.
 *
 * The desktop app parks the target message right below the sticky session
 * header; the offset moves the target away from that spot. A positive offset
 * lifts the message (higher on screen), a negative one lowers it.
 */
const DEFAULT_JUMP_OFFSET = 100

/** The configured lift, read from the plugin's `jumpOffset` option. */
function readJumpOffset(options: PluginOptions | undefined): number {
  const raw = options?.["jumpOffset"]
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw)
  return DEFAULT_JUMP_OFFSET
}

/** Align the mounted target at the configured offset from the sticky header. */
function alignTimelineTarget(target: TimelineTarget, offset: number): void {
  const scrollerRect = target.scroller.getBoundingClientRect()
  const rowRect = target.row.getBoundingClientRect()
  const top = Math.max(
    0,
    rowRect.top - scrollerRect.top + target.scroller.scrollTop - target.titleHeight + offset,
  )
  if (Math.abs(top - target.scroller.scrollTop) > 2) {
    target.scroller.scrollTo({ top, behavior: "auto" })
  }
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

  const [activeMessageID, setActiveMessageID] = createSignal<string | null>(null)
  let jumpSeq = 0
  let jumpTimer: number | undefined
  let alignTimer: number | undefined
  onCleanup(() => {
    if (jumpTimer !== undefined) window.clearTimeout(jumpTimer)
    if (alignTimer !== undefined) window.clearTimeout(alignTimer)
  })

  /**
   * Ask the app's own router to navigate to a link. Solid Router intercepts
   * clicks on internal <a> elements, so a synthetic click on a hidden anchor
   * updates the desktop app's in-memory route (it does not use window.location
   * or the browser history) and triggers its built-in timeline handling for
   * `#message-<id>`: revealing virtualized rows, loading earlier pages when
   * needed, and scrolling the target message into view.
   *
   * Returns true when the router handled the click. The window guard prevents
   * the browser default action if the router did not intercept it.
   */
  function clickInternalLink(url: string): boolean {
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.setAttribute("replace", "")
    anchor.setAttribute("noscroll", "")
    anchor.style.display = "none"
    document.body.appendChild(anchor)
    let handled = false
    const guard = (event: MouseEvent) => {
      handled = event.defaultPrevented
      if (!event.defaultPrevented) event.preventDefault()
    }
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, view: window })
    window.addEventListener("click", guard)
    try {
      anchor.dispatchEvent(event)
    } finally {
      window.removeEventListener("click", guard)
      anchor.remove()
    }
    return handled
  }

  /**
   * Wait for the app's navigation to mount the target row (virtualized rows
   * and older history load asynchronously) and align it just below the sticky
   * session header. Verification after a short settle also corrects the small
   * offset the app sometimes leaves when it scrolls a virtualized row.
   */
  function scheduleAlignment(id: string, seq: number, deadline: number, offset: number): void {
    if (seq !== jumpSeq) return
    const target = findTimelineTarget(id)
    if (target) {
      alignTimelineTarget(target, offset)
      alignTimer = window.setTimeout(() => {
        alignTimer = undefined
        if (seq !== jumpSeq) return
        const settled = findTimelineTarget(id)
        if (settled) alignTimelineTarget(settled, offset)
      }, 350)
      return
    }
    if (Date.now() > deadline) return
    alignTimer = window.setTimeout(() => {
      alignTimer = undefined
      scheduleAlignment(id, seq, deadline, offset)
    }, 120)
  }

  /**
   * Jump the conversation timeline to a user message through the app route's
   * `#message-<id>` navigation. The hash is always cleared first, then set
   * after the router applies the intermediate navigation: the router ignores
   * a navigation whose value is unchanged (for example re-clicking the same
   * message, or a restored route that still carries the same hash).
   */
  function jumpToMessage(id: string): void {
    if (typeof document === "undefined") return
    const route = ctx.router.path()
    if (!route) return
    setActiveMessageID(id)
    const seq = ++jumpSeq
    if (jumpTimer !== undefined) {
      window.clearTimeout(jumpTimer)
      jumpTimer = undefined
    }
    if (alignTimer !== undefined) {
      window.clearTimeout(alignTimer)
      alignTimer = undefined
    }
    clickInternalLink(route)
    jumpTimer = window.setTimeout(() => {
      jumpTimer = undefined
      if (seq !== jumpSeq) return
      if (!clickInternalLink(`${route}${messageHash(id)}`)) {
        ctx.toast.show({ title: "跳转失败", description: "未能定位到对话中的该条消息", variant: "error" })
        return
      }
      scheduleAlignment(id, seq, Date.now() + 6000, readJumpOffset(ctx.options))
    }, 150)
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
    setActiveMessageID(null)
    jumpSeq += 1
    if (jumpTimer !== undefined) {
      window.clearTimeout(jumpTimer)
      jumpTimer = undefined
    }
    if (alignTimer !== undefined) {
      window.clearTimeout(alignTimer)
      alignTimer = undefined
    }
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
