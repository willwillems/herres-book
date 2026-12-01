#!/usr/bin/env node
// Pulls every playlist of the channel from the YouTube Data API and bakes:
//   src/data/library.json     – trimmed snapshot the app is built from
//   public/tiles/tiles-*.webp – square thumbnail atlases (one cell per video)
//
// Usage: node scripts/sync.mjs            (needs apiKey / API_KEY / YT_API_KEY in env or .env)
//        node scripts/sync.mjs --tiles    (rebuild atlases from the existing snapshot, no API calls)

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHANNEL_ID = 'UCIfE0xC0WPJmxOaRl70Zheg'
const SNAPSHOT = resolve(ROOT, 'src/data/library.json')
const TILE_DIR = resolve(ROOT, 'public/tiles')
const CACHE_DIR = resolve(ROOT, 'node_modules/.cache/herres-thumbs')
const ATLAS_COLS = 12
const TILE_SIZES = [256, 128]
const API = 'https://youtube.googleapis.com/youtube/v3'

const tilesOnly = process.argv.includes('--tiles')

async function readKey() {
  const fromEnv = process.env.YT_API_KEY ?? process.env.API_KEY ?? process.env.apiKey
  if (fromEnv) return fromEnv
  const envFile = resolve(ROOT, '.env')
  if (!existsSync(envFile)) return null
  const text = await readFile(envFile, 'utf8')
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(YT_API_KEY|API_KEY|apiKey)\s*=\s*(.+?)\s*$/)
    if (m) return m[2].replace(/^["']|["']$/g, '')
  }
  return null
}

async function paged(path, params, key) {
  const items = []
  let pageToken
  do {
    const qs = new URLSearchParams({ ...params, maxResults: '50', key })
    if (pageToken) qs.set('pageToken', pageToken)
    const res = await fetch(`${API}/${path}?${qs}`)
    const body = await res.json()
    if (!res.ok || body.error) {
      throw new Error(`YouTube API ${path}: ${body.error?.message ?? res.status}`)
    }
    items.push(...(body.items ?? []))
    pageToken = body.nextPageToken
  } while (pageToken)
  return items
}

const slugify = (title) =>
  title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

async function fetchLibrary(key) {
  const rawPlaylists = await paged('playlists', { part: 'snippet', channelId: CHANNEL_ID }, key)
  const playlists = []
  const seenSlugs = new Set()

  for (const pl of rawPlaylists) {
    const rawItems = await paged('playlistItems', { part: 'snippet,contentDetails', playlistId: pl.id }, key)
    const videos = rawItems
      // Private and deleted videos come back without thumbnails; they can't be shown or played.
      .filter((it) => it.snippet?.thumbnails && Object.keys(it.snippet.thumbnails).length > 0)
      .map((it) => ({
        id: it.contentDetails?.videoId ?? it.snippet.resourceId.videoId,
        title: it.snippet.title,
        channel: (it.snippet.videoOwnerChannelTitle ?? '').replace(/ - Topic$/, ''),
        addedAt: it.snippet.publishedAt,
        thumbs: Object.keys(it.snippet.thumbnails),
      }))
      // Most recently added first, matching the old site.
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt))

    if (videos.length === 0) continue

    let slug = slugify(pl.snippet.title) || pl.id.toLowerCase()
    while (seenSlugs.has(slug)) slug += '-x'
    seenSlugs.add(slug)

    playlists.push({
      id: pl.id,
      slug,
      title: pl.snippet.title,
      description: pl.snippet.description ?? '',
      videos,
    })
    console.log(`  ${String(videos.length).padStart(3)}  ${pl.snippet.title}`)
  }

  // Biggest clusters first; ties broken by title so the snapshot is stable between syncs.
  playlists.sort((a, b) => b.videos.length - a.videos.length || a.title.localeCompare(b.title))
  return { channelId: CHANNEL_ID, syncedAt: new Date().toISOString(), playlists }
}

// Thumbnail variants in preference order, with the fraction of the frame height that is
// real picture (4:3 variants letterbox 16:9 videos with black bars).
const VARIANTS = [
  { key: 'maxres', file: 'maxresdefault.jpg', picture: 1 },
  { key: 'standard', file: 'sddefault.jpg', picture: 0.75 },
  { key: 'high', file: 'hqdefault.jpg', picture: 0.75 },
  { key: 'medium', file: 'mqdefault.jpg', picture: 1 },
]

async function loadSquareThumb(video, size) {
  await mkdir(CACHE_DIR, { recursive: true })
  for (const variant of VARIANTS) {
    if (!video.thumbs.includes(variant.key)) continue
    const cached = resolve(CACHE_DIR, `${video.id}-${variant.key}.jpg`)
    let buf
    if (existsSync(cached)) {
      buf = await readFile(cached)
    } else {
      const res = await fetch(`https://i.ytimg.com/vi/${video.id}/${variant.file}`)
      if (!res.ok) continue
      buf = Buffer.from(await res.arrayBuffer())
      await writeFile(cached, buf)
    }
    const meta = await sharp(buf).metadata()
    const side = Math.floor(Math.min(meta.width, meta.height * variant.picture))
    const left = Math.floor((meta.width - side) / 2)
    const top = Math.floor((meta.height - side) / 2)
    return sharp(buf)
      .extract({ left, top, width: side, height: side })
      .resize(size, size, { kernel: 'lanczos3' })
      .removeAlpha()
      .toBuffer()
  }
  throw new Error(`no usable thumbnail for ${video.id}`)
}

async function buildAtlases(library) {
  // Layer order is the flat video order of the snapshot; the app derives the same indices.
  const seen = new Map()
  for (const pl of library.playlists) for (const v of pl.videos) if (!seen.has(v.id)) seen.set(v.id, v)
  const videos = [...seen.values()]
  const rows = Math.ceil(videos.length / ATLAS_COLS)
  await mkdir(TILE_DIR, { recursive: true })

  for (const size of TILE_SIZES) {
    const tiles = []
    for (let i = 0; i < videos.length; i += 8) {
      const batch = videos.slice(i, i + 8)
      tiles.push(...(await Promise.all(batch.map((v) => loadSquareThumb(v, size)))))
    }
    const out = resolve(TILE_DIR, `tiles-${size}.webp`)
    await sharp({
      create: { width: ATLAS_COLS * size, height: rows * size, channels: 3, background: '#000' },
    })
      .composite(
        tiles.map((input, i) => ({
          input,
          left: (i % ATLAS_COLS) * size,
          top: Math.floor(i / ATLAS_COLS) * size,
        })),
      )
      .webp({ quality: size >= 256 ? 82 : 78, effort: 6 })
      .toFile(out)
    console.log(`  ${out.replace(ROOT + '/', '')}  ${ATLAS_COLS * size}x${rows * size}`)
  }
  return { cols: ATLAS_COLS, rows, sizes: TILE_SIZES, order: videos.map((v) => v.id) }
}

async function main() {
  let library
  if (tilesOnly) {
    library = JSON.parse(await readFile(SNAPSHOT, 'utf8'))
  } else {
    const key = await readKey()
    if (!key) {
      console.error('No YouTube API key. Set YT_API_KEY (or API_KEY / apiKey) in the environment or .env.')
      process.exit(1)
    }
    console.log('playlists')
    library = await fetchLibrary(key)
  }

  console.log('atlases')
  library.atlas = await buildAtlases(library)

  await mkdir(dirname(SNAPSHOT), { recursive: true })
  await writeFile(SNAPSHOT, JSON.stringify(library, null, 2) + '\n')
  const total = library.playlists.reduce((n, pl) => n + pl.videos.length, 0)
  console.log(`done: ${library.playlists.length} playlists, ${total} videos (${library.atlas.order.length} unique)`)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
