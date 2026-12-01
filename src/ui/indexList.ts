import { watchUrl, type ClusterInfo } from '../data/library'
import { el } from './dom'

/** The library as plain links: read by screen readers, and the whole site if WebGL is missing. */
export function buildIndex(clusters: ClusterInfo[]) {
  const index = document.getElementById('index')!
  index.replaceChildren(el('h1', {}, 'HERRES LOOKBOOK'))
  for (const c of clusters) {
    const list = el('ol')
    for (const v of c.videos) {
      list.append(el('li', {}, el('a', { href: watchUrl(v.id, c.id), rel: 'noopener' }, v.title), v.channel ? ` — ${v.channel}` : ''))
    }
    index.append(el('section', {}, el('h2', {}, c.title), c.description ? el('p', {}, c.description) : null, list))
  }
}
