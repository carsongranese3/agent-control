import type { AgentControlApi } from '../shared/types'

declare global {
  interface Window {
    agentControl: AgentControlApi
  }
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { src?: string; partition?: string }
    }
  }
}
