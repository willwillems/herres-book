// Thin loader + typings for the YouTube IFrame Player API. Nothing from YouTube is
// requested until the first mirror is actually played.

export interface YTPlayer {
  loadVideoById(opts: { videoId: string; startSeconds?: number }): void
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  mute(): void
  unMute(): void
  getPlayerState(): number
  /** Seconds played; 0 until the video has started. */
  getCurrentTime(): number
  /** Length in seconds; 0 until the video's details have loaded. */
  getDuration(): number
  seekTo(seconds: number, allowSeekAhead: boolean): void
  getIframe(): HTMLIFrameElement
  destroy(): void
}

export interface YTEvent {
  target: YTPlayer
  data: number
}

export interface YTPlayerOptions {
  host?: string
  videoId: string
  width?: string | number
  height?: string | number
  playerVars?: Record<string, string | number>
  events?: {
    onReady?: (e: YTEvent) => void
    onStateChange?: (e: YTEvent) => void
    onError?: (e: YTEvent) => void
  }
}

interface YTNamespace {
  Player: new (el: HTMLElement, opts: YTPlayerOptions) => YTPlayer
}

export const YT_STATE = { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const

declare global {
  interface Window {
    YT?: YTNamespace & { loaded?: number }
    onYouTubeIframeAPIReady?: () => void
  }
}

let api: Promise<YTNamespace> | null = null

export function loadYouTube(): Promise<YTNamespace> {
  api ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT)
    const previous = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      previous?.()
      resolve(window.YT!)
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => {
      api = null
      reject(new Error('YouTube player could not be loaded'))
    }
    document.head.append(script)
  })
  return api
}

export const YT_HOST = 'https://www.youtube-nocookie.com'
