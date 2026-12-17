/**
 * Pure extraction logic: turns a session's message list into
 * 1) user messages (for the outline / jump list), and
 * 2) assets mentioned in the session (links, images, documents, files).
 *
 * No Solid or DOM APIs live here so the logic stays easy to reason about and
 * can be reused or unit tested.
 */
import type {
  PromptFileAttachment,
  SessionMessageAssistant,
  SessionMessageInfo,
  SessionMessageUser,
} from "@opencode/client/promise"

export type AssetKind = "link" | "image" | "document" | "file"

export interface UserMessageItem {
  readonly id: string
  /** 1-based ordinal in the session, matching the outline numbering. */
  readonly index: number
  readonly time: number
  readonly text: string
  /** Number of file attachments sent with this message. */
  readonly files: number
}

export interface AssetItem {
  readonly key: string
  readonly kind: AssetKind
  /** Primary label: link text / file name / attachment name. */
  readonly title: string
  /** Secondary line: URL / directory / mime type. */
  readonly subtitle: string
  /** Where it came from, e.g. "用户附件", "读取文件", "回复链接". */
  readonly origin: string
  /** Web URL or absolute local path (when openable). */
  readonly href?: string
  /** Inline image payload (`data:` URI), previewed in a dialog. */
  dataUri?: string
  readonly mime?: string
  /** The user message this asset belongs to, for "jump to message". */
  readonly messageID?: string
  readonly messageIndex?: number
  readonly time: number
  /** How many times the same asset appeared in the session. */
  count: number
}

const IMAGE_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "avif",
  "tif",
  "tiff",
  "heic",
  "heif",
])

const DOC_EXT = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "md",
  "markdown",
  "rtf",
  "csv",
  "tsv",
  "odt",
  "ods",
  "odp",
  "epub",
  "pages",
  "numbers",
  "key",
  "tex",
  "log",
])

const DOC_MIME =
  /^(application\/(pdf|msword|rtf|epub|vnd\.ms-|vnd\.openxmlformats-officedocument|vnd\.oasis\.opendocument)|text\/)/i

const TOOL_ORIGINS: Record<string, string> = {
  read: "读取文件",
  write: "写入文件",
  edit: "编辑文件",
  multi_edit: "编辑文件",
  apply_patch: "修改文件",
  patch: "修改文件",
  webfetch: "抓取网页",
  fetch: "抓取网页",
  web_fetch: "抓取网页",
  view: "查看文件",
  create: "创建文件",
  delete: "删除文件",
  remove: "删除文件",
}

const PATH_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "multi_edit",
  "view",
  "create",
  "delete",
  "remove",
  "apply_patch",
  "patch",
])

export function fileExtension(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? path
  const base = clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1)
  const dot = base.lastIndexOf(".")
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ""
}

export function baseName(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? path
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? clean
}

export function dirName(path: string): string {
  const clean = path.replace(/[?#].*$/, "")
  const i = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"))
  return i > 0 ? clean.slice(0, i) : ""
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Classify a local file path (with optional MIME type) into an asset kind. */
export function kindForFile(path: string, mime?: string): AssetKind {
  const m = (mime ?? "").toLowerCase()
  const ext = fileExtension(path)
  if (m.startsWith("image/") || IMAGE_EXT.has(ext)) return "image"
  if (DOC_MIME.test(m) || DOC_EXT.has(ext)) return "document"
  return "file"
}

/** Classify a web URL; web pages are links unless they clearly point to an image/document. */
export function kindForUrl(url: string): AssetKind {
  const kind = kindForFile(url)
  return kind === "file" ? "link" : kind
}

/** Turn a path from a tool call or attachment (`file://`, relative or absolute) into an absolute path. */
export function resolveLocalPath(directory: string, raw: string): string {
  let p = raw.trim()
  if (p.startsWith("file://")) {
    try {
      p = decodeURIComponent(new URL(p).pathname)
    } catch {
      p = p.slice("file://".length)
    }
  }
  if (p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p)) return p
  if (p.startsWith("./")) p = p.slice(2)
  const dir = directory.replace(/[\\/]+$/, "")
  return dir ? `${dir}/${p}` : p
}

const TRAILING = ",.;:!?)]}>'\"`，。；：！？）】》"

function trimUrl(url: string): string {
  let out = url
  while (out.length > 0) {
    const last = out[out.length - 1]
    if (!TRAILING.includes(last)) break
    // Keep balanced closing parentheses, e.g. Wikipedia Foo_(bar).
    if (last === ")" && (out.match(/\(/g)?.length ?? 0) >= (out.match(/\)/g)?.length ?? 0)) break
    out = out.slice(0, -1)
  }
  return out
}

interface FoundLink {
  url: string
  label?: string
  image: boolean
}

/** Find markdown links/images, autolinks and bare URLs in a message text. */
export function findLinks(text: string): FoundLink[] {
  const found: FoundLink[] = []
  if (!text || !/https?:\/\//i.test(text)) return found

  const ranges: Array<[number, number]> = []
  let match: RegExpExecArray | null

  const markdownImage = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
  while ((match = markdownImage.exec(text))) {
    const url = trimUrl(match[2])
    if (!isHttpUrl(url)) continue
    found.push({ url, label: match[1]?.trim() || undefined, image: true })
    ranges.push([match.index, match.index + match[0].length])
  }

  const markdownLink = /\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
  while ((match = markdownLink.exec(text))) {
    const start = match.index
    if (ranges.some(([s, e]) => start >= s && start < e)) continue
    const url = trimUrl(match[2])
    if (!isHttpUrl(url)) continue
    found.push({ url, label: match[1]?.trim() || undefined, image: false })
    ranges.push([start, start + match[0].length])
  }

  // Blank out markdown spans so URLs inside them are not counted twice.
  let masked = text
  if (ranges.length > 0) {
    const chars = text.split("")
    for (const [s, e] of ranges) {
      for (let i = s; i < e; i++) chars[i] = " "
    }
    masked = chars.join("")
  }

  const bare = /<?(https?:\/\/[^\s<>"'`]+)>?/gi
  while ((match = bare.exec(masked))) {
    const url = trimUrl(match[1])
    if (!/^https?:\/\/[^\s/]+/i.test(url)) continue
    found.push({ url, image: kindForUrl(url) === "image" })
  }

  // Dedupe inside one text block, merging a label/image flag from later hits.
  const byUrl = new Map<string, FoundLink>()
  const out: FoundLink[] = []
  for (const link of found) {
    const prev = byUrl.get(link.url)
    if (!prev) {
      const copy: FoundLink = { ...link }
      byUrl.set(link.url, copy)
      out.push(copy)
      continue
    }
    if (!prev.label && link.label) prev.label = link.label
    if (link.image) prev.image = true
  }
  return out
}

/** User messages in chronological order (oldest first), numbered from 1. */
export function extractUserMessages(messages: readonly SessionMessageInfo[]): UserMessageItem[] {
  const users = messages.filter((m): m is SessionMessageUser => m.type === "user")
  users.sort((a, b) => a.time.created - b.time.created)
  return users.map((m, i) => ({
    id: m.id,
    index: i + 1,
    time: m.time.created,
    text: m.text ?? "",
    files: m.files?.length ?? 0,
  }))
}

/** Assets mentioned in a session, in order of first appearance. */
export function extractAssets(messages: readonly SessionMessageInfo[], directory: string): AssetItem[] {
  const ordered = [...messages].sort((a, b) => a.time.created - b.time.created)

  // User message ordinals (same numbering as extractUserMessages).
  const userOrdinal = new Map<string, { index: number; id: string }>()
  let ordinal = 0
  for (const m of ordered) {
    if (m.type !== "user") continue
    ordinal += 1
    userOrdinal.set(m.id, { index: ordinal, id: m.id })
  }

  const items: AssetItem[] = []
  const byKey = new Map<string, AssetItem>()

  function add(partial: Omit<AssetItem, "count">): void {
    const existing = byKey.get(partial.key)
    if (existing) {
      existing.count += 1
      if (!existing.dataUri && partial.dataUri) existing.dataUri = partial.dataUri
      return
    }
    const item: AssetItem = { ...partial, count: 1 }
    byKey.set(item.key, item)
    items.push(item)
  }

  function addLink(
    url: string,
    label: string | undefined,
    image: boolean,
    origin: string,
    time: number,
    owner?: { index: number; id: string },
  ): void {
    const kind: AssetKind = image ? "image" : kindForUrl(url)
    const host = hostOf(url)
    const fallback = kind === "image" ? baseName(url) || host || url : host || url
    const title = (label || fallback || url).trim()
    add({
      key: `url:${url}`,
      kind,
      title,
      subtitle: url,
      origin,
      href: url,
      messageID: owner?.id,
      messageIndex: owner?.index,
      time,
    })
  }

  function addTextLinks(
    text: string,
    origin: string,
    time: number,
    owner?: { index: number; id: string },
  ): void {
    for (const link of findLinks(text)) {
      addLink(link.url, link.label, link.image, origin, time, owner)
    }
  }

  function addAttachment(
    file: PromptFileAttachment,
    time: number,
    owner?: { index: number; id: string },
  ): void {
    const mime = file.mime || ""
    const uri = file.source?.type === "uri" ? file.source.uri : undefined
    const label = file.name?.trim() || (uri ? baseName(uri) || uri : "") || "内联附件"

    if (uri && isHttpUrl(uri)) {
      addLink(uri, label !== uri ? label : undefined, kindForUrl(uri) === "image", "用户附件", time, owner)
      return
    }

    if (uri) {
      const absolute = resolveLocalPath(directory, uri)
      const kind = kindForFile(file.name || absolute, mime)
      add({
        key: `file:${absolute}`,
        kind,
        title: label,
        subtitle: dirName(absolute) || (mime ? mime : absolute),
        origin: "用户附件",
        href: absolute,
        mime: mime || undefined,
        messageID: owner?.id,
        messageIndex: owner?.index,
        time,
      })
      return
    }

    // Inline attachment (pasted image/text): data is base64.
    const raw = file.data || ""
    const kind = kindForFile(file.name || mime, mime)
    const isImage = kind === "image" || mime.toLowerCase().startsWith("image/")
    const dataUri = isImage && raw ? (raw.startsWith("data:") ? raw : `data:${mime || "image/png"};base64,${raw}`) : undefined
    add({
      key: `att:inline:${label}:${mime}:${raw.length}:${raw.slice(-24)}`,
      kind: isImage ? "image" : kind,
      title: label,
      subtitle: mime || "内联附件",
      origin: "用户附件",
      dataUri,
      mime: mime || undefined,
      messageID: owner?.id,
      messageIndex: owner?.index,
      time,
    })
  }

  function readString(input: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const key of keys) {
      const value = input[key]
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    return undefined
  }

  function addToolAssets(
    tool: { name?: string; state?: unknown },
    time: number,
    owner?: { index: number; id: string },
  ): void {
    const name = (tool.name || "").toLowerCase()
    const origin = TOOL_ORIGINS[name] ?? `工具 ${tool.name ?? ""}`.trim()
    const state = (tool.state ?? {}) as {
      status?: string
      input?: unknown
      content?: unknown
    }
    const input =
      state.input && typeof state.input === "object"
        ? (state.input as Record<string, unknown>)
        : undefined

    if (input) {
      let pathInput: string | undefined
      let urlInput: string | undefined
      if (PATH_TOOLS.has(name)) {
        pathInput = readString(input, "path", "filePath", "file_path", "filename", "file")
      } else if (name.includes("read") || name.includes("write") || name.includes("edit") || name.includes("file")) {
        pathInput = readString(input, "filePath", "file_path", "path")
      } else {
        pathInput = readString(input, "filePath", "file_path")
      }
      if (name.includes("fetch") || name === "webfetch") {
        urlInput = readString(input, "url", "uri")
      }

      if (urlInput && isHttpUrl(urlInput)) {
        add({
          key: `url:${urlInput}`,
          kind: kindForUrl(urlInput),
          title: hostOf(urlInput) || urlInput,
          subtitle: urlInput,
          origin,
          href: urlInput,
          messageID: owner?.id,
          messageIndex: owner?.index,
          time,
        })
      }
      if (pathInput) {
        const absolute = resolveLocalPath(directory, pathInput)
        add({
          key: `file:${absolute}`,
          kind: kindForFile(absolute),
          title: baseName(absolute) || absolute,
          subtitle: dirName(absolute) || absolute,
          origin,
          href: absolute,
          messageID: owner?.id,
          messageIndex: owner?.index,
          time,
        })
      }
    }

    // Files returned by tools (e.g. images read from disk or fetched).
    const content = Array.isArray(state.content) ? state.content : []
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue
      const file = entry as { type?: string; uri?: string; mime?: string; name?: string | null }
      if (file.type !== "file" || !file.uri) continue
      const uri = file.uri
      const mime = file.mime || ""
      const title = file.name?.trim() || (uri.startsWith("data:") ? "内联文件" : baseName(uri) || uri)

      if (uri.startsWith("data:")) {
        const head = uri.slice(5, 40)
        const dataMime = head.includes(";") ? head.slice(0, head.indexOf(";")) : head.split(",")[0]
        const kind = kindForFile(title, mime || dataMime)
        add({
          key: `att:inline:${title}:${mime}:${uri.length}:${uri.slice(-24)}`,
          kind,
          title,
          subtitle: mime || dataMime || "内联文件",
          origin,
          dataUri: (mime || dataMime).toLowerCase().startsWith("image/") ? uri : undefined,
          mime: mime || dataMime || undefined,
          messageID: owner?.id,
          messageIndex: owner?.index,
          time,
        })
      } else if (isHttpUrl(uri)) {
        add({
          key: `url:${uri}`,
          kind: kindForUrl(uri),
          title,
          subtitle: uri,
          origin,
          href: uri,
          messageID: owner?.id,
          messageIndex: owner?.index,
          time,
        })
      } else if (uri.startsWith("file://") || !uri.includes("://")) {
        const absolute = resolveLocalPath(directory, uri)
        add({
          key: `file:${absolute}`,
          kind: kindForFile(absolute, mime),
          title: file.name?.trim() || baseName(absolute) || absolute,
          subtitle: dirName(absolute) || absolute,
          origin,
          href: absolute,
          mime: mime || undefined,
          messageID: owner?.id,
          messageIndex: owner?.index,
          time,
        })
      }
    }
  }

  let lastUser: { index: number; id: string } | undefined
  for (const message of ordered) {
    const time = message.time.created
    if (message.type === "user") {
      const owner = userOrdinal.get(message.id)
      lastUser = owner
      addTextLinks(message.text ?? "", "用户消息", time, owner)
      for (const file of message.files ?? []) addAttachment(file, time, owner)
      continue
    }
    if (message.type !== "assistant") continue
    const assistant = message as SessionMessageAssistant
    const content = Array.isArray(assistant.content) ? assistant.content : []
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      if (part.type === "text") {
        addTextLinks(part.text ?? "", "回复链接", time, lastUser)
      } else if (part.type === "tool") {
        addToolAssets(part, time, lastUser)
      }
    }
  }

  return items
}
