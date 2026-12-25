import './lib/tabFrameBootstrap'
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './components/officeChrome.css'
import App from './App.tsx'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { DismissDesktopSplash } from './components/DismissDesktopSplash'
import { countThisDeviceOnce } from './lib/usageStats'
import { reloadOnceForStaleChunk } from './lib/staleChunk'
import { startInterfaceLanguage } from './lib/i18n/language'
import { startChromeSettings } from './lib/appChrome'
import { getSettings } from './lib/appSettings'
import { tabFrameId } from './lib/documentTabs'
import { supportsNativeLibrary } from './lib/nativeLibrary'
import { LibraryError } from './components/LibraryError'
import { trackUserActivity } from './lib/userActivity'

window.addEventListener('vite:preloadError', (event) => {
  if (reloadOnceForStaleChunk()) event.preventDefault()
})

const MirrorWindow = lazy(() => import('./editors/doc/ui/MirrorWindow'))
const mirrorChannel = new URLSearchParams(window.location.search).get('mirror')
startChromeSettings()
trackUserActivity()
if (!mirrorChannel && !tabFrameId() && getSettings().usageStats) countThisDeviceOnce()

const page = (libraryOpened: boolean) => {
  if (mirrorChannel) return <Suspense fallback={null}><MirrorWindow channel={mirrorChannel} /></Suspense>
  return libraryOpened ? <App /> : <LibraryError />
}

const renderApp = (libraryOpened: boolean) =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <DismissDesktopSplash />
      <AppErrorBoundary>
        {page(libraryOpened)}
      </AppErrorBoundary>
    </StrictMode>,
  )

const openLibrary = async () => {
  if (mirrorChannel || tabFrameId() || !supportsNativeLibrary()) return true
  try {
    const { startNativeLibrary } = await import('./lib/nativeBoot')
    await startNativeLibrary()
    return true
  } catch (error) {
    console.error('The document library could not be opened:', error)
    return false
  }
}

const language = startInterfaceLanguage().catch((error) => console.warn('Interface language could not start:', error))
void Promise.all([openLibrary(), language]).then(([libraryOpened]) => renderApp(libraryOpened))
