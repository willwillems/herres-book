import { clusterBySlug, videoOnFacet, type ClusterInfo } from '../data/library'
import type { Navigator, NavState } from './Navigator'

// The address always says where you are:  #/  ·  #/neu-techno  ·  #/neu-techno/<videoId>
// (the video being the one started last). It is rewritten in place rather than piling up
// history entries, and reading it back restores the same view.

function routeFor(state: NavState, clusters: ClusterInfo[]): string {
  const latest = state.loaded.length > 0 ? videoOnFacet(state.loaded[state.loaded.length - 1]) : null
  if (latest) return `#/${latest.cluster.slug}/${latest.video.id}`
  return state.near ? `#/${clusters[state.needle].slug}` : '#/'
}

function apply(nav: Navigator) {
  const [slug, videoId] = location.hash.replace(/^#\/?/, '').split('/')
  const cluster = slug ? clusterBySlug(decodeURIComponent(slug)) : undefined
  if (!cluster) return nav.overview()
  nav.goCluster(cluster.index)
  const video = videoId ? cluster.videos.findIndex((v) => v.id === videoId) : -1
  if (video >= 0) nav.play(cluster.geo.facets[video])
}

export function bindRouter(nav: Navigator, clusters: ClusterInfo[]) {
  nav.onChange((state) => {
    const hash = routeFor(state, clusters)
    if (hash !== (location.hash || '#/')) history.replaceState(null, '', hash)
  })
  // Only fires for addresses typed or followed by hand; replaceState does not trigger it.
  addEventListener('hashchange', () => apply(nav))
  apply(nav)
}
