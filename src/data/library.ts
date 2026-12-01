import raw from './library.json'
import { buildLayout, clusterOrder, type BallLayout, type Cluster } from '../ball/layout'

export interface Video {
  id: string
  title: string
  channel: string
  /** Layer of this video's thumbnail in the tile atlas. */
  layer: number
  /** Largest still YouTube has for it. */
  poster: string
}

export interface Playlist {
  id: string
  slug: string
  title: string
  description: string
  videos: Video[]
}

/** A playlist together with its patch of facets on the ball. */
export interface ClusterInfo extends Playlist {
  /** Position in navigation order (once around the ball). */
  index: number
  geo: Cluster
}

export const atlas = raw.atlas

const layerOf = new Map(raw.atlas.order.map((id, i) => [id, i]))

function posterUrl(id: string, thumbs: string[]) {
  const file = thumbs.includes('maxres') ? 'maxresdefault' : thumbs.includes('standard') ? 'sddefault' : 'hqdefault'
  return `https://i.ytimg.com/vi/${id}/${file}.jpg`
}

const playlists: Playlist[] = raw.playlists.map((pl) => ({
  id: pl.id,
  slug: pl.slug,
  title: pl.title,
  description: pl.description,
  videos: pl.videos.map((v) => ({
    id: v.id,
    title: v.title,
    channel: v.channel,
    layer: layerOf.get(v.id) ?? 0,
    poster: posterUrl(v.id, v.thumbs),
  })),
}))

export const RINGS = 22

const sizes = playlists.map((p) => p.videos.length)

export const layout: BallLayout = buildLayout({ rings: RINGS, clusterSizes: sizes })

export const clusters: ClusterInfo[] = clusterOrder(sizes).map((playlistIndex, index) => ({
  ...playlists[playlistIndex],
  index,
  geo: layout.clusters[index],
}))

export const totalVideos = sizes.reduce((a, b) => a + b, 0)

export const clusterBySlug = (slug: string) => clusters.find((c) => c.slug === slug)

/** The video shown on a facet, if any. */
export function videoOnFacet(facetIndex: number): { cluster: ClusterInfo; video: Video; videoIndex: number } | null {
  const f = layout.facets[facetIndex]
  if (!f || f.video < 0) return null
  const cluster = clusters[f.cluster]
  return { cluster, video: cluster.videos[f.video], videoIndex: f.video }
}

export const watchUrl = (id: string, list?: string) => `https://www.youtube.com/watch?v=${id}${list ? `&list=${list}` : ''}`
