/**
 * @local/dsh-xuexitong — Host half.
 *
 * Drives a real Microsoft Edge instance over the Chrome DevTools Protocol so the
 * Agent can work Chaoxing / XueXiTong (学习通) pages the way a person does: read the
 * rendered DOM of a frame, click real elements, answer questions, submit.
 *
 * Design notes:
 * - It never calls Chaoxing's private APIs and never forges request parameters; the
 *   browser's own session (kept in PROFILE) carries authentication.
 * - One CDP connection is kept for the lifetime of the plugin so the user's tabs,
 *   scroll position and half-filled forms survive between tool calls.
 * - Nothing is started at apply() time: `xuexitong_launch` owns the browser lifecycle.
 *
 * 2026-12-17 fixes (blank fill-in-the-blank submissions):
 * - `xuexitong_answer` now understands every common question type on the mooc-ans
 *   work page: 单选题 / 多选题 / 判断题 (option spans), 连线题 (dropdowns under
 *   `.line_answer`), 排序题 (dropdowns under `.orderSelect`), and text questions
 *   (填空题 / 简答题 …) rendered either as plain input/textarea or as a UEditor iframe.
 *   After filling, every question is read back and reported (`answered`, `picked`).
 * - New `xuexitong_state` tool reports per-question answered status without guessing.
 * - `xuexitong_submit` now runs a preflight over `.questionLi`: if ANY question is
 *   still unanswered it refuses to click 提交 (throw with details) unless the caller
 *   explicitly passes `force: true`. This is what prevents "填空题还没填就交卷".
 *
 * @module @local/dsh-xuexitong
 */

import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

/** Loader row name. */
export const name = 'xuexitong'
/** The tool registry is the only service this plugin needs. */
export const inject = ['tools']

const EDGE = process.env.XUEXITONG_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.XUEXITONG_CDP_PORT ?? 9229)
const PROFILE = process.env.XUEXITONG_PROFILE ?? path.join(os.homedir(), '.dsh-xuexitong', 'profile')
const CDP = `http://127.0.0.1:${PORT}`

/** Reused CDP connection; re-created only when the previous one dropped. */
let connection = null

/** @returns whether a debuggable browser answers on CDP. */
async function browserAlive() {
  try {
    const res = await fetch(`${CDP}/json/version`, { signal: AbortSignal.timeout(1200) })
    return res.ok
  } catch {
    return false
  }
}

/** Start Edge detached with its own profile and a fixed debug port. */
function startBrowser() {
  const args = [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--start-maximized',
    'https://i.chaoxing.com/',
  ]
  const child = spawn(EDGE, args, { detached: true, stdio: 'ignore' })
  child.unref()
}

/**
 * The tab a tool call operates on.
 * @param browser - the live CDP browser.
 * @param index - explicit position in the context's page list.
 */
async function pickPage(browser, index) {
  const ctx = browser.contexts()[0] ?? (await browser.newContext())
  const pages = ctx.pages()
  if (Number.isInteger(index) && pages[index]) return pages[index]
  const reversed = [...pages].reverse()
  return (
    reversed.find((p) => /mooc1|mooc-ans|\/work\//.test(p.url())) ??
    reversed.find((p) => /chaoxing|fanya/.test(p.url())) ??
    pages[pages.length - 1]
  )
}

/** Connect (once) and run `fn` against the selected page. */
async function withPage(index, fn) {
  if (!(await browserAlive())) {
    throw new Error('学习通浏览器未运行；先调用 xuexitong_launch')
  }
  if (!connection || !connection.isConnected()) {
    connection = await chromium.connectOverCDP(CDP)
  }
  const page = await pickPage(connection, index)
  if (!page) throw new Error('没有可用标签页；先调用 xuexitong_launch')
  return fn(page, connection)
}

/** Frame summary of a page: url, length and a short head of each frame's text. */
async function frameDigest(page) {
  const frames = []
  for (const [i, frame] of page.frames().entries()) {
    const text = await frame.evaluate(() => document.body?.innerText ?? '').catch(() => '')
    frames.push({ i, url: frame.url().slice(0, 160), chars: text.length, head: text.replace(/\s+/g, ' ').trim().slice(0, 120) })
  }
  return frames
}

/** Read a frame's innerText, falling back to the main frame. */
async function readFrame(page, index, maxChars) {
  const frames = page.frames()
  const frame = frames[Number.isInteger(index) ? index : 0] ?? page.mainFrame()
  const text = await frame.evaluate(() => document.body?.innerText ?? '').catch(() => '')
  const clean = text.replace(/[ \t]+/g, ' ').trim()
  return { frame: frames.indexOf(frame), url: frame.url(), chars: clean.length, text: clean.slice(0, maxChars) }
}

const textOutput = (schema) => ({
  schema,
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2).slice(0, 12000) }],
})

/* ------------------------------------------------------------------ *
 * Question state & answering helpers (2026-12-17)
 * ------------------------------------------------------------------ */

/** Extract option letters from "C,E,D" / "CED" / "c e d". */
function parseLetters(value) {
  return String(value ?? '').toUpperCase().match(/[A-Z]/g) ?? []
}

/**
 * Read the answer state of every `.questionLi` in a frame.
 * Runs in the page context; must stay self-contained.
 */
async function readState(frame) {
  return frame.evaluate(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
    const questions = Array.from(document.querySelectorAll('.questionLi'))
    return questions.map((q, i) => {
      const qid = q.getAttribute('data') || ''
      const type = q.getAttribute('typename') || ''
      const hidden = q.querySelector(`input[type="hidden"][id="answer${qid}"]`)
      const raw = hidden ? String(hidden.value || '') : ''
      let mode = 'text'
      let answered = false
      let picked = ''
      let blanks = 0
      let filled = 0

      if (/单选|多选|判断/.test(type)) {
        mode = 'choice'
        const spans = Array.from(q.querySelectorAll('span[class*="num_option"]'))
        const sel = spans.filter((s) => /check/.test(String(s.className))).map((s) => norm(s.innerText))
        picked = sel.join('')
        answered = sel.length > 0
      } else if (type.includes('连线')) {
        mode = 'matching'
        const cts = Array.from(q.querySelectorAll('.line_answer_ct'))
        const vals = cts.map((ct) => norm(ct.querySelector('span[id^="select"]')?.innerText || ''))
        picked = vals.join(',')
        answered = cts.length > 0 && vals.every((v) => v && v !== '-') && !/null/i.test(raw)
      } else if (type.includes('排序')) {
        mode = 'ordering'
        const vals = Array.from(q.querySelectorAll('.orderSelect .order_box span[class^="sortSelect"]')).map((s) => norm(s.innerText))
        picked = vals.join(',')
        answered = vals.length > 0 && vals.every((v) => v && v !== '-') && !!raw
      } else {
        mode = 'text'
        const fields = Array.from(
          q.querySelectorAll(
            'textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"])',
          ),
        ).filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null)
        blanks = fields.length
        filled = fields.filter((el) => String(el.value || '').trim()).length
        let editor = ''
        for (const f of Array.from(q.querySelectorAll('iframe'))) {
          try {
            const d = f.contentDocument
            if (d && d.body) editor += ' ' + (d.body.innerText || '')
          } catch {
            /* cross-origin: ignore */
          }
        }
        editor = norm(editor)
        picked = [
          ...fields.map((el) => String(el.value || '').trim().slice(0, 40)).filter(Boolean),
          ...(editor ? [editor.slice(0, 80)] : []),
        ].join(' | ')
        const rawAnswered = !!raw && raw !== '[]' && raw !== 'null'
        const visibleAnswered = (blanks > 0 && filled >= blanks) || !!editor
        answered = visibleAnswered || (blanks === 0 && rawAnswered)
      }

      return { q: i + 1, qid, type, mode, answered, picked, raw: raw.slice(0, 160), blanks, filled }
    })
  })
}

/** Click options for 单选题 / 多选题 / 判断题. */
async function answerChoice(frame, index, want, type) {
  const qLoc = frame.locator('.questionLi').nth(index)
  const letters = [...new Set(parseLetters(want))]
  if (!letters.length) return { ok: false, reason: '没有给出选项字母' }
  const isMulti = type.includes('多选')
  if (!isMulti && letters.length > 1) return { ok: false, reason: '单选题/判断题只接受一个字母' }
  const spans = qLoc.locator('span[class*="num_option"]')
  const n = await spans.count()
  const shown = []
  for (let j = 0; j < n; j++) shown.push((await spans.nth(j).innerText()).replace(/\s+/g, ' ').trim())
  for (const L of letters) {
    if (!shown.includes(L)) return { ok: false, reason: `找不到选项 ${L}（现有：${shown.join('')}）` }
  }
  for (let j = 0; j < n; j++) {
    const isSelected = /check/.test(String((await spans.nth(j).getAttribute('class')) || ''))
    const shouldSelect = letters.includes(shown[j])
    if (shouldSelect && !isSelected) {
      await spans.nth(j).locator('xpath=ancestor::div[contains(@class,"answerBg")][1]').click({ timeout: 5000 })
      await frame.page().waitForTimeout(120)
    } else if (!shouldSelect && isSelected && isMulti) {
      // deselect a previously-selected wrong option in multiple-choice questions
      await spans.nth(j).locator('xpath=ancestor::div[contains(@class,"answerBg")][1]').click({ timeout: 5000 })
      await frame.page().waitForTimeout(120)
    }
  }
  return { ok: true }
}

/** Fill a 连线题: answer letters follow blank numbers 1..n (e.g. "C,E,D,A,B,F"). */
async function answerMatching(frame, index, want) {
  const qLoc = frame.locator('.questionLi').nth(index)
  const cts = qLoc.locator('.line_answer_ct')
  const n = await cts.count()
  const letters = parseLetters(want)
  if (n === 0) return { ok: false, reason: '没找到连线题的空位' }
  if (letters.length < n) return { ok: false, reason: `连线题需要 ${n} 个字母（按空号 1..${n} 顺序）` }
  const nums = []
  for (let j = 0; j < n; j++) nums.push((await cts.nth(j).locator('.line_option').innerText()).replace(/\s+/g, ' ').trim())
  for (let j = 0; j < n; j++) {
    const ct = cts.nth(j)
    const num = nums[j]
    const target = letters[Number(num) - 1] ?? letters[j]
    const cur = (await ct.locator('span[id^="select"]').innerText()).replace(/\s+/g, ' ').trim()
    if (cur === target) continue
    await ct.locator('strong.selectBox p').click({ timeout: 5000 })
    await frame.page().waitForTimeout(260)
    const lis = ct.locator('ul.options li')
    const c = await lis.count()
    let done = false
    for (let k = 0; k < c; k++) {
      if ((await lis.nth(k).locator('a').innerText()).trim() === target) {
        await lis.nth(k).click({ timeout: 5000 })
        done = true
        break
      }
    }
    if (!done) return { ok: false, reason: `连线题第 ${num} 空找不到选项 ${target}` }
    await frame.page().waitForTimeout(200)
  }
  return { ok: true }
}

/** Fill a 排序题: answer letters are the left-to-right order (e.g. "C,E,B,A,D"). */
async function answerOrdering(frame, index, want) {
  const qLoc = frame.locator('.questionLi').nth(index)
  const boxes = qLoc.locator('.orderSelect .order_box')
  const n = await boxes.count()
  const letters = parseLetters(want)
  if (n === 0) return { ok: false, reason: '没找到排序题的下拉框' }
  if (letters.length !== n) return { ok: false, reason: `排序题需要 ${n} 个字母（从左到右顺序）` }
  for (let j = 0; j < n; j++) {
    const box = boxes.nth(j)
    const cur = (await box.locator('span[class^="sortSelect"]').innerText()).replace(/\s+/g, ' ').trim()
    const target = letters[j]
    if (cur === target) continue
    await box.locator('p').click({ timeout: 5000 })
    await frame.page().waitForTimeout(260)
    const lis = box.locator('ul.options li')
    const c = await lis.count()
    let done = false
    for (let k = 0; k < c; k++) {
      if ((await lis.nth(k).locator('a').innerText()).trim() === target) {
        await lis.nth(k).click({ timeout: 5000 })
        done = true
        break
      }
    }
    if (!done) return { ok: false, reason: `排序题第 ${j + 1} 个下拉框找不到 ${target}` }
    await frame.page().waitForTimeout(200)
  }
  return { ok: true }
}

/**
 * Fill a text question (填空题 / 简答题 …).
 * Supports plain <input type=text> / <textarea> and UEditor iframes.
 * For 填空题 multiple blanks are separated by "|" in the answer string.
 */
async function answerText(frame, index, want, type) {
  const qLoc = frame.locator('.questionLi').nth(index)
  const isFill = /填空/.test(type)
  const parts = isFill ? String(want).split('|').map((s) => s.trim()) : [String(want)]
  const remaining = [...parts]
  let filledPlain = 0
  const plain = qLoc.locator(
    'textarea:visible, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):visible',
  )
  const plainCount = await plain.count()
  for (let j = 0; j < plainCount; j++) {
    const v = remaining.length ? remaining.shift() : ''
    const el = plain.nth(j)
    await el.fill(v)
    await el.evaluate((node) => {
      node.dispatchEvent(new Event('input', { bubbles: true }))
      node.dispatchEvent(new Event('change', { bubbles: true }))
      node.dispatchEvent(new Event('blur', { bubbles: true }))
    })
    filledPlain++
  }

  const iframes = qLoc.locator('iframe')
  const iframeCount = await iframes.count()
  let filledEditors = 0
  let method = ''
  let editorTexts = []
  if (iframeCount > 0) {
    if (remaining.length) editorTexts = remaining.splice(0)
    else if (plainCount === 0) editorTexts = [...parts]
  }
  if (editorTexts.length) {
    // UEditor: prefer its API (setContent + sync); fall back to contentDocument.
    const r = await frame.evaluate(
      ({ index, texts }) => {
        const q = document.querySelectorAll('.questionLi')[index]
        const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const out = { filled: 0, method: '' }
        try {
          const UE = window.UE
          if (UE && UE.instants) {
            for (const key of Object.keys(UE.instants)) {
              const ed = UE.instants[key]
              if (!ed) continue
              let c = ed.container
              if (typeof c === 'string') c = document.getElementById(c)
              let inQ = false
              try {
                inQ = !!(c && c.nodeType === 1 && q.contains(c))
              } catch {}
              if (!inQ) {
                try {
                  const fe = ed.iframe && ed.iframe.frameElement
                  inQ = !!(fe && q.contains(fe))
                } catch {}
              }
              if (!inQ) continue
              if (typeof ed.setContent === 'function') {
                ed.setContent(texts[out.filled] ?? '')
                if (typeof ed.sync === 'function') ed.sync()
                out.filled++
                out.method = 'ueditor'
              }
            }
          }
        } catch {}
        if (out.filled === 0) {
          for (const f of Array.from(q.querySelectorAll('iframe'))) {
            let d = null
            try {
              d = f.contentDocument
            } catch {}
            if (!d || !d.body) continue
            try {
              d.body.innerHTML = '<p>' + esc(texts[out.filled] ?? '') + '</p>'
              d.body.dispatchEvent(new Event('input', { bubbles: true }))
              out.filled++
              out.method = 'iframe'
            } catch {}
          }
        }
        return out
      },
      { index, texts: editorTexts },
    )
    filledEditors = r.filled
    method = r.method
  }

  if (filledPlain === 0 && filledEditors === 0) {
    return { ok: false, reason: '该题没有找到可填写的输入框或编辑器' }
  }
  return { ok: true, ...(method ? { method } : {}), ...(remaining.length ? { unused: remaining.length } : {}) }
}

/* ------------------------------------------------------------------ *
 * Chapter scanning, single-task completion & batch (2026-12-17)
 * ------------------------------------------------------------------ */

/** Read the chapter list out of a `studentcourse` iframe. */
async function readChapterList(scFrame) {
  return scFrame.evaluate(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
    const items = Array.from(document.querySelectorAll('.chapter_item[id^="cur"]'))
    return items.map((e) => {
      const num = norm(e.querySelector('.catalog_sbar')?.innerText || '')
      const title = norm(e.getAttribute('title') || '')
      const pendingRaw = norm(e.querySelector('.catalog_jindu')?.innerText || '')
      const pending = /^\d+$/.test(pendingRaw) ? Number(pendingRaw) : 0
      const done = !!e.querySelector('.catalog_state.icon_yiwanc')
      let unit = ''
      try {
        const u = e.closest('.chapter_unit')
        if (u) {
          const h = u.querySelector('.chapter_Thats_bnt .catalog_name') || u.querySelector('.chapter_Thats_bnt')
          unit = norm(h?.innerText || '').slice(0, 60)
        }
      } catch {}
      return { id: e.id.slice(3), num, title, unit, pending, done }
    }).filter((x) => x.id)
  })
}

/** Locate the 章节 iframe on the current page, clicking the 章节 nav if necessary. */
async function ensureChapterFrame(page) {
  let sc = page.frames().find((f) => f.url().includes('studentcourse'))
  if (sc) return sc
  const main = page.frames()[0]
  await main.locator('a[title="章节"]').first().click({ timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(4000)
  sc = page.frames().find((f) => f.url().includes('studentcourse'))
  return sc || null
}

/**
 * Complete the task point (video or PDF) of the currently open chapter study page.
 * Shared by xuexitong_complete_task and xuexitong_batch.
 */
async function completeChapterTask(page, { mode = 'auto', maxSeconds = 0, pollMs = 3000 } = {}) {
  const cap = Number(maxSeconds ?? 0)
  const poll = Math.max(1000, Number(pollMs ?? 3000))
  const t0 = Date.now()
  let vf = null
  if (mode !== 'pdf') {
    for (const f of page.frames()) {
      const has = await f.evaluate(() => !!document.querySelector('video')).catch(() => false)
      if (has) { vf = f; break }
    }
  }
  if (vf) {
    let dur = 0
    for (let i = 0; i < 40; i++) {
      const st = await vf.evaluate(() => { const el = document.querySelector('video'); return el ? { d: el.duration } : null }).catch(() => null)
      if (st && isFinite(st.d) && st.d > 0) { dur = st.d; break }
      await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.play().catch(() => {}) } }).catch(() => {})
      await page.waitForTimeout(1000)
    }
    if (!dur) throw new Error('当前页面没有找到可播放的视频（或视频时长不可用）')
    await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.playbackRate = 1; el.play().catch(() => {}) } }).catch(() => {})
    while (true) {
      await page.waitForTimeout(poll)
      const st = await vf.evaluate(() => { const el = document.querySelector('video'); return el ? { cur: el.currentTime, dur: el.duration, paused: el.paused, ended: el.ended, rate: el.playbackRate } : null }).catch(() => null)
      if (!st) break
      if (st.paused && !st.ended) {
        await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.play().catch(() => {}) } }).catch(() => {})
      }
      const elapsed = (Date.now() - t0) / 1000
      const reached = st.ended || st.cur >= st.dur * 0.93
      if (reached) {
        await page.waitForTimeout(6000)
        return { kind: 'video', reached: true, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate }
      }
      if (cap > 0 && elapsed >= cap) {
        return { kind: 'video', reached: false, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate, note: 'maxSeconds reached; call again to continue watching' }
      }
      if (elapsed > st.dur + 180) {
        return { kind: 'video', reached: false, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate, note: 'did not reach 90% before timeout' }
      }
    }
    return { kind: 'video', reached: false, durationSec: Math.round(dur), elapsedSec: Math.round((Date.now() - t0) / 1000), note: 'video element disappeared' }
  }
  let rf = null
  for (const f of page.frames()) { if (/pan-yz\.chaoxing\.com/.test(f.url())) { rf = f; break } }
  if (!rf) throw new Error('当前页面没有找到视频或 PDF 阅读器（可能是章节测验等其他任务类型）')
  const h = await rf.evaluate(() => document.documentElement.scrollHeight)
  for (let y = 0; y <= h; y += 600) { await rf.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(300) }
  await rf.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(4000)
  return { kind: 'pdf', scrolled: true, scrollHeight: h, elapsedSec: Math.round((Date.now() - t0) / 1000) }
}

/**
 * Register the XueXiTong tool family.
 * @param ctx - registrant context carrying the tool registry.
 */
export function apply(ctx) {
  ctx.tools.register({
    name: 'xuexitong_launch',
    description:
      'Start (or reuse) the dedicated Edge window that XueXiTong work happens in. Keeps a persistent login profile under ~/.dsh-xuexitong/profile, so the user signs in by hand once and later calls reuse that session. Call this first; it returns whether the CDP endpoint is live.',
    parameters: {
      waitMs: { type: 'integer', description: 'How long to wait for the debug port, default 15000.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['cdp', 'alreadyRunning', 'profile', 'edge'],
      properties: {
        cdp: { type: 'boolean' },
        alreadyRunning: { type: 'boolean' },
        profile: { type: 'string' },
        edge: { type: 'string' },
      },
    }),
    async execute(args) {
      const waitMs = Number(args.waitMs ?? 15000)
      const alreadyRunning = await browserAlive()
      if (!alreadyRunning) {
        startBrowser()
        const deadline = Date.now() + waitMs
        while (Date.now() < deadline && !(await browserAlive())) {
          await new Promise((resolve) => setTimeout(resolve, 400))
        }
      }
      return { cdp: await browserAlive(), alreadyRunning, profile: PROFILE, edge: EDGE }
    },
  })

  ctx.tools.register({
    name: 'xuexitong_open',
    description:
      'Navigate the selected XueXiTong tab to a URL and return its title, the rendered text and a per-frame digest. Chaoxing nests content in iframes, so read the digest before reading text: the useful frame is often not frame 0.',
    parameters: {
      url: { type: 'string', description: 'Absolute URL, e.g. a mooc1/mooc2-ans page copied from the browser.', required: true },
      page: { type: 'integer', description: 'Tab index in the browser, default: pick the most likely XueXiTong tab.', required: false },
      waitMs: { type: 'integer', description: 'Settle time after load, default 3000.', required: false },
      maxChars: { type: 'integer', description: 'Text cap, default 6000.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['url', 'title', 'text', 'frames'],
      properties: {
        url: { type: 'string' },
        title: { type: 'string' },
        text: { type: 'string' },
        frames: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      return withPage(args.page, async (page) => {
        await page.goto(String(args.url), { waitUntil: 'domcontentloaded', timeout: 45000 })
        await page.waitForTimeout(Number(args.waitMs ?? 3000))
        const body = await readFrame(page, 0, Number(args.maxChars ?? 6000))
        return { url: page.url(), title: await page.title(), text: body.text, frames: await frameDigest(page) }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_read',
    description:
      'Read the currently open XueXiTong tab without navigating: title, a per-frame digest, and the innerText of one chosen frame. Use it to inspect an assignment, grab question text, or check a result page after submitting.',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      frame: { type: 'integer', description: 'Frame index to read, default 0.', required: false },
      maxChars: { type: 'integer', description: 'Text cap, default 6000.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['url', 'title', 'frame', 'chars', 'text', 'frames'],
      properties: {
        url: { type: 'string' },
        title: { type: 'string' },
        frame: { type: 'integer' },
        chars: { type: 'integer' },
        text: { type: 'string' },
        frames: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      return withPage(args.page, async (page) => {
        await page.waitForTimeout(500)
        const body = await readFrame(page, args.frame, Number(args.maxChars ?? 6000))
        return {
          url: page.url(),
          title: await page.title(),
          frame: body.frame,
          chars: body.chars,
          text: body.text,
          frames: await frameDigest(page),
        }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_click',
    description:
      'Click one element of the open XueXiTong tab, either by visible text or by CSS selector, inside a chosen frame. Uses a real browser click when the element accepts pointer events and falls back to a DOM click when an overlay intercepts them.',
    parameters: {
      text: { type: 'string', description: 'Visible text of the element to click.', required: false },
      selector: { type: 'string', description: 'CSS selector, used instead of text.', required: false },
      frame: { type: 'integer', description: 'Frame index, default 0.', required: false },
      nth: { type: 'integer', description: 'Zero-based match index, default 0.', required: false },
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['clicked', 'via', 'target', 'urlAfter', 'framesAfter'],
      properties: {
        clicked: { type: 'boolean' },
        via: { type: 'string' },
        target: { type: 'string' },
        urlAfter: { type: 'string' },
        framesAfter: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      if (!args.text && !args.selector) throw new Error('需要 text 或 selector')
      return withPage(args.page, async (page) => {
        await page.waitForTimeout(400)
        const frames = page.frames()
        const frame = frames[Number(args.frame ?? 0)] ?? page.mainFrame()
        const nth = Number(args.nth ?? 0)
        let via = 'dom'
        let target = String(args.selector ?? args.text)
        if (args.selector) {
          const locator = frame.locator(String(args.selector)).nth(nth)
          await locator.click({ timeout: 8000 }).then(() => { via = 'pointer' })
        } else {
          const locator = frame.getByText(String(args.text), { exact: false }).nth(nth)
          await locator.click({ timeout: 8000 }).then(() => { via = 'pointer' }).catch(async () => {
            const info = await frame.evaluate((needle) => {
              const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
              const leaf = Array.from(document.querySelectorAll('*')).find(
                (n) => n.childElementCount === 0 && norm(n.innerText).includes(needle)
              )
              if (!leaf) return null
              leaf.scrollIntoView({ block: 'center' })
              leaf.click()
              return norm(leaf.innerText).slice(0, 60)
            }, String(args.text))
            if (!info) throw new Error(`找不到文本 "${args.text}"`)
            target = info
          })
        }
        await page.waitForTimeout(2500)
        return {
          clicked: true,
          via,
          target,
          urlAfter: page.url(),
          framesAfter: await frameDigest(page),
        }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_state',
    description:
      'Report, for every question on the open assignment page, its type and whether it is answered (plus what is currently selected/typed). Always call this before submitting to confirm nothing is left blank — xuexitong_submit runs the same check automatically.',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      frame: { type: 'integer', description: 'Frame index holding the questions, default 0.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['total', 'answered', 'unanswered', 'questions'],
      properties: {
        total: { type: 'integer' },
        answered: { type: 'integer' },
        unanswered: { type: 'array', items: { type: 'integer' } },
        questions: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      return withPage(args.page, async (page) => {
        const frames = page.frames()
        const frame = frames[Number(args.frame ?? 0)] ?? page.mainFrame()
        const state = await readState(frame)
        return {
          total: state.length,
          answered: state.filter((q) => q.answered).length,
          unanswered: state.filter((q) => !q.answered).map((q) => q.q),
          questions: state,
        }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_complete_task',
    description:
      'Complete the task point of the chapter study page that is currently open (a mooc1 studentstudy page opened from the course chapter list). ' +
      'For a video it plays at normal 1x speed and stays on the page until the watch requirement (≥90% of the duration / playback ends) is reached; ' +
      'for a PDF document it scrolls through every page of the player. It waits in real time (a 10-minute video takes about 10 minutes). ' +
      'Returns what kind of task it found, the duration, final progress and elapsed seconds. Use maxSeconds to cap a single call (call again to continue).',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      mode: { type: 'string', description: 'auto (default), video or pdf.', required: false },
      maxSeconds: { type: 'integer', description: 'Optional cap for this call in seconds; for long videos call again to continue.', required: false },
      pollMs: { type: 'integer', description: 'Progress poll interval, default 3000.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: true,
      required: ['kind'],
      properties: {
        kind: { type: 'string' },
        reached: { type: 'boolean' },
        durationSec: { type: 'number' },
        progressSec: { type: 'number' },
        elapsedSec: { type: 'number' },
        scrollHeight: { type: 'number' },
        note: { type: 'string' },
      },
    }),
    async execute(args) {
      const mode = String(args.mode ?? 'auto').toLowerCase()
      const cap = Number(args.maxSeconds ?? 0)
      const poll = Math.max(1000, Number(args.pollMs ?? 3000))
      return withPage(args.page, async (page) => {
        const t0 = Date.now()
        let vf = null
        if (mode !== 'pdf') {
          for (const f of page.frames()) {
            const has = await f.evaluate(() => !!document.querySelector('video')).catch(() => false)
            if (has) { vf = f; break }
          }
        }
        if (vf) {
          let dur = 0
          for (let i = 0; i < 40; i++) {
            const st = await vf.evaluate(() => { const el = document.querySelector('video'); return el ? { d: el.duration } : null }).catch(() => null)
            if (st && isFinite(st.d) && st.d > 0) { dur = st.d; break }
            await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.play().catch(() => {}) } }).catch(() => {})
            await page.waitForTimeout(1000)
          }
          if (!dur) throw new Error('当前页面没有找到可播放的视频（或视频时长不可用）')
          await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.playbackRate = 1; el.play().catch(() => {}) } }).catch(() => {})
          while (true) {
            await page.waitForTimeout(poll)
            const st = await vf.evaluate(() => { const el = document.querySelector('video'); return el ? { cur: el.currentTime, dur: el.duration, paused: el.paused, ended: el.ended, rate: el.playbackRate } : null }).catch(() => null)
            if (!st) break
            if (st.paused && !st.ended) {
              await vf.evaluate(() => { const el = document.querySelector('video'); if (el) { el.muted = true; el.play().catch(() => {}) } }).catch(() => {})
            }
            const elapsed = (Date.now() - t0) / 1000
            const reached = st.ended || st.cur >= st.dur * 0.93
            if (reached) {
              await page.waitForTimeout(6000)
              return { kind: 'video', reached: true, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate }
            }
            if (cap > 0 && elapsed >= cap) {
              return { kind: 'video', reached: false, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate, note: 'maxSeconds reached; call again to continue watching' }
            }
            if (elapsed > st.dur + 180) {
              return { kind: 'video', reached: false, durationSec: Math.round(st.dur), progressSec: Math.round(st.cur), elapsedSec: Math.round(elapsed), rate: st.rate, note: 'did not reach 90% before timeout' }
            }
          }
          return { kind: 'video', reached: false, durationSec: Math.round(dur), elapsedSec: Math.round((Date.now() - t0) / 1000), note: 'video element disappeared' }
        }
        let rf = null
        for (const f of page.frames()) { if (/pan-yz\.chaoxing\.com/.test(f.url())) { rf = f; break } }
        if (!rf) throw new Error('当前页面没有找到视频或 PDF 阅读器；先打开对应的章节页面')
        const h = await rf.evaluate(() => document.documentElement.scrollHeight)
        for (let y = 0; y <= h; y += 600) { await rf.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(300) }
        await rf.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(4000)
        return { kind: 'pdf', scrolled: true, scrollHeight: h, elapsedSec: Math.round((Date.now() - t0) / 1000) }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_scan',
    description:
      'Scan the chapter list of the course page that is currently open and report every chapter task point: number, title, pending count and done flag. ' +
      'Returns the pending-only list plus totals (total / pendingCount / pendingPoints). If the page is a course page without the 章节 tab open, it switches to 章节 first.',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: true,
      required: ['total', 'pendingCount', 'pendingPoints', 'pending'],
      properties: {
        courseId: { type: 'string' },
        total: { type: 'integer' },
        pendingCount: { type: 'integer' },
        pendingPoints: { type: 'integer' },
        pending: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        chapters: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      return withPage(args.page, async (page) => {
        let sc = await ensureChapterFrame(page)
        if (!sc) throw new Error('没有找到课程章节列表（studentcourse iframe）；先打开课程页再调用 xuexitong_scan')
        let chapters = await readChapterList(sc)
        if (!chapters.length) { await page.waitForTimeout(2500); chapters = await readChapterList(sc) }
        if (!chapters.length) throw new Error('章节列表为空：页面可能还在加载，稍后重试')
        const pending = chapters.filter((c) => c.pending > 0)
        let courseId = ''
        try { courseId = new URL(page.url()).searchParams.get('courseid') || '' } catch {}
        return {
          courseId,
          total: chapters.length,
          pendingCount: pending.length,
          pendingPoints: pending.reduce((s, c) => s + (c.pending || 1), 0),
          pending: pending.map((c) => ({ id: c.id, num: c.num, title: c.title, unit: c.unit, pending: c.pending })),
          chapters,
        }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_batch',
    description:
      'One-click batch: scan the current course\'s chapter list, then go through every pending chapter task point in order — open the chapter, complete it (video at 1x until ≥90%; PDF scroll to bottom), return to the chapter list, and continue until nothing is pending or maxChapters is reached. ' +
      'Chapters without a video/PDF player (e.g. chapter quizzes or other task types) are reported as skipped. It waits in real time (a 10-minute video takes about 10 minutes). Use dryRun:true to only list what would be done.',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      maxChapters: { type: 'integer', description: 'Max pending chapters to process in this call; 0 = all. Default 0.', required: false },
      dryRun: { type: 'boolean', description: 'If true, only list pending chapters without opening them. Default false.', required: false },
      maxSeconds: { type: 'integer', description: 'Optional cap per item (seconds); a capped video is reported as skipped. 0 = no cap.', required: false },
      pollMs: { type: 'integer', description: 'Video progress poll interval, default 3000.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: true,
      required: ['total', 'processed', 'skipped', 'failed', 'remaining'],
      properties: {
        dryRun: { type: 'boolean' },
        total: { type: 'integer' },
        plan: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        processed: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        skipped: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        failed: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        remaining: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        elapsedSec: { type: 'number' },
      },
    }),
    async execute(args) {
      const maxChapters = Number(args.maxChapters ?? 0)
      const dryRun = args.dryRun === true
      const pollMs = Math.max(1000, Number(args.pollMs ?? 3000))
      const maxSeconds = Number(args.maxSeconds ?? 0)
      return withPage(args.page, async (page) => {
        const t0 = Date.now()
        let sc = await ensureChapterFrame(page)
        if (!sc) throw new Error('没有找到课程章节列表（studentcourse iframe）；先打开课程页')
        const courseUrl = page.url()
        let chapters = await readChapterList(sc)
        if (!chapters.length) { await page.waitForTimeout(2500); chapters = await readChapterList(sc) }
        let pending = chapters.filter((c) => c.pending > 0)
        if (dryRun) {
          return {
            dryRun: true,
            total: chapters.length,
            plan: pending.map((c) => ({ id: c.id, num: c.num, title: c.title, unit: c.unit, pending: c.pending })),
            processed: [],
            skipped: [],
            failed: [],
            remaining: pending.map((c) => ({ id: c.id, num: c.num, title: c.title, pending: c.pending })),
          }
        }
        const processed = []
        const skipped = []
        const failed = []
        const attempted = new Set()
        while (true) {
          if (maxChapters > 0 && attempted.size >= maxChapters) break
          const target = pending.find((c) => !attempted.has(c.id))
          if (!target) break
          attempted.add(target.id)
          const entry = { id: target.id, num: target.num, title: target.title }
          let opened = false
          try {
            opened = await sc.evaluate((id) => { const el = document.getElementById('cur' + id); if (!el) return false; el.click(); return true }, target.id)
          } catch {}
          if (!opened) { failed.push({ ...entry, reason: '找不到章节节点' }); continue }
          let entered = false
          for (let i = 0; i < 30; i++) {
            await page.waitForTimeout(500)
            if (!page.url().includes('/mycourse/stu')) { entered = true; break }
          }
          if (!entered) { failed.push({ ...entry, reason: '进入章节页超时' }) } else {
            try {
              const res = await completeChapterTask(page, { pollMs, maxSeconds })
              if (res.kind === 'video' && res.reached === false) skipped.push({ ...entry, kind: res.kind, reason: res.note || 'video not finished', progressSec: res.progressSec, durationSec: res.durationSec })
              else processed.push({ ...entry, ...res })
            } catch (e) {
              skipped.push({ ...entry, reason: String(e?.message ?? e) })
            }
          }
          await page.goto(courseUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {})
          await page.waitForTimeout(3500)
          sc = page.frames().find((f) => f.url().includes('studentcourse')) || (await ensureChapterFrame(page))
          if (!sc) { failed.push({ id: target.id, reason: '返回章节列表失败' }); break }
          chapters = await readChapterList(sc)
          pending = chapters.filter((c) => c.pending > 0)
        }
        return {
          total: chapters.length,
          processed,
          skipped,
          failed,
          remaining: pending.map((c) => ({ id: c.id, num: c.num, title: c.title, pending: c.pending })),
          elapsedSec: Math.round((Date.now() - t0) / 1000),
        }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_answer',
    description:
      'Answer the questions on the open assignment page, one entry per question in page order. Each entry depends on the question type (read typename via xuexitong_state): ' +
      '单选题/判断题 → one letter like "C"; 多选题 → letters like "AC"; ' +
      '连线题 → letters for blanks 1..n, e.g. "C,E,D,A,B,F"; 排序题 → letters left-to-right, e.g. "C,E,B,A,D"; ' +
      '填空题 → the text (multiple blanks separated by "|"), also works for 简答题/论述题 and UEditor iframes. ' +
      'After filling it reads every question back and returns answered/picked — verify them before submitting.',
    parameters: {
      answers: {
        type: 'array',
        required: true,
        description: 'One answer per question in page order. See the tool description for the format of each question type.',
        items: { type: 'string' },
      },
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      frame: { type: 'integer', description: 'Frame index holding the questions, default 0.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['groups', 'answered', 'report'],
      properties: {
        groups: { type: 'integer' },
        answered: { type: 'integer' },
        report: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
      },
    }),
    async execute(args) {
      const answers = (args.answers ?? []).map((s) => String(s ?? '').trim())
      if (!answers.length) throw new Error('answers 不能为空')
      return withPage(args.page, async (page) => {
        const frames = page.frames()
        const frame = frames[Number(args.frame ?? 0)] ?? page.mainFrame()
        const before = await readState(frame)
        if (!before.length) throw new Error('当前页面没有找到题目（.questionLi）；先打开作业作答页')
        const report = []
        for (let i = 0; i < before.length; i++) {
          const q = before[i]
          const want = answers[i]
          if (want == null || want === '') {
            report.push({ q: i + 1, type: q.type, ok: false, reason: '未提供答案' })
            continue
          }
          let res
          try {
            if (q.mode === 'choice') res = await answerChoice(frame, i, want, q.type)
            else if (q.mode === 'matching') res = await answerMatching(frame, i, want)
            else if (q.mode === 'ordering') res = await answerOrdering(frame, i, want)
            else res = await answerText(frame, i, want, q.type)
          } catch (e) {
            res = { ok: false, reason: String(e?.message ?? e) }
          }
          report.push({ q: i + 1, type: q.type, want, ...res })
          await page.waitForTimeout(220)
        }
        await page.waitForTimeout(350)
        const after = await readState(frame)
        for (const r of report) {
          const a = after[r.q - 1]
          if (a) {
            r.answered = a.answered
            r.picked = a.picked
          }
          if (r.ok && a && !a.answered) {
            r.ok = false
            r.reason = '填写后回读未检测到答案'
          }
        }
        return { groups: before.length, answered: after.filter((a) => a.answered).length, report }
      })
    },
  })

  ctx.tools.register({
    name: 'xuexitong_submit',
    description:
      'Click 提交 on the open assignment and confirm the resulting dialog. Before clicking it reads every question and REFUSES to submit while any question is still unanswered (throws with the list; pass force:true only if you really mean to submit blank answers). Returns the page the site lands on and its text.',
    parameters: {
      page: { type: 'integer', description: 'Tab index, default: most likely XueXiTong tab.', required: false },
      waitMs: { type: 'integer', description: 'Settle time after confirming, default 4000.', required: false },
      force: { type: 'boolean', description: 'Bypass the unanswered-question guard and submit anyway. Default false.', required: false },
    },
    output: textOutput({
      type: 'object',
      additionalProperties: false,
      required: ['confirmed', 'url', 'title', 'text'],
      properties: {
        confirmed: { type: 'boolean' },
        url: { type: 'string' },
        title: { type: 'string' },
        text: { type: 'string' },
        preflight: { type: 'object', additionalProperties: true, properties: {} },
      },
    }),
    async execute(args) {
      return withPage(args.page, async (page) => {
        const frame = page.frames()[0] ?? page.mainFrame()
        const state = await readState(frame).catch(() => [])
        const unanswered = state.filter((q) => !q.answered)
        const preflight = {
          total: state.length,
          answered: state.length - unanswered.length,
          unanswered: unanswered.map((q) => ({ q: q.q, type: q.type, picked: q.picked })),
        }
        if (unanswered.length && args.force !== true) {
          throw new Error(
            `已阻止提交：共 ${state.length} 题，仍有 ${unanswered.length} 题未作答（第 ${unanswered.map((q) => q.q).join('、')} 题）。` +
            `请先用 xuexitong_answer 补填并用 xuexitong_state 确认；确实要带空题提交时传 force:true。`,
          )
        }
        const opened = await page
          .getByText('提交', { exact: true })
          .first()
          .click({ timeout: 8000 })
          .then(() => true)
          .catch(() => false)
        if (!opened) throw new Error('找不到提交按钮')
        await page.waitForTimeout(1200)
        const confirmed = await page.evaluate(() => {
          const ok = document.querySelector('#popok')
          if (!ok) return false
          ok.click()
          return true
        })
        await page.waitForTimeout(Number(args.waitMs ?? 4000))
        const body = await readFrame(page, 0, 4000)
        return { confirmed, url: page.url(), title: await page.title(), text: body.text, preflight }
      })
    },
  })
}
